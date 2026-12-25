import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import http from "node:http";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { createRedactor, curlWarnings, toCurl } from "../dist/index.js";
import { buildTimeline, filterTimeline } from "../dist/timeline.js";

let server, base;
before(async () => {
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const replay = async (log) => {
  const { stdout } = await promisify(execFile)("sh", ["-c", toCurl(log) + " -s"]);
  return JSON.parse(stdout);
};

test("cURL replays tricky bodies, headers and URLs exactly", async () => {
  const text = `@{"a":"it's $HOME \`id\` \\\\ \\n"}\nline 2 !! "q"`;
  const got = await replay({
    method: "POST", url: `${base}/x?ids[]=1&r={a,b}&s=it's`,
    requestHeaders: [["content-type", "application/json"], ["x-quote", `a'b"c`], ["x-empty", ""], ["content-length", "3"]],
    requestBody: { kind: "text", text },
  });
  assert.equal(got.method, "POST");
  assert.equal(got.url, "/x?ids[]=1&r={a,b}&s=it's");
  assert.equal(got.body, text);
  assert.equal(got.headers["x-quote"], `a'b"c`);
  assert.equal(got.headers["x-empty"], "");
});

test("cURL keeps unusual methods and does not invent a content type", async () => {
  const got = await replay({ method: "DELETE", url: base, requestHeaders: [], requestBody: { kind: "text", text: "x" } });
  assert.equal(got.method, "DELETE");
  assert.equal(got.headers["content-type"], undefined);
});

test("cURL sends form data, treating @ and < as text", async () => {
  const got = await replay({ method: "POST", url: base, requestHeaders: [["content-type", "multipart/form-data; boundary=old"]], requestBody: { kind: "form", fields: [{ name: "h", value: "@swap" }, { name: "l", value: "<x;type=y" }] } });
  assert.match(got.headers["content-type"], /^multipart\/form-data; boundary=(?!old)/);
  assert.match(got.body, /name="h"\r\n\r\n@swap/);
  assert.match(got.body, /<x;type=y/);
});

const log = (over) => ({ id: "1", source: "server", via: "fetch", method: "GET", url: "https://a.test/", requestHeaders: [], startedAt: 0, state: "done", ...over });

test("redacts secrets in headers, URLs and bodies", () => {
  const redact = createRedactor({ keys: ["ssn"] });
  const out = redact(log({
    url: "https://u:pw1@a.test/p?page=2&api_key=sk1&q=a+b#x",
    requestHeaders: [["Authorization", "Bearer sk2"], ["x-api-key", "sk3"], ["accept", "*/*"], ["content-type", "application/json"]],
    requestBody: { kind: "text", text: '{"user":{"password":"sk4","name":"n"},"ssn":12345,"max_tokens":5}' },
    responseHeaders: [["set-cookie", "s=sk5"], ["content-type", "application/json"]],
    responseBody: { kind: "text", text: '{"access_token":"sk6","items":[{"refreshToken":"sk7","x":"trunc', truncated: true },
  }));
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /sk\d|pw1|12345/);
  assert.equal(out.url, "https://REDACTED@a.test/p?page=2&api_key=REDACTED&q=a+b#x");
  assert.match(out.requestBody.text, /"max_tokens":5/);
  assert.ok(curlWarnings(out).some((w) => /redacted/i.test(w)));
});

test("redacts form bodies, raw multipart and secrets cut off by truncation", () => {
  const redact = createRedactor();
  const body = (text, type) => redact(log({ requestHeaders: [["content-type", type]], requestBody: { kind: "text", text } })).requestBody.text;
  assert.equal(body("a=1&client_secret=zz&b=%20", "application/x-www-form-urlencoded"), "a=1&client_secret=REDACTED&b=%20");
  assert.doesNotMatch(body('--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nzz\r\n--b--', "multipart/form-data; boundary=b"), /zz/);
  assert.doesNotMatch(body('{"a":1,"token":"zzz', "application/json"), /zzz/);
});

test("leaves clean bodies byte-for-byte unchanged", () => {
  const text = '{ "big": 12345678901234567890,  "a": 1 }';
  assert.equal(createRedactor()(log({ requestBody: { kind: "text", text } })).requestBody.text, text);
});

test("timeline nests server calls and groups the rest by page", () => {
  const groups = buildTimeline(
    [log({ id: "b", source: "browser", startedAt: 5 })],
    [log({ id: "s1", parentId: "b" }), log({ id: "s2", incoming: { id: "i", method: "GET", path: "/p" }, startedAt: 1 }), log({ id: "s3", incoming: { id: "i", method: "GET", path: "/p" } }), log({ id: "s4", startedAt: 9 })],
  );
  assert.deepEqual(groups.map((g) => [g.parent?.id ?? g.title, g.children.map((c) => c.id)]), [["Outside a request", ["s4"]], ["b", ["s1"]], ["GET /p", ["s2", "s3"]]]);
});

test("search keeps a matching request's server calls, and a matching call's request", () => {
  const groups = buildTimeline(
    [log({ id: "b", source: "browser", url: "https://shop.test/game-card?_rsc=1" }), log({ id: "b2", source: "browser", url: "https://shop.test/other" })],
    [
      log({ id: "s1", parentId: "b", url: "https://api.test/inventory/game-card" }),
      log({ id: "s2", parentId: "b", url: "https://api.test/user/balance" }),
      log({ id: "s3", parentId: "b2", url: "https://api.test/game-card/reviews", cached: true }),
      log({ id: "s4", incoming: { id: "i", method: "GET", path: "/game-card" }, url: "https://api.test/user/me" }),
    ],
  );
  const view = (source, q) => filterTimeline(groups, source, q).map((g) => [g.showParent ? g.parent.id : g.title ?? "-", g.children.map((c) => c.id)]);
  assert.deepEqual(view("all", "game-card").sort(), [["GET /game-card", ["s4"]], ["b", ["s1", "s2"]], ["b2", ["s3"]]].sort());
  assert.deepEqual(view("server", "game-card").map(([, c]) => c).flat().sort(), ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(view("all", "cached"), [["b2", ["s3"]]]);
  assert.deepEqual(view("all", "nothing"), []);
});

test("cURL warns that a cached call was never sent", () => {
  assert.match(curlWarnings(log({ cached: true })).join(" "), /cache/);
});

test("panel layout: move and resize stay on screen", async () => {
  const { applyGesture, clampRect, defaultRect, parseRect, MIN_W, MIN_H } = await import("../dist/layout.js");
  const vp = { width: 1200, height: 800 };
  const start = defaultRect(vp);
  assert.deepEqual(start, { x: 328, y: 308, w: 860, h: 480 });
  // Dragging far past the corner pins it to the edge.
  assert.deepEqual(applyGesture(start, "move", 5000, 5000, vp), { ...start, x: 340, y: 320 });
  assert.deepEqual(applyGesture(start, "move", -5000, -5000, vp), { ...start, x: 0, y: 0 });
  // Resizing from the top-left keeps the bottom-right corner still.
  const nw = applyGesture(start, "nw", -100, -50, vp);
  assert.equal(nw.x + nw.w, start.x + start.w);
  assert.equal(nw.y + nw.h, start.y + start.h);
  assert.equal(nw.w, 960);
  // It never goes below the minimum size.
  const tiny = applyGesture(start, "se", -5000, -5000, vp);
  assert.deepEqual([tiny.w, tiny.h], [MIN_W, MIN_H]);
  const tinyW = applyGesture(start, "w", 5000, 0, vp);
  assert.equal(tinyW.w, MIN_W);
  assert.equal(tinyW.x + tinyW.w, start.x + start.w);
  // A smaller window pulls the panel back on screen.
  assert.deepEqual(clampRect({ x: 900, y: 600, w: 860, h: 480 }, { width: 700, height: 500 }), { x: 0, y: 20, w: 700, h: 480 });
  assert.equal(parseRect("{bad"), undefined);
  assert.equal(parseRect('{"x":1,"y":2,"w":"3","h":4}'), undefined);
});

test("panel layout: the closed button stays on screen", async () => {
  const { clampPoint, parsePoint } = await import("../dist/layout.js");
  const vp = { width: 1000, height: 700 };
  const size = { w: 100, h: 32 };
  assert.deepEqual(clampPoint({ x: -50, y: 9999 }, size, vp), { x: 0, y: 668 });
  assert.deepEqual(clampPoint({ x: 400, y: 300 }, size, vp), { x: 400, y: 300 });
  assert.deepEqual(parsePoint('{"x":5,"y":6}'), { x: 5, y: 6 });
  assert.equal(parsePoint('{"x":null,"y":6}'), undefined);
});

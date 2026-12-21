import assert from "node:assert/strict";
import http, { request as namedRequest } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import zlib from "node:zlib";
import axios from "axios";
import { DELETE, GET } from "../dist/next.js";
import { registerCurltap } from "../dist/server.js";
import { getState } from "../dist/state.js";

const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
let upstream, up, app, appUrl, handler;
const nativeFetch = globalThis.fetch;

before(async () => {
  process.env.NODE_ENV = "development";
  upstream = http.createServer((req, res) => {
    if (req.url === "/gzip") { res.setHeader("content-encoding", "gzip"); res.setHeader("content-type", "application/json"); return res.end(zlib.gzipSync('{"zipped":true}')); }
    if (req.url === "/big") return res.end("x".repeat(300_000));
    if (req.url === "/drop") return req.socket.destroy();
    if (req.url === "/stream") { res.setHeader("content-type", "text/event-stream"); res.write("data: 1\n\n"); return; }
    let body = ""; req.on("data", (c) => (body += c)).on("end", () => res.end(`echo:${body}`));
  });
  app = http.createServer(async (req, res) => { try { res.end(String(await handler(req))); } catch (e) { res.statusCode = 500; res.end(String(e)); } });
  up = await listen(upstream); appUrl = await listen(app);
});
after(() => { for (const s of [upstream, app]) { s.closeAllConnections(); s.close(); } });
beforeEach(() => { registerCurltap(); getState().store.clear("dev"); });

const logs = async (owner = "dev") => { await sleep(60); return getState().store.list(owner); };

test("captures fetch without changing the response", async () => {
  const res = await fetch(`${up}/a`, { method: "POST", body: "hi" });
  assert.equal(await res.text(), "echo:hi");
  const [l, ...rest] = await logs();
  assert.equal(rest.length, 0);
  assert.deepEqual([l.method, l.status, l.state, l.requestBody.text, l.responseBody.text], ["POST", 200, "done", "hi", "echo:hi"]);
});

test("captures a Request object's body and still sends it", async () => {
  const res = await fetch(new Request(`${up}/r`, { method: "PUT", body: "rq", headers: { "x-a": "1" } }));
  assert.equal(await res.text(), "echo:rq");
  const [l] = await logs();
  assert.equal(l.requestBody.text, "rq");
  assert.ok(l.requestHeaders.some(([k, v]) => k === "x-a" && v === "1"));
});

test("captures axios, including JSON bodies and gzip", async () => {
  const a = await axios.post(`${up}/ax`, { n: 1 });
  const b = await axios.get(`${up}/gzip`);
  assert.equal(a.data, 'echo:{"n":1}');
  assert.deepEqual(b.data, { zipped: true });
  const [la, lb, ...rest] = await logs();
  assert.equal(rest.length, 0);
  assert.deepEqual([la.via, la.requestBody.text, la.responseBody.text], ["http", '{"n":1}', 'echo:{"n":1}']);
  assert.equal(lb.responseBody.text, '{"zipped":true}');
});

test("captures named http imports, and unread responses still finish", async () => {
  await new Promise((resolve, reject) => { const r = namedRequest(`${up}/n`); r.on("close", resolve).on("error", reject); r.end("z"); });
  const [l] = await logs();
  assert.equal(l.requestBody.text, "z");
});

test("truncates large bodies but the app gets everything", async () => {
  assert.equal((await (await fetch(`${up}/big`)).text()).length, 300_000);
  assert.equal((await axios.get(`${up}/big`)).data.length, 300_000);
  for (const l of await logs()) { assert.equal(l.responseBody.text.length, 65536); assert.equal(l.responseBody.truncated, true); }
});

test("does not read live streams", async () => {
  const ac = new AbortController();
  const res = await fetch(`${up}/stream`, { signal: ac.signal });
  assert.equal(new TextDecoder().decode((await res.body.getReader().read()).value), "data: 1\n\n");
  assert.deepEqual((await logs())[0].responseBody, { kind: "omitted", reason: "live stream" });
  ac.abort();
});

test("records failures and rethrows them", async () => {
  await assert.rejects(fetch(`${up}/drop`), TypeError);
  await assert.rejects(axios.get(`${up}/drop`));
  for (const l of await logs()) { assert.equal(l.state, "error"); assert.ok(l.error); }
  assert.equal((await logs()).length, 2);
});

test("links outgoing calls to the incoming request, also when concurrent", async () => {
  handler = async (req) => { await sleep(Math.random() * 10); await fetch(`${up}${req.url}/f`); await axios.get(`${up}${req.url}/x`); return "ok"; };
  await Promise.all(["p1", "p2", "p3"].map((id) => nativeFetch(`${appUrl}/${id}`, { headers: { "x-curltap-id": id } })));
  const all = await logs();
  assert.equal(all.length, 6);
  for (const l of all) { assert.ok(l.url.includes(`/${l.parentId}/`)); assert.equal(l.incoming.path, `/${l.parentId}`); }
});

test("survives Next resetting and re-wrapping fetch in the middle of a request", async () => {
  handler = async () => {
    globalThis.fetch = nativeFetch;
    const inner = globalThis.fetch;
    globalThis.fetch = (...args) => inner(...args);
    return (await fetch(`${up}/again`)).text();
  };
  await nativeFetch(appUrl);
  await nativeFetch(appUrl);
  assert.equal((await logs()).length, 2);
  globalThis.fetch = nativeFetch;
});

const readInit = async (res) => { const r = res.body.getReader(); const { value } = await r.read(); await r.cancel(); return JSON.parse(new TextDecoder().decode(value).slice(6)); };

test("route streams logs, clears them, and rejects cross-site requests", async () => {
  await fetch(`${up}/a`);
  const init = await readInit(await GET(new Request("http://x.test/api/curltap")));
  assert.equal(init.logs.length, 1);
  assert.equal((await GET(new Request("http://x.test/", { headers: { "sec-fetch-site": "cross-site" } }))).status, 404);
  assert.equal((await DELETE(new Request("http://x.test/", { method: "DELETE" }))).status, 204);
  assert.equal((await logs()).length, 0);
});

test("allow: production users see only their own redacted requests", async () => {
  process.env.NODE_ENV = "production";
  registerCurltap({
    allow: async ({ cookies }) => { await fetch(`${up}/session`); return cookies.user === "boom" ? Promise.reject(new Error()) : cookies.user !== "customer" && cookies.user; },
  });
  handler = async (req) => { await fetch(`${up}/for/${req.headers.cookie ?? "none"}`, { headers: { authorization: "topsecret" } }); return "ok"; };
  for (const cookie of ["user=qa1", "user=qa2", "user=customer", "user=boom", "user=dev"]) await nativeFetch(appUrl, { headers: { cookie } });
  await nativeFetch(appUrl);
  await fetch(`${up}/background`);
  const get = (cookie, q = "") => GET(new Request(`http://x.test/${q}`, { headers: cookie ? { cookie } : {} }));
  await sleep(60);
  for (const u of ["qa1", "qa2"]) {
    const { logs } = await readInit(await get(`user=${u}`));
    assert.equal(logs.length, 1);
    assert.ok(logs[0].url.endsWith(`user=${u}`) || logs[0].url.includes(u));
    assert.doesNotMatch(JSON.stringify(logs), /topsecret/);
  }
  for (const c of ["user=customer", "user=boom", undefined]) assert.equal((await get(c)).status, 404);
  assert.equal((await get("user=qa1", "?probe")).status, 204);
  assert.equal((await logs("dev")).length, 0);
  process.env.NODE_ENV = "development";
});

test("redact: false is honoured in production", async () => {
  process.env.NODE_ENV = "production";
  registerCurltap({ redact: false, allow: ({ cookies }) => cookies.user });
  handler = async () => { await fetch(`${up}/raw`, { headers: { authorization: "topsecret" } }); return "ok"; };
  await nativeFetch(appUrl, { headers: { cookie: "user=raw1" } });
  await sleep(60);
  const { logs } = await readInit(await GET(new Request("http://x.test/", { headers: { cookie: "user=raw1" } })));
  assert.equal(logs.length, 1);
  assert.match(JSON.stringify(logs), /topsecret/);
  process.env.NODE_ENV = "development";
});

test("logs calls Next answers from its cache, once, even under another wrapper", async () => {
  const underneath = globalThis.fetch;
  const marker = Symbol.for("next-patch-like");
  const nextLike = (inner) => {
    const cache = new Map();
    const patched = async (url, init) => {
      if (!cache.has(url)) cache.set(url, inner(url, init).then((r) => r.text()));
      return new Response(await cache.get(url), { status: 200, headers: { "content-type": "text/plain" } });
    };
    patched[marker] = true;
    return patched;
  };
  try {
    globalThis.fetch = nextLike(globalThis.fetch);
    assert.equal(globalThis.fetch[marker], true, "Next's 'already patched' marker stays visible");
    await Promise.all([fetch(`${up}/c?k=1`), fetch(`${up}/c?k=1`)]); // the second is deduplicated
    assert.equal(await (await fetch(`${up}/c?k=1`)).text(), "echo:");
    const first = await logs();
    assert.deepEqual(first.map((l) => [!!l.cached, l.status]), [[false, 200], [true, 200], [true, 200]]);
    assert.deepEqual(first[2].responseBody, { kind: "text", text: "echo:" });

    getState().store.clear("dev");
    const nextFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nextFetch(url, init); // e.g. Sentry on top of Next
    await fetch(`${up}/c?k=1`);
    await fetch(`${up}/c?k=2`);
    assert.deepEqual((await logs()).map((l) => [new URL(l.url).search, !!l.cached]), [["?k=1", true], ["?k=2", false]]);
  } finally {
    globalThis.fetch = nativeFetch;
    assert.equal(globalThis.fetch, underneath);
  }
});

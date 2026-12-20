import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { registerCurltap } from "../dist/server.js";
import { getState } from "../dist/state.js";

// Own file: curltap must not be registered before these requests arrive.
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));

test("links requests that arrived before registerCurltap() ran to their own user", async (t) => {
  const nativeFetch = globalThis.fetch;
  const upstream = http.createServer((req, res) => res.end("ok"));
  let arrived = 0, start;
  const started = new Promise((r) => (start = r));
  // Like Next: the server is already listening and waits for register().
  const app = http.createServer(async (req, res) => {
    arrived++;
    await started;
    res.once("close", () => {});
    await sleep(Math.random() * 10);
    await fetch(`${up}${req.url}`);
    res.end("ok");
  });
  const up = await listen(upstream), appUrl = await listen(app);
  t.after(() => { for (const s of [upstream, app]) { s.closeAllConnections(); s.close(); } });
  const users = ["a", "b", "c"];
  const open = (u, id) => nativeFetch(`${appUrl}/${u}`, { headers: { cookie: `user=${u}`, "x-curltap-id": id } });
  const early = [...users, "denied"].map((u) => open(u, `early-${u}`));
  while (arrived < 4) await sleep(5);
  registerCurltap({ allow: ({ cookies }) => cookies.user !== "denied" && cookies.user });
  start();
  await Promise.all(early);
  await Promise.all(users.map((u) => open(u, `late-${u}`)));
  await sleep(60);
  for (const u of users) {
    const logs = getState().store.list(`user:${u}`);
    assert.deepEqual(logs.map((l) => [l.incoming.path, new URL(l.url).pathname, l.parentId]), [[`/${u}`, `/${u}`, `early-${u}`], [`/${u}`, `/${u}`, `late-${u}`]]);
  }
  assert.equal(getState().store.list("user:denied").length, 0);
});

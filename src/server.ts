import { AsyncLocalStorage } from "node:async_hooks";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { type Begin, LINK_HEADER, MAX_BODY, decodeBody, errorMessage, newId, skipReason, tapFetch } from "./capture.js";
import { createRedactor } from "./redact.js";
import { type Allow, type Context, LogStore, getState, ownerOf, setState } from "./state.js";
import type { CapturedBody, CurltapLog, HeaderList, RedactOptions } from "./types.js";

export type { Allow, AllowRequest } from "./state.js";

export interface CurltapServerOptions {
  /** Set to false to turn curltap off entirely. */
  enabled?: boolean;
  /**
   * Restrict curltap to specific users. Required outside development.
   * Return a stable user id to allow, or a falsy value to deny.
   * Each user only ever sees requests made while handling their own requests.
   */
  allow?: Allow;
  /** Logs kept in memory (per user when `allow` is set). Default 200. */
  limit?: number;
  /** Extra names to redact. `false` reveals secrets to everyone `allow` accepts, in every environment. */
  redact?: RedactOptions | false;
  /** Don't record URLs that contain one of these strings or match one of these patterns. */
  ignore?: (string | RegExp)[];
}

const NEXT_INTERNAL = ["telemetry.nextjs.org", "registry.npmjs.org/-/package/next/"];

/** Start capturing server requests. Call from register() in instrumentation.ts. */
export function registerCurltap(options: CurltapServerOptions = {}): void {
  const dev = process.env.NODE_ENV === "development";
  if (options.enabled === false) return;
  if (!dev && !options.allow) {
    console.warn("[curltap] Disabled: outside development you must pass `allow` to registerCurltap().");
    return;
  }
  const ignore = [...NEXT_INTERNAL, ...(options.ignore ?? [])];
  const previous = getState();
  const limit = Math.max(1, options.limit ?? 200);
  const store = previous?.store ?? new LogStore(limit);
  store.limit = limit;
  setState({
    store,
    context: previous?.context ?? new AsyncLocalStorage<Context>(),
    redact: createRedactor(options.redact),
    allow: options.allow,
    ignored: (url) => ignore.some((p) => (typeof p === "string" ? url.includes(p) : url.search(p) >= 0)),
  });
  if (previous) return; // already patched; only the options changed
  patchFetch();
  patchHttp();
  patchIncoming();
}

const begin: Begin = (start) => {
  const state = getState();
  if (!state || state.ignored(start.url)) return;
  const ctx = state.context.getStore();
  if (ctx?.ignore) return;
  const owner = ownerOf(state, ctx);
  if (owner.key === null) return;

  let log: CurltapLog = {
    ...start,
    id: newId(),
    source: "server",
    state: "pending",
    parentId: ctx?.parentId,
    incoming: ctx && { id: ctx.id, method: ctx.method, path: ctx.path },
  };
  let stored = false;
  const save = () => {
    if (!owner.key) return;
    state.store.upsert(owner.key, state.redact(log), !stored);
    stored = true;
  };
  if (owner.key) save();
  else void owner.ready.then(save);
  return {
    active: () => owner.key !== null,
    update(patch) {
      log = { ...log, ...patch };
      save();
    },
  };
};

/** Set while Next's fetch runs, to tell whether it really sent a request. */
const sent = new AsyncLocalStorage<{ sent: boolean }>();

/** Records the call only if it never reached the network: Next answered it from its cache. */
const beginCached: Begin = (start) => {
  const probe = sent.getStore();
  if (!probe) return;
  let rec: ReturnType<Begin>;
  return {
    active: () => !probe.sent,
    update(patch) {
      if (probe.sent) return;
      rec ??= begin(start);
      rec?.update({ ...patch, cached: true });
    },
  };
};

/** Wrap the fetch Next installs, so calls it answers itself are logged too. */
function watchCache(next: typeof fetch): typeof fetch {
  const logged = tapFetch(next, beginCached);
  const wrapped = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    // Another wrapper (e.g. Sentry) around Next's fetch: the innermost one decides.
    const outer = sent.getStore();
    if (outer) outer.sent = true;
    return sent.run({ sent: false }, () => logged(input, init));
  };
  // Keep Next's markers (e.g. the "already patched" flag) visible on the wrapper.
  for (const key of Reflect.ownKeys(next)) {
    if (key === "length" || key === "name" || key === "prototype") continue;
    try { Object.defineProperty(wrapped, key, Object.getOwnPropertyDescriptor(next, key)!); } catch {}
  }
  return wrapped as typeof fetch;
}

function patchFetch() {
  const native = globalThis.fetch;
  if (typeof native !== "function") return;
  const tapped = tapFetch(native, (start) => {
    const probe = sent.getStore();
    if (probe) probe.sent = true;
    return begin(start);
  });
  const wrappers = new WeakMap<typeof fetch, typeof fetch>();
  let current = tapped;
  // Next's dev server puts the native fetch back on hot reload, sometimes in the
  // middle of a request, then wraps it again. Keep ours underneath every time.
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    enumerable: true,
    get: () => current,
    set: (value: typeof fetch) => {
      if (value === native || value === tapped || typeof value !== "function") { current = value === native ? tapped : value; return; }
      let w = wrappers.get(value);
      if (!w) wrappers.set(value, (w = watchCache(value)));
      current = w;
    },
  });
}

function contextFor(req: http.IncomingMessage): Context {
  const link = req.headers[LINK_HEADER];
  return {
    id: newId(),
    method: req.method ?? "GET",
    path: req.url ?? "/",
    parentId: typeof link === "string" && /^[\w-]{1,64}$/.test(link) ? link : undefined,
    headers: () => {
      const h = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !k.startsWith(":")) h.set(k, Array.isArray(v) ? v.join(", ") : v);
      return h;
    },
  };
}

/** Give every request the app handles a context, so outgoing calls can be linked to it. */
function patchIncoming() {
  const seen = new WeakSet<http.IncomingMessage>();
  for (const proto of [http.Server.prototype, https.Server.prototype]) {
    const emit = proto.emit;
    proto.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
      const run = () => Reflect.apply(emit, this, [event, ...args]) as boolean;
      const state = getState();
      if (event !== "request" || !state) return run();
      let ctx: Context;
      try {
        const req = args[0] as http.IncomingMessage;
        seen.add(req);
        ctx = contextFor(req);
      } catch {
        return run();
      }
      return state.context.run(ctx, run);
    } as typeof proto.emit;
  }

  // Next accepts requests before register() has run, so the first ones never went
  // through the patch above. Next listens for "close" on each response before it
  // renders, in the request's own async context, so pick those requests up there.
  const proto = http.ServerResponse.prototype;
  for (const name of ["on", "once"] as const) {
    const original = proto[name] as (...args: unknown[]) => unknown;
    (proto as unknown as Record<string, unknown>)[name] = function (this: http.ServerResponse, ...args: unknown[]) {
      try {
        const state = getState();
        if (args[0] === "close" && state && this.req && !seen.has(this.req) && !state.context.getStore()) {
          seen.add(this.req);
          state.context.enterWith(contextFor(this.req));
        }
      } catch {}
      return Reflect.apply(original, this, args);
    };
  }
}

/** Covers http and https, which axios, got and most SDKs use. */
function patchHttp() {
  for (const mod of [http, https]) {
    for (const name of ["request", "get"] as const) {
      const original = mod[name] as (...args: unknown[]) => http.ClientRequest;
      (mod as Record<string, unknown>)[name] = function (this: unknown, ...args: unknown[]) {
        const req = Reflect.apply(original, this, args);
        try { observe(req, name === "get"); } catch {}
        return req;
      };
    }
  }
  syncBuiltinESMExports(); // update `import { request } from "http"` too
}

class Collector {
  private chunks: Buffer[] = [];
  private size = 0;
  add(chunk: unknown, encoding?: unknown) {
    if (chunk == null || typeof chunk === "function") return;
    const buf = typeof chunk === "string"
      ? Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8")
      : Buffer.from(chunk as Uint8Array);
    if (this.size <= MAX_BODY) this.chunks.push(buf);
    this.size += buf.length;
  }
  get empty() { return this.size === 0; }
  get truncated() { return this.size > MAX_BODY; }
  bytes() { return Buffer.concat(this.chunks).subarray(0, MAX_BODY); }
}

const toList = (h: NodeJS.Dict<number | string | string[]>): HeaderList =>
  Object.entries(h).flatMap(([k, v]) => (v === undefined ? [] : Array.isArray(v) ? v.map((x): [string, string] => [k, x]) : [[k, String(v)] as [string, string]]));

/**
 * Watch a request without adding listeners or touching its streams' flow:
 * a "response" listener would stop Node from discarding unread responses.
 */
function observe(req: http.ClientRequest, alreadyEnded: boolean) {
  const startedAt = Date.now();
  const host = req.getHeader("host") ?? req.host;
  const url = /^https?:/i.test(req.path) ? req.path : `${req.protocol}//${host}${req.path}`;
  const rec = begin({ via: "http", method: req.method, url, requestHeaders: toList(req.getHeaders()), startedAt });
  if (!rec) return;

  const sent = new Collector();
  const requestSent = () => rec.update({
    requestHeaders: toList(req.getHeaders()),
    requestBody: sent.empty ? undefined : decodeBody(sent.bytes(), sent.truncated),
  });
  if (!alreadyEnded) {
    const { write, end } = req;
    req.write = function (this: http.ClientRequest, ...args: unknown[]) {
      try { sent.add(args[0], args[1]); } catch {}
      return Reflect.apply(write, this, args);
    } as typeof req.write;
    req.end = function (this: http.ClientRequest, ...args: unknown[]) {
      try { sent.add(args[0], args[1]); requestSent(); } catch {}
      return Reflect.apply(end, this, args);
    } as typeof req.end;
  }

  let settled = false;
  const fail = (error: string) => {
    if (settled) return;
    settled = true;
    rec.update({ state: "error", error, durationMs: Date.now() - startedAt });
  };
  const emit = req.emit;
  req.emit = function (this: http.ClientRequest, event: string | symbol, ...args: unknown[]) {
    try {
      if (event === "response" || event === "upgrade" || event === "connect") {
        settled = true;
        observeResponse(args[0] as http.IncomingMessage, rec, startedAt);
      } else if (event === "error") fail(errorMessage(args[0]));
      else if (event === "close") fail("Request closed before a response arrived");
    } catch {}
    return Reflect.apply(emit, this, [event, ...args]) as boolean;
  } as typeof req.emit;
}

function observeResponse(res: http.IncomingMessage, rec: NonNullable<ReturnType<Begin>>, startedAt: number) {
  if (!rec.active()) return;
  const skip = skipReason(res.headers["content-type"]);
  rec.update({
    state: "done",
    status: res.statusCode,
    statusText: res.statusMessage,
    responseHeaders: toList(res.headers),
    durationMs: Date.now() - startedAt,
    responseBody: skip ? { kind: "omitted", reason: skip } : undefined,
  });
  if (skip) return;
  const received = new Collector();
  const encoding = res.headers["content-encoding"];
  const push = res.push;
  res.push = function (this: http.IncomingMessage, chunk: unknown, enc?: BufferEncoding) {
    try {
      if (chunk !== null) received.add(chunk, enc);
      else if (!received.empty) void decompress(received, encoding).then((responseBody) => rec.update({ responseBody })).catch(() => {});
    } catch {}
    return Reflect.apply(push, this, [chunk, enc]) as boolean;
  };
}

const unzip = promisify<zlib.InputType, zlib.ZlibOptions, Buffer>(zlib.unzip);
const unbrotli = promisify<zlib.InputType, zlib.BrotliOptions, Buffer>(zlib.brotliDecompress);

async function decompress(data: Collector, encoding: string | undefined): Promise<CapturedBody> {
  if (!encoding || encoding === "identity") return decodeBody(data.bytes(), data.truncated);
  const unknown: CapturedBody = { kind: "omitted", reason: `${encoding}-compressed data` };
  if (data.truncated) return unknown;
  const options = { maxOutputLength: 4 * 1024 * 1024 };
  try {
    const out = /^(x-)?gzip$|^deflate$/.test(encoding) ? await unzip(data.bytes(), options)
      : encoding === "br" ? await unbrotli(data.bytes(), options) : undefined;
    return out ? decodeBody(out.subarray(0, MAX_BODY), out.length > MAX_BODY) : unknown;
  } catch {
    return unknown;
  }
}

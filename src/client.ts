import { type Begin, LINK_HEADER, MAX_BODY, type Recording, newId, readBodyInit, skipReason, tapFetch } from "./capture.js";
import { type Redactor, createRedactor } from "./redact.js";
import type { CapturedBody, CurltapLog, HeaderList, RedactOptions } from "./types.js";

const LIMIT = 200;
// Next's own dev-server traffic.
const INTERNAL = /\/(_next\/(static|webpack-hmr|image)|__nextjs)|\.hot-update\./;

interface BrowserState {
  logs: CurltapLog[];
  listeners: Set<() => void>;
  redact: Redactor;
  nativeFetch?: typeof fetch;
}
const KEY = Symbol.for("curltap.browser");
const store = globalThis as { [KEY]?: BrowserState };
const getState = () => (store[KEY] ??= { logs: [], listeners: new Set(), redact: createRedactor() });

const EMPTY: CurltapLog[] = [];
export const browserLogs = {
  get: () => getState().logs,
  getServer: () => EMPTY,
  subscribe(fn: () => void) {
    const { listeners } = getState();
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  clear: () => setLogs([]),
};

function setLogs(logs: CurltapLog[]) {
  const s = getState();
  s.logs = logs;
  // Requests can start during a React render, so never notify synchronously.
  queueMicrotask(() => s.listeners.forEach((fn) => fn()));
}

const sameOrigin = (url: string) => new URL(url).origin === location.origin;

const begin: Begin = (start) => {
  if (!/^https?:/.test(start.url) || INTERNAL.test(start.url)) return;
  const s = getState();
  const id = newId();
  let log: CurltapLog = { ...start, id, source: "browser", state: "pending" };
  setLogs([...s.logs, s.redact(log)].slice(-LIMIT));
  return {
    // Cross-origin requests would fail CORS preflight with an extra header.
    linkId: sameOrigin(start.url) ? id : undefined,
    active: () => true,
    update(patch) {
      log = { ...log, ...patch };
      if (!s.logs.some((l) => l.id === id)) return; // cleared
      const clean = s.redact(log);
      setLogs(s.logs.map((l) => (l.id === id ? clean : l)));
    },
  };
};

export function setBrowserRedaction(options: RedactOptions | false | undefined) {
  getState().redact = createRedactor(process.env.NODE_ENV === "development" ? options : options || {});
}

/** The unpatched fetch, for curltap's own calls. */
export const untappedFetch: typeof fetch = (...args) => (getState().nativeFetch ?? fetch).call(globalThis, ...args);

/** Start capturing browser requests. <CurltapPanel /> calls this for you. */
export function installBrowserCapture(): void {
  const s = getState();
  if (typeof window === "undefined" || s.nativeFetch) return;
  s.nativeFetch = window.fetch;
  window.fetch = tapFetch(window.fetch, begin, () => document.baseURI);
  patchXhr();
}

function patchXhr() {
  const proto = XMLHttpRequest.prototype;
  const { open, send, setRequestHeader } = proto;
  const requests = new WeakMap<XMLHttpRequest, { method: string; url: string; headers: HeaderList }>();

  proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    try { requests.set(this, { method: String(args[0]).toUpperCase(), url: new URL(String(args[1]), document.baseURI).href, headers: [] }); } catch {}
    return Reflect.apply(open, this, args);
  } as typeof open;

  proto.setRequestHeader = function (name, value) {
    setRequestHeader.call(this, name, value);
    requests.get(this)?.headers.push([name.toLowerCase(), String(value)]);
  };

  proto.send = function (body) {
    try {
      const info = requests.get(this);
      if (info) {
        const startedAt = Date.now();
        const own = body instanceof Document ? { body: { kind: "omitted", reason: "XML document" } as CapturedBody } : readBodyInit(body);
        if (own.type && !info.headers.some(([k]) => k === "content-type")) info.headers.push(["content-type", own.type]);
        const rec = begin({ via: "xhr", method: info.method, url: info.url, requestHeaders: info.headers, requestBody: own.body, startedAt });
        if (rec) {
          if (rec.linkId) setRequestHeader.call(this, LINK_HEADER, rec.linkId);
          let failure = "Network error (or blocked by CORS)";
          this.addEventListener("abort", () => { failure = "Aborted"; }, { once: true });
          this.addEventListener("timeout", () => { failure = "Timed out"; }, { once: true });
          this.addEventListener("loadend", () => { try { finishXhr(this, rec, startedAt, failure); } catch {} }, { once: true });
        }
      }
    } catch {}
    return send.call(this, body);
  };
}

function finishXhr(xhr: XMLHttpRequest, rec: Recording, startedAt: number, failure: string) {
  const durationMs = Date.now() - startedAt;
  if (xhr.status === 0) return rec.update({ state: "error", error: failure, durationMs });
  const responseHeaders = xhr.getAllResponseHeaders().trim().split(/\r?\n/).filter(Boolean).map((line): [string, string] => {
    const at = line.indexOf(":");
    return [line.slice(0, at), line.slice(at + 1).trim()];
  });
  const skip = skipReason(xhr.getResponseHeader("content-type"));
  let responseBody: CapturedBody | undefined;
  if (skip) responseBody = { kind: "omitted", reason: skip };
  else if (xhr.responseType === "" || xhr.responseType === "text" || xhr.responseType === "json") {
    const text = xhr.responseType === "json" ? JSON.stringify(xhr.response) : xhr.responseText;
    if (text) responseBody = { kind: "text", text: text.slice(0, MAX_BODY), ...(text.length > MAX_BODY && { truncated: true }) };
  } else responseBody = { kind: "omitted", reason: xhr.responseType };
  rec.update({ state: "done", status: xhr.status, statusText: xhr.statusText, responseHeaders, responseBody, durationMs });
}

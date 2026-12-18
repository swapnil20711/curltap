import type { CapturedBody, CurltapLog, HeaderList, RedactOptions } from "./types.js";

export const REDACTED = "REDACTED";
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const SENSITIVE = /(password|passwd|passphrase|secret|token|apikey|accesskey|privatekey|signature|credential|credentials)$/;
const HEADERS = new Set(["authorization", "proxyauthorization", "cookie", "setcookie"]);

export type Redactor = (log: CurltapLog) => CurltapLog;

export function createRedactor(options: RedactOptions | false = {}): Redactor {
  if (options === false) return (log) => log;
  const extraHeaders = new Set(options.headers?.map(normalize));
  const extraKeys = new Set(options.keys?.map(normalize));
  const isKey = (k: string) => {
    const n = normalize(k);
    return SENSITIVE.test(n) || n === "authorization" || extraKeys.has(n);
  };
  const isHeader = (k: string) => {
    const n = normalize(k);
    return HEADERS.has(n) || extraHeaders.has(n) || isKey(k);
  };

  // Rewrites only the sensitive pairs so every other byte stays as it was sent.
  const params = (s: string) =>
    s.replace(/(^|&)([^=&]*)=([^&]*)/g, (all, sep: string, key: string) => {
      let name = key;
      try { name = decodeURIComponent(key.replace(/\+/g, " ")); } catch {}
      return isKey(name) ? `${sep}${key}=${REDACTED}` : all;
    });

  const url = (u: string) => {
    const [, base = "", query, hash = ""] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(u) ?? [];
    const clean = base.replace(/^([a-z][\w+.-]*:\/\/)[^/@]*@/i, `$1${REDACTED}@`);
    return clean + (query === undefined ? "" : `?${params(query)}`) + hash;
  };

  const walk = (v: unknown): { value: unknown; changed: boolean } => {
    if (Array.isArray(v)) {
      const items = v.map(walk);
      return { value: items.map((i) => i.value), changed: items.some((i) => i.changed) };
    }
    if (v && typeof v === "object") {
      let changed = false;
      const entries = Object.entries(v).map(([k, val]) => {
        if (val !== null && isKey(k)) { changed = true; return [k, REDACTED]; }
        const r = walk(val);
        changed ||= r.changed;
        return [k, r.value];
      });
      return { value: Object.fromEntries(entries), changed };
    }
    return { value: v, changed: false };
  };

  const text = (s: string, contentType: string) => {
    if (contentType.includes("x-www-form-urlencoded")) return params(s);
    try {
      const r = walk(JSON.parse(s));
      return r.changed ? JSON.stringify(r.value) : s;
    } catch {}
    // Truncated JSON, RSC payloads, raw multipart: best effort.
    return s
      .replace(/"([^"\\\r\n]{1,100})"(\s*:\s*)("(?:[^"\\]|\\.)*(?:"|$)|-?\d[\d.eE+-]*)/g, (all, k: string, sep: string) =>
        isKey(k) ? `"${k}"${sep}"${REDACTED}"` : all)
      .replace(/(name="([^"\r\n]*)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([\s\S]*?)(?=\r?\n--|$)/g, (all, head: string, k: string) =>
        isKey(k) ? head + REDACTED : all);
  };

  const headers = (h: HeaderList): HeaderList =>
    h.map(([k, v]) => [k, isHeader(k) ? REDACTED : /^(location|referer)$/i.test(k) ? url(v) : v]);

  const body = (b: CapturedBody | undefined, h: HeaderList = []): CapturedBody | undefined => {
    if (b?.kind === "text") {
      const type = h.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
      return { ...b, text: text(b.text, type) };
    }
    if (b?.kind === "form")
      return { kind: "form", fields: b.fields.map((f) => (f.value !== undefined && isKey(f.name) ? { ...f, value: REDACTED } : f)) };
    return b;
  };

  return (log) => ({
    ...log,
    url: url(log.url),
    incoming: log.incoming && { ...log.incoming, path: url(log.incoming.path) },
    requestHeaders: headers(log.requestHeaders),
    requestBody: body(log.requestBody, log.requestHeaders),
    responseHeaders: log.responseHeaders && headers(log.responseHeaders),
    responseBody: body(log.responseBody, log.responseHeaders),
  });
}

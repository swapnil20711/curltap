import type { CapturedBody, CurltapLog, HeaderList } from "./types.js";

export const LINK_HEADER = "x-curltap-id";
export const MAX_BODY = 64 * 1024;

export const newId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export const errorMessage = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  const cause = e.cause instanceof Error ? ` (${e.cause.message || (e.cause as { code?: string }).code})` : "";
  return `${e.name}: ${e.message}${cause}`;
};

export function decodeBody(bytes: Uint8Array, truncated = false): CapturedBody {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    if (!text.includes("\0")) return truncated ? { kind: "text", text, truncated } : { kind: "text", text };
  } catch {}
  return { kind: "omitted", reason: "binary data" };
}

function limitText(text: string): CapturedBody {
  return text.length > MAX_BODY ? { kind: "text", text: text.slice(0, MAX_BODY), truncated: true } : { kind: "text", text };
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<CapturedBody> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size <= MAX_BODY) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  const truncated = size > MAX_BODY;
  if (truncated) void reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return decodeBody(truncated ? all.subarray(0, MAX_BODY) : all, truncated);
}

/** Why a response body should not be read, if so. */
export function skipReason(contentType: string | null | undefined): string | undefined {
  if (!contentType) return;
  if (/event-stream|ndjson/i.test(contentType)) return "live stream";
  if (/^(image|audio|video|font)\/(?!svg)|octet-stream|zip|pdf|wasm/i.test(contentType)) return contentType.split(";")[0];
  return;
}

export function readBodyInit(body: unknown): { body?: CapturedBody; type?: string } {
  if (body == null) return {};
  if (typeof body === "string") return { body: limitText(body), type: "text/plain;charset=UTF-8" };
  if (body instanceof URLSearchParams)
    return { body: limitText(body.toString()), type: "application/x-www-form-urlencoded;charset=UTF-8" };
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const fields = [...body.entries()].map(([name, v]) =>
      typeof v === "string" ? { name, value: v.slice(0, MAX_BODY) } : { name, filename: v.name, type: v.type || undefined });
    return { body: { kind: "form", fields } };
  }
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return { body: decodeBody(bytes.slice(0, MAX_BODY), bytes.byteLength > MAX_BODY) };
  }
  if (typeof Blob !== "undefined" && body instanceof Blob)
    return { body: { kind: "omitted", reason: "Blob" }, type: body.type || undefined };
  return { body: { kind: "omitted", reason: "stream" } };
}

export type LogPatch = Partial<CurltapLog>;
export interface Recording {
  update(patch: LogPatch): void;
  /** False when this request turned out not to be recordable. */
  active(): boolean;
  /** Set to send a link header with the request. */
  linkId?: string;
}
export type Begin = (start: Pick<CurltapLog, "via" | "method" | "url" | "requestHeaders" | "requestBody" | "startedAt">) => Recording | undefined;

/** Wrap a fetch function. Failures in here must never affect the app's request. */
export function tapFetch(original: typeof fetch, begin: Begin, baseUrl?: () => string): typeof fetch {
  const tapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const startedAt = Date.now();
    let rec: Recording | undefined;
    try {
      const request = typeof Request !== "undefined" && input instanceof Request ? input : undefined;
      const url = new URL(request ? request.url : String(input), baseUrl?.()).href;
      const headers = new Headers(init?.headers ?? request?.headers);
      const own = readBodyInit(init?.body);
      const requestHeaders: HeaderList = [...headers.entries()];
      if (own.type && !headers.has("content-type")) requestHeaders.push(["content-type", own.type]);
      rec = begin({
        via: "fetch",
        method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
        url, requestHeaders, requestBody: own.body, startedAt,
      });
      if (rec && init?.body == null && request?.body && !request.bodyUsed) {
        const r = rec;
        const copy = request.clone().body;
        if (copy) readStream(copy).then((requestBody) => r.update({ requestBody }), () => {});
      }
      if (rec?.linkId) {
        headers.set(LINK_HEADER, rec.linkId);
        init = { ...init, headers };
      }
    } catch {}

    const result = original.call(globalThis, input, init);
    if (!rec) return result;
    const r = rec;
    return result.then(
      (res) => {
        try { recordResponse(r, res, startedAt); } catch {}
        return res;
      },
      (err) => {
        try { r.update({ state: "error", error: errorMessage(err), durationMs: Date.now() - startedAt }); } catch {}
        throw err;
      },
    );
  };
  // Keep static members some runtimes attach to fetch (e.g. preconnect).
  return Object.assign(tapped, original) as typeof fetch;
}

function recordResponse(rec: Recording, res: Response, startedAt: number) {
  if (!rec.active()) return;
  const skip = skipReason(res.headers.get("content-type"));
  rec.update({
    state: "done",
    status: res.status,
    statusText: res.statusText,
    responseHeaders: [...res.headers.entries()],
    durationMs: Date.now() - startedAt,
    responseBody: skip ? { kind: "omitted", reason: skip } : undefined,
  });
  if (skip || !res.body || res.bodyUsed) return;
  const copy = res.clone().body;
  if (copy) readStream(copy).then((responseBody) => rec.update({ responseBody }), () => {});
}

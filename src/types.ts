export type HeaderList = [name: string, value: string][];

export type CapturedBody =
  | { kind: "text"; text: string; truncated?: boolean }
  | { kind: "form"; fields: { name: string; value?: string; filename?: string; type?: string }[] }
  | { kind: "omitted"; reason: string };

export interface CurltapLog {
  id: string;
  source: "browser" | "server";
  via: "fetch" | "xhr" | "http";
  method: string;
  url: string;
  requestHeaders: HeaderList;
  requestBody?: CapturedBody;
  startedAt: number;
  durationMs?: number;
  state: "pending" | "done" | "error";
  status?: number;
  statusText?: string;
  responseHeaders?: HeaderList;
  responseBody?: CapturedBody;
  error?: string;
  /** Server logs: answered by Next's cache or deduplicated, so no request was sent. */
  cached?: boolean;
  /** Server logs: id of the browser request that triggered this call. */
  parentId?: string;
  /** Server logs: the request your app was handling when it made this call. */
  incoming?: { id: string; method: string; path: string };
}

export interface RedactOptions {
  /** Extra header names to redact. */
  headers?: string[];
  /** Extra query-param / body keys to redact. */
  keys?: string[];
}

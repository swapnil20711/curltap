import type { CurltapLog } from "./types.js";

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// Set by curl itself, or meaningless when replayed.
const SKIP = new Set(["host", "content-length", "connection", "transfer-encoding", "accept-encoding", "x-curltap-id"]);

type CurlInput = Pick<CurltapLog, "method" | "url" | "requestHeaders" | "requestBody">;

/** Build a shell-safe cURL command for a captured request. */
export function toCurl(log: CurlInput): string {
  const { requestBody: body } = log;
  const method = log.method.toUpperCase();
  const hasBody = body?.kind === "text" || body?.kind === "form";
  const parts: string[] = [];

  let start = "curl";
  if (/[[\]{}]/.test(log.url)) start += " --globoff";
  if (method === "HEAD") start += " --head";
  else if (method !== (hasBody ? "POST" : "GET")) start += ` -X ${quote(method)}`;
  parts.push(`${start} ${quote(log.url)}`);

  let hasContentType = false;
  for (const [name, value] of log.requestHeaders) {
    const lower = name.toLowerCase();
    if (lower === "accept-encoding") parts.push("--compressed");
    if (SKIP.has(lower)) continue;
    if (lower === "content-type") {
      hasContentType = true;
      if (body?.kind === "form") continue; // curl generates its own boundary
    }
    parts.push(`-H ${quote(value === "" ? `${name};` : `${name}: ${value}`)}`);
  }

  if (body?.kind === "text") {
    // Without this curl would claim the body is form-urlencoded.
    if (!hasContentType) parts.push(`-H 'content-type:'`);
    parts.push(`--data-raw ${quote(body.text)}`);
  } else if (body?.kind === "form") {
    for (const f of body.fields) {
      if (f.filename === undefined) parts.push(`--form-string ${quote(`${f.name}=${f.value ?? ""}`)}`);
      else {
        const file = f.filename.replace(/[\\"]/g, "\\$&");
        parts.push(`-F ${quote(`${f.name}=@"${file}"${f.type ? `;type=${f.type}` : ""}`)}`);
      }
    }
  }
  return parts.join(" \\\n  ");
}

/** Reasons the command from toCurl() would not exactly replay the request. */
export function curlWarnings(log: CurlInput & Partial<CurltapLog>): string[] {
  const out: string[] = [];
  if (log.cached) out.push("Next answered this from its cache, so no request was sent. The cURL shows the request it would have made.");
  const b = log.requestBody;
  if (b?.kind === "text" && b.truncated) out.push("The request body was truncated.");
  if (b?.kind === "omitted") out.push(`The request body is missing: ${b.reason}.`);
  if (b?.kind === "form" && b.fields.some((f) => f.filename !== undefined)) out.push("File uploads point to files in your current folder.");
  if (JSON.stringify([log.url, log.requestHeaders, b]).includes("REDACTED")) out.push("Secrets were redacted. Fill them in before running.");
  if (log.source === "browser") out.push("Cookies and headers added by the browser are not visible to JavaScript.");
  return out;
}

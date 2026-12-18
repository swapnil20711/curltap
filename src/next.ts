import { type ServerState, getState, resolveOwner } from "./state.js";

// Re-run `allow` regularly so a revoked user doesn't keep an open stream.
const REAUTH_MS = 5 * 60_000;
const notFound = (message = "Not found") => new Response(message, { status: 404, headers: { "cache-control": "no-store" } });

async function authorize(req: Request): Promise<{ state: ServerState; owner: string } | undefined> {
  // Reading headers first also keeps Next from prerendering this route.
  const site = req.headers.get("sec-fetch-site");
  const state = getState();
  if (!state || site === "cross-site") return;
  const owner = await resolveOwner(state, req.url, req.headers);
  return owner ? { state, owner } : undefined;
}

/** Streams server logs to the panel. `?probe` only checks access. */
export async function GET(req: Request): Promise<Response> {
  const auth = await authorize(req);
  if (!auth) {
    return process.env.NODE_ENV === "development" && !getState()
      ? notFound("[curltap] registerCurltap() has not run. Call it from register() in instrumentation.ts.")
      : notFound();
  }
  if (new URL(req.url).searchParams.has("probe")) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

  const { state, owner } = auth;
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try { controller.enqueue(encoder.encode(text)); } catch { stop(); }
      };
      const event = (data: unknown) => send(`data: ${JSON.stringify(data)}\n\n`);
      const unsubscribe = state.store.subscribe(owner, event);
      const heartbeat = setInterval(() => send(": ping\n\n"), 15_000);
      const reauth = state.allow && setTimeout(() => stop(), REAUTH_MS);
      stop = () => {
        stop = () => {};
        unsubscribe();
        clearInterval(heartbeat);
        clearTimeout(reauth);
        try { controller.close(); } catch {}
      };
      if (req.signal.aborted) return stop();
      req.signal.addEventListener("abort", () => stop(), { once: true });
      event({ type: "init", logs: state.store.list(owner) });
    },
    cancel: () => stop(),
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
  });
}

/** Clears the caller's server logs. */
export async function DELETE(req: Request): Promise<Response> {
  const auth = await authorize(req);
  if (!auth) return notFound();
  auth.state.store.clear(auth.owner);
  return new Response(null, { status: 204 });
}

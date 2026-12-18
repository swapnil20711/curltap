import type { AsyncLocalStorage } from "node:async_hooks";
import type { Redactor } from "./redact.js";
import type { CurltapLog } from "./types.js";

/** What `allow` receives: enough to verify a session, in both capture and the log route. */
export interface AllowRequest {
  url: string;
  headers: Headers;
  cookies: Record<string, string>;
}
/** Return a stable user id to enable curltap for that user, or a falsy value to deny. */
export type Allow = (req: AllowRequest) => string | null | undefined | false | Promise<string | null | undefined | false>;

export interface Owner { key: string | null | undefined; ready: Promise<void> }
export interface Context {
  ignore?: boolean;
  id: string;
  method: string;
  path: string;
  parentId?: string;
  headers?: () => Headers;
  owner?: Owner;
}
export type StoreEvent = { type: "log"; log: CurltapLog } | { type: "clear" };

const MAX_OWNERS = 50;

export class LogStore {
  private owners = new Map<string, { logs: Map<string, CurltapLog> }>();
  private listeners = new Map<string, Set<(e: StoreEvent) => void>>();
  constructor(public limit: number) {}

  list(owner: string): CurltapLog[] {
    return [...(this.owners.get(owner)?.logs.values() ?? [])];
  }
  upsert(owner: string, log: CurltapLog, isNew: boolean) {
    let entry = this.owners.get(owner);
    if (!entry) {
      if (!isNew) return;
      if (this.owners.size >= MAX_OWNERS) this.owners.delete(this.owners.keys().next().value!);
      this.owners.set(owner, (entry = { logs: new Map() }));
    }
    // A late update must not bring back a cleared or evicted log.
    if (!isNew && !entry.logs.has(log.id)) return;
    entry.logs.set(log.id, log);
    if (entry.logs.size > this.limit) entry.logs.delete(entry.logs.keys().next().value!);
    this.emit(owner, { type: "log", log });
  }
  clear(owner: string) {
    this.owners.delete(owner);
    this.emit(owner, { type: "clear" });
  }
  subscribe(owner: string, fn: (e: StoreEvent) => void): () => void {
    const set = this.listeners.get(owner) ?? new Set();
    this.listeners.set(owner, set.add(fn));
    return () => {
      set.delete(fn);
      if (!set.size && this.listeners.get(owner) === set) this.listeners.delete(owner);
    };
  }
  private emit(owner: string, e: StoreEvent) {
    for (const fn of this.listeners.get(owner) ?? []) try { fn(e); } catch {}
  }
}

export interface ServerState {
  store: LogStore;
  context: AsyncLocalStorage<Context>;
  redact: Redactor;
  allow?: Allow;
  ignored: (url: string) => boolean;
}

// Next bundles instrumentation and route handlers separately, so module state
// is not shared between them. globalThis is.
const KEY = Symbol.for("curltap.server");
type Global = { [KEY]?: ServerState };
export const getState = () => (globalThis as Global)[KEY];
export const setState = (s: ServerState) => { (globalThis as Global)[KEY] = s; };

const DEV_OWNER = "dev";

/** Resolve who a request belongs to. Null means: do not record, do not show. */
export async function resolveOwner(state: ServerState, url: string, headers: Headers): Promise<string | null> {
  if (!state.allow) return DEV_OWNER;
  const cookies: Record<string, string> = {};
  for (const part of headers.get("cookie")?.split(";") ?? []) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const raw = part.slice(eq + 1).trim();
    let value = raw;
    try { value = decodeURIComponent(raw); } catch {}
    cookies[part.slice(0, eq).trim()] = value;
  }
  try {
    const ctx: Context = { ignore: true, id: "", method: "", path: "" }; // don't record allow()'s own calls
    const user = await state.context.run(ctx, async () => state.allow!({ url, headers, cookies }));
    return typeof user === "string" && user ? `user:${user}` : null;
  } catch {
    return null;
  }
}

export function ownerOf(state: ServerState, ctx: Context | undefined): Owner {
  if (!state.allow) return { key: DEV_OWNER, ready: Promise.resolve() };
  if (!ctx?.headers) return { key: null, ready: Promise.resolve() }; // belongs to nobody
  if (!ctx.owner) {
    const owner: Owner = { key: undefined, ready: Promise.resolve() };
    owner.ready = resolveOwner(state, ctx.path, ctx.headers()).then((k) => { owner.key = k; });
    ctx.owner = owner;
  }
  return ctx.owner;
}

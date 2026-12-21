import type { CurltapLog } from "./types.js";

export interface Group {
  id: string;
  startedAt: number;
  /** The browser request, when there is one. */
  parent?: CurltapLog;
  /** Otherwise: the incoming request these server calls belong to. */
  title?: string;
  children: CurltapLog[];
}

/** Nest server calls under the browser request, or page render, that caused them. */
export function buildTimeline(browser: CurltapLog[], server: CurltapLog[]): Group[] {
  const groups = new Map<string, Group>();
  for (const log of browser) groups.set(log.id, { id: log.id, startedAt: log.startedAt, parent: log, children: [] });
  for (const log of server) {
    const linked = log.parentId ? groups.get(log.parentId) : undefined;
    if (linked) { linked.children.push(log); continue; }
    const id = log.incoming?.id ?? "background";
    let group = groups.get(id);
    if (!group) {
      const title = log.incoming ? `${log.incoming.method} ${log.incoming.path}` : "Outside a request";
      groups.set(id, (group = { id, startedAt: log.startedAt, title, children: [] }));
    }
    group.children.push(log);
  }
  return [...groups.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Filter by source and text. A matching request keeps all its server calls,
 * and a matching server call keeps the request that caused it.
 */
export function filterTimeline(groups: Group[], source: "all" | "browser" | "server", query: string) {
  const q = query.trim().toLowerCase();
  const bySource = (l: CurltapLog) => source === "all" || l.source === source;
  const hit = (l: CurltapLog) => `${l.method} ${l.url} ${l.status ?? ""}${l.cached ? " cached" : ""}`.toLowerCase().includes(q);
  return groups
    .map((g) => {
      const head = g.parent ? hit(g.parent) : (g.title ?? "").toLowerCase().includes(q);
      const children = g.children.filter((c) => bySource(c) && (head || hit(c)));
      return { ...g, children, showParent: !!g.parent && bySource(g.parent) && (head || children.length > 0) };
    })
    .filter((g) => g.showParent || g.children.length);
}

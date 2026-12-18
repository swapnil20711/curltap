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

"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { browserLogs, untappedFetch } from "./client.js";
import { curlWarnings, toCurl } from "./curl.js";
import { applyGesture, clampPoint, clampRect, defaultRect, DRAG_THRESHOLD, parsePoint, parseRect, type Gesture, type Point, type Rect } from "./layout.js";
import { buildTimeline, filterTimeline } from "./timeline.js";
import type { CapturedBody, CurltapLog, HeaderList } from "./types.js";

const CSS = `
:host{all:initial}
*{box-sizing:border-box}
.root{font:12px/1.45 ui-sans-serif,system-ui,sans-serif;color:#e6e6e6;color-scheme:dark}
button,input{font:inherit;color:inherit}
button{background:none;border:0;cursor:pointer;padding:4px 8px;border-radius:5px}
button:hover{background:#2c2c2f}
button:focus-visible,input:focus-visible{outline:2px solid #6ea8fe;outline-offset:-1px}
.fab{position:fixed;right:16px;bottom:16px;z-index:2147483000;touch-action:none;user-select:none;background:#18181a;border:1px solid #3a3a3e;border-radius:999px;padding:7px 13px;box-shadow:0 4px 16px #0006}
.panel{position:fixed;z-index:2147483000;display:flex;flex-direction:column;background:#18181a;border:1px solid #3a3a3e;border-radius:10px;box-shadow:0 12px 40px #0008;overflow:hidden}
.bar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:6px 8px;border-bottom:1px solid #303034;cursor:move;touch-action:none;user-select:none}
.handle{padding:0 6px 0 2px;color:#a0a0a6;font-weight:600;white-space:nowrap}
.bar button,.bar input{cursor:auto}.bar button{cursor:pointer}
.grip{position:absolute;z-index:1;touch-action:none}
.grip.n,.grip.s{left:8px;right:8px;height:6px;cursor:ns-resize}.grip.n{top:0}.grip.s{bottom:0}
.grip.e,.grip.w{top:8px;bottom:8px;width:6px;cursor:ew-resize}.grip.e{right:0}.grip.w{left:0}
.grip.ne,.grip.nw,.grip.se,.grip.sw{width:12px;height:12px}
.grip.nw{top:0;left:0;cursor:nwse-resize}.grip.se{bottom:0;right:0;cursor:nwse-resize}
.grip.ne{top:0;right:0;cursor:nesw-resize}.grip.sw{bottom:0;left:0;cursor:nesw-resize}
.grip.se::after{content:"";position:absolute;right:5px;bottom:5px;width:7px;height:7px;border-right:2px solid #55555b;border-bottom:2px solid #55555b}
.bar input{flex:1;min-width:90px;background:#0f0f10;border:1px solid #303034;border-radius:5px;padding:4px 8px}
.on{background:#34343a}
.warn{padding:6px 10px;color:#f2c261;border-bottom:1px solid #303034}
.main{flex:1;display:flex;min-height:0}
.list{flex:1;min-width:0;overflow:auto;padding:4px}
.detail{flex:1.2;min-width:0;overflow:auto;padding:10px;border-left:1px solid #303034}
.row{display:flex;width:100%;gap:8px;align-items:baseline;text-align:left;font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
.child{padding-left:26px}
.title{padding:5px 8px 2px;color:#a0a0a6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.url{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag{font-size:10px;padding:0 5px;border-radius:3px;background:#26384f;color:#9ecbff}
.tag.server{background:#3b2d52;color:#d3b5ff}
.tag.note{background:#2c2c2f;color:#a0a0a6}
.ok{color:#7ed491}.bad{color:#ff8f87}.dim{color:#a0a0a6}
.empty{padding:28px;text-align:center;color:#a0a0a6}
h4{margin:14px 0 4px;font-size:11px;color:#a0a0a6;font-weight:600}
pre{margin:0;padding:8px;background:#0f0f10;border-radius:6px;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.5 ui-monospace,Menlo,monospace}
.copy{background:#2f6feb;color:#fff;padding:5px 12px}.copy:hover{background:#4480f0}
@media(max-width:640px){.main{flex-direction:column}.detail{border-left:0;border-top:1px solid #303034}}
`;

function useShadowRoot() {
  const [root, setRoot] = useState<ShadowRoot>();
  useEffect(() => {
    const host = document.createElement("curltap-panel");
    const shadow = host.attachShadow({ mode: "open" });
    // Unlike a <style> tag, this works under a strict CSP.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];
    document.body.append(host);
    setRoot(shadow);
    return () => host.remove();
  }, []);
  return root;
}

const RECT_KEY = "curltap:rect";
const GRIPS: Gesture[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

/** Panel position and size: drag the bar to move, drag an edge to resize, double-click the bar to reset. Saved per site. */
function usePanelRect() {
  const [rect, setRect] = useState<Rect>();
  const live = useRef<Rect | undefined>(undefined);
  live.current = rect;

  useEffect(() => {
    let saved: Rect | undefined;
    try { saved = parseRect(localStorage.getItem(RECT_KEY)); } catch {}
    setRect(clampRect(saved ?? defaultRect(viewport()), viewport()));
    const onResize = () => setRect((r) => r && clampRect(r, viewport()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const save = (r: Rect | undefined) => {
    try { r ? localStorage.setItem(RECT_KEY, JSON.stringify(r)) : localStorage.removeItem(RECT_KEY); } catch {}
  };

  const begin = (gesture: Gesture) => (e: ReactPointerEvent<HTMLElement>) => {
    const start = live.current;
    if (!start || e.button !== 0) return;
    if (gesture === "move" && (e.target as Element).closest("button,input,a")) return;
    e.preventDefault();
    const el = e.currentTarget;
    const { clientX: sx, clientY: sy, pointerId } = e;
    el.setPointerCapture(pointerId);
    const move = (ev: PointerEvent) => setRect(applyGesture(start, gesture, ev.clientX - sx, ev.clientY - sy, viewport()));
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      save(live.current);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const reset = () => { save(undefined); setRect(defaultRect(viewport())); };
  return { rect, begin, reset };
}

const FAB_KEY = "curltap:fab";

/** The closed button can be dragged anywhere too. A press that barely moves is still a click. */
function useFabPosition() {
  const [pos, setPos] = useState<Point>();
  const ref = useRef<HTMLButtonElement>(null);
  const dragged = useRef(false);

  const size = () => {
    const r = ref.current?.getBoundingClientRect();
    return { w: r?.width ?? 0, h: r?.height ?? 0 };
  };

  useEffect(() => {
    try { const saved = parsePoint(localStorage.getItem(FAB_KEY)); if (saved) setPos(saved); } catch {}
    const onResize = () => setPos((p) => p && clampPoint(p, size(), viewport()));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const { clientX: sx, clientY: sy, pointerId } = e;
    let last: Point | undefined;
    dragged.current = false;
    // Capture now, or a quick drag leaves the button before the first move arrives. The click still fires.
    e.preventDefault();
    el.setPointerCapture(pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!dragged.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragged.current = true;
      last = clampPoint({ x: r.left + dx, y: r.top + dy }, { w: r.width, h: r.height }, viewport());
      setPos(last);
    };
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      if (last) try { localStorage.setItem(FAB_KEY, JSON.stringify(last)); } catch {}
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  /** True once, right after a drag: the click that ends a drag should not open the panel. */
  const consumeDrag = () => { const d = dragged.current; dragged.current = false; return d; };
  const style = pos ? { left: pos.x, top: pos.y, right: "auto", bottom: "auto" } : undefined;
  return { ref, style, onPointerDown, consumeDrag };
}

type Connection = "connecting" | "slow" | "live" | "failed";
type Message = { type: "init"; logs: CurltapLog[] } | { type: "log"; log: CurltapLog } | { type: "clear" };

function useServerLogs(endpoint: string) {
  const [logs, setLogs] = useState<CurltapLog[]>([]);
  const [connection, setConnection] = useState<Connection>("connecting");
  useEffect(() => {
    let source: EventSource | undefined;
    let slow: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      // Browsers allow about 6 HTTP/1.1 connections per host across all tabs.
      if (document.hidden) { clearTimeout(slow); source?.close(); source = undefined; return; }
      if (source) return;
      const es = (source = new EventSource(endpoint));
      // Browsers allow ~6 connections per host: with many tabs open this one can wait forever.
      setConnection((c) => (c === "slow" ? "connecting" : c));
      slow = setTimeout(() => setConnection((c) => (c === "connecting" ? "slow" : c)), 5000);
      es.onopen = () => { clearTimeout(slow); setConnection("live"); };
      es.onerror = () => setConnection(es.readyState === EventSource.CLOSED ? "failed" : "connecting");
      es.onmessage = (e) => {
        const msg = JSON.parse(e.data) as Message;
        if (msg.type === "init") setLogs(msg.logs);
        else if (msg.type === "clear") setLogs([]);
        else setLogs((prev) => prev.some((l) => l.id === msg.log.id) ? prev.map((l) => (l.id === msg.log.id ? msg.log : l)) : [...prev, msg.log].slice(-1000));
      };
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => { document.removeEventListener("visibilitychange", sync); clearTimeout(slow); source?.close(); };
  }, [endpoint]);
  return { logs, connection };
}

const pretty = (text: string) => {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
};

function Body({ title, body }: { title: string; body?: CapturedBody }) {
  if (!body) return null;
  const text = body.kind === "text" ? pretty(body.text) + (body.truncated ? "\n… truncated" : "")
    : body.kind === "form" ? body.fields.map((f) => `${f.name} = ${f.filename === undefined ? f.value : `[file ${f.filename}]`}`).join("\n")
    : `Not captured: ${body.reason}`;
  return <><h4>{title}</h4><pre>{text}</pre></>;
}

const Headers = ({ title, list }: { title: string; list?: HeaderList }) =>
  list?.length ? <><h4>{title}</h4><pre>{list.map(([k, v]) => `${k}: ${v}`).join("\n")}</pre></> : null;

function CopyButton({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy as cURL");
  useEffect(() => {
    if (label === "Copy as cURL") return;
    const t = setTimeout(() => setLabel("Copy as cURL"), 1500);
    return () => clearTimeout(t);
  }, [label]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setLabel("Copied"); }
    catch { setLabel("Copy failed, select it below"); }
  };
  return <button className="copy" onClick={copy}>{label}</button>;
}

function Detail({ log }: { log: CurltapLog }) {
  const curl = toCurl(log);
  return (
    <div className="detail">
      <CopyButton key={log.id} text={curl} />
      <h4>cURL</h4>
      <pre>{curl}</pre>
      {curlWarnings(log).map((w) => <div key={w} className="dim">{w}</div>)}
      {log.error && <><h4>Error</h4><pre className="bad">{log.error}</pre></>}
      <Headers title="Request headers" list={log.requestHeaders} />
      <Body title="Request body" body={log.requestBody} />
      <Headers title={`Response headers (${log.status ?? "none"} ${log.statusText ?? ""})`} list={log.responseHeaders} />
      <Body title="Response body" body={log.responseBody} />
    </div>
  );
}

const isPrefetch = (log: CurltapLog) =>
  log.source === "browser" && log.requestHeaders.some(([k, v]) => k.toLowerCase() === "next-router-prefetch" && v === "1");

const shortUrl = (url: string) => {
  const u = new URL(url);
  return u.origin === location.origin ? u.pathname + u.search : u.host + u.pathname + u.search;
};

function Row({ log, child, selected, onSelect }: { log: CurltapLog; child?: boolean; selected: boolean; onSelect: (id: string) => void }) {
  const bad = log.state === "error" || (log.status ?? 0) >= 400;
  return (
    <button className={`row${child ? " child" : ""}${selected ? " on" : ""}`} title={log.url} onClick={() => onSelect(log.id)}>
      <span className={`tag ${log.source}`}>{log.source}</span>
      {log.cached && <span className="tag note" title="Answered by Next's cache: no request was sent">cached</span>}
      {isPrefetch(log) && <span className="tag note" title="A <Link> prefetch, not a page visit">prefetch</span>}
      <span>{log.method}</span>
      <span className="url">{shortUrl(log.url)}</span>
      <span className={log.state === "pending" ? "dim" : bad ? "bad" : "ok"}>{log.state === "pending" ? "…" : log.status ?? "ERR"}</span>
      <span className="dim">{log.durationMs === undefined ? "" : `${log.durationMs}ms`}</span>
    </button>
  );
}

export default function Panel({ endpoint, defaultOpen = false }: { endpoint: string; defaultOpen?: boolean }) {
  const root = useShadowRoot();
  const browser = useSyncExternalStore(browserLogs.subscribe, browserLogs.get, browserLogs.getServer);
  const { logs: server, connection } = useServerLogs(endpoint);
  const [open, setOpen] = useState(defaultOpen);
  const [source, setSource] = useState<"all" | "browser" | "server">("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const { rect, begin, reset } = usePanelRect();
  const fab = useFabPosition();

  const groups = useMemo(() => {
    return filterTimeline(buildTimeline(browser, server), source, query);
  }, [browser, server, source, query]);

  if (!root || !rect) return null;
  const selected = [...browser, ...server].find((l) => l.id === selectedId);
  const total = browser.length + server.length;
  const clear = () => {
    browserLogs.clear();
    untappedFetch(endpoint, { method: "DELETE" }).catch(() => {});
  };

  return createPortal(
    <div className="root">
      {!open ? (
        <button
          ref={fab.ref}
          className="fab"
          style={fab.style}
          title="Click to open · drag to move"
          onPointerDown={fab.onPointerDown}
          onClick={() => { if (!fab.consumeDrag()) setOpen(true); }}
        >
          curltap · {total}
        </button>
      ) : (
        <div className="panel" role="region" aria-label="curltap network log" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          {GRIPS.map((g) => <div key={g} className={`grip ${g}`} aria-hidden onPointerDown={begin(g)} />)}
          <div className="bar" title="Drag to move · double-click to reset" onPointerDown={begin("move")} onDoubleClick={(e) => { if (!(e.target as Element).closest("button,input")) reset(); }}>
            <span className="handle" aria-hidden>⠿ curltap</span>
            {(["all", "browser", "server"] as const).map((s) => (
              <button key={s} className={source === s ? "on" : ""} aria-pressed={source === s} onClick={() => setSource(s)}>
                {s[0]!.toUpperCase() + s.slice(1)}
              </button>
            ))}
            <input aria-label="Filter requests" placeholder="Filter by URL, method or status" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button onClick={clear}>Clear</button>
            <button aria-label="Close panel" onClick={() => setOpen(false)}>✕</button>
          </div>
          {connection === "slow" && <div className="warn">Still connecting to {endpoint}, so server calls can't show yet. Too many open tabs of this site can cause this: close some and reload.</div>}
          {connection === "failed" && <div className="warn">No server logs: {endpoint} is not responding. Check the route file and registerCurltap().</div>}
          <div className="main">
            <div className="list">
              {groups.length === 0 && <div className="empty">{total ? "No requests match." : "No requests yet."}</div>}
              {groups.map((g) => (
                <div key={g.id}>
                  {g.title && <div className="title" title={g.title}>{g.title}</div>}
                  {g.showParent && <Row log={g.parent!} selected={g.parent!.id === selectedId} onSelect={setSelectedId} />}
                  {g.children.map((l) => <Row key={l.id} log={l} child selected={l.id === selectedId} onSelect={setSelectedId} />)}
                </div>
              ))}
            </div>
            {selected && <Detail log={selected} />}
          </div>
        </div>
      )}
    </div>,
    root,
  );
}

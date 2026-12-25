/** Where the panel sits on screen, in viewport pixels. */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Viewport { width: number; height: number }

/** "move" drags the panel; any mix of n/s/e/w resizes from that edge or corner. */
export type Gesture = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const MIN_W = 360;
export const MIN_H = 180;
const GAP = 12;

/** Bottom right, like before the panel could move. */
export function defaultRect(vp: Viewport): Rect {
  const w = Math.min(860, vp.width - GAP * 2);
  const h = Math.min(480, vp.height - GAP * 2);
  return { x: vp.width - w - GAP, y: vp.height - h - GAP, w, h };
}

/** Keep the panel fully on screen, shrinking it if the window got smaller. */
export function clampRect(r: Rect, vp: Viewport): Rect {
  const w = Math.min(Math.max(r.w, MIN_W), vp.width);
  const h = Math.min(Math.max(r.h, MIN_H), vp.height);
  return {
    w,
    h,
    x: Math.min(Math.max(r.x, 0), vp.width - w),
    y: Math.min(Math.max(r.y, 0), vp.height - h),
  };
}

/** The rect after dragging by (dx, dy) from `start`. The opposite edge stays put while resizing. */
export function applyGesture(start: Rect, gesture: Gesture, dx: number, dy: number, vp: Viewport): Rect {
  if (gesture === "move") return clampRect({ ...start, x: start.x + dx, y: start.y + dy }, vp);
  let { x, y, w, h } = start;
  const right = start.x + start.w;
  const bottom = start.y + start.h;
  if (gesture.includes("e")) w = Math.min(Math.max(start.w + dx, MIN_W), vp.width - start.x);
  if (gesture.includes("s")) h = Math.min(Math.max(start.h + dy, MIN_H), vp.height - start.y);
  if (gesture.includes("w")) { x = Math.max(0, Math.min(start.x + dx, right - MIN_W)); w = right - x; }
  if (gesture.includes("n")) { y = Math.max(0, Math.min(start.y + dy, bottom - MIN_H)); h = bottom - y; }
  return { x, y, w, h };
}

/** Read a saved rect, ignoring anything malformed. */
export function parseRect(raw: string | null): Rect | undefined {
  if (!raw) return undefined;
  try {
    const r = JSON.parse(raw);
    return [r?.x, r?.y, r?.w, r?.h].every((n) => typeof n === "number" && Number.isFinite(n)) ? r : undefined;
  } catch {
    return undefined;
  }
}

export interface Point { x: number; y: number }

/** Keep a box of `size` whose top-left is `p` fully on screen. */
export function clampPoint(p: Point, size: { w: number; h: number }, vp: Viewport): Point {
  return {
    x: Math.min(Math.max(p.x, 0), Math.max(0, vp.width - size.w)),
    y: Math.min(Math.max(p.y, 0), Math.max(0, vp.height - size.h)),
  };
}

/** Read a saved point, ignoring anything malformed. */
export function parsePoint(raw: string | null): Point | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw);
    return [p?.x, p?.y].every((n) => typeof n === "number" && Number.isFinite(n)) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** How far the pointer must travel before a press on the button counts as a drag, not a click. */
export const DRAG_THRESHOLD = 4;

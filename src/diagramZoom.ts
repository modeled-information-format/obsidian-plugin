// The arithmetic of the expanded diagram view: how a drawing of a natural
// size is scaled and placed in a stage. A view is a scale and the stage
// position of the drawing's top-left corner. No DOM and no Obsidian here.

export interface Size {
  w: number;
  h: number;
}
export interface View {
  k: number;
  x: number;
  y: number;
}

/** The smallest and largest scale. */
export const MIN_K = 0.1;
export const MAX_K = 8;
/** The factor one zoom step applies. */
export const STEP = 1.25;
/** The most a small drawing is enlarged to fit. */
export const FIT_MAX = 2;
/** The space kept clear around a fitted drawing, in stage pixels. */
export const PAD = 16;
/** How far an arrow key moves the drawing, in stage pixels. */
export const NUDGE = 60;

const clamp = (k: number): number => Math.min(MAX_K, Math.max(MIN_K, k));

/** The drawing at scale `k`, centred in the stage. */
export function centred(nat: Size, stage: Size, k: number): View {
  const s = clamp(k);
  return { k: s, x: (stage.w - nat.w * s) / 2, y: (stage.h - nat.h * s) / 2 };
}

/** The largest scale at which the whole drawing shows, centred. A small drawing is enlarged at most FIT_MAX times. */
export function fit(nat: Size, stage: Size): View {
  if (nat.w <= 0 || nat.h <= 0 || stage.w <= 0 || stage.h <= 0) return { k: 1, x: 0, y: 0 };
  const k = Math.min((stage.w - 2 * PAD) / nat.w, (stage.h - 2 * PAD) / nat.h, FIT_MAX);
  return centred(nat, stage, k);
}

/** Scale by `factor` while the drawing's point under the stage point (px, py) stays where it is. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const k = clamp(v.k * factor);
  const r = k / v.k;
  return { k, x: px - (px - v.x) * r, y: py - (py - v.y) * r };
}

export const pan = (v: View, dx: number, dy: number): View => ({ k: v.k, x: v.x + dx, y: v.y + dy });

/** The scale as the toolbar shows it. */
export const percent = (v: View): string => `${Math.round(v.k * 100)}%`;

/**
 * Where `position: fixed` coordinates actually resolve for an overlay.
 *
 * Browser-mode zoom (`applyZoomToDocument`) scales `#root` with a CSS transform. A transformed ancestor becomes the
 * containing block of every fixed descendant, so an overlay's `top`/`left` are `#root`-local CSS px that the transform
 * then multiplies by the zoom — not viewport px. An overlay placed from `getBoundingClientRect()` (viewport px) must
 * convert, or at 125% it lands 25% further out and can run under the window (measured 2026-11-04 at 390px: the hover
 * bubble grew the page for a moment and a click on 「← 목록」 landed on another element). The desktop app zooms its
 * native webview instead, so there the frame is the identity.
 *
 * Measured, not inferred: a hidden fixed probe at (0,0) beside the overlay — same parent, so the same containing
 * block — reports the frame's origin and scale, whatever creates the frame.
 */
export type FixedFrame = { readonly x: number; readonly y: number; readonly scale: number };
export type FrameRect = { top: number; left: number; width: number; height: number; right: number; bottom: number };
type Box = { top: number; left: number; width: number; height: number };

export const IDENTITY_FRAME: FixedFrame = { x: 0, y: 0, scale: 1 };
const PROBE_SIZE = 100;

/** Render one `<div aria-hidden style={FRAME_PROBE_STYLE}/>` next to the overlay and pass it to `measureFixedFrame`. */
export const FRAME_PROBE_STYLE = {
  position: 'fixed', top: 0, left: 0, width: PROBE_SIZE, height: PROBE_SIZE, visibility: 'hidden', pointerEvents: 'none',
} as const;

export function measureFixedFrame(probe: Element | null | undefined): FixedFrame {
  if (!probe) return IDENTITY_FRAME;
  const r = probe.getBoundingClientRect();
  const scale = r.width / PROBE_SIZE;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(r.left) || !Number.isFinite(r.top)) return IDENTITY_FRAME;
  return { x: r.left, y: r.top, scale };
}

export function sameFrame(a: FixedFrame, b: FixedFrame): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.scale - b.scale) < 0.0001;
}

/** A viewport rect (from `getBoundingClientRect`) in the frame's own CSS px. */
export function toFrameRect(r: Box, f: FixedFrame): FrameRect {
  const top = (r.top - f.y) / f.scale, left = (r.left - f.x) / f.scale, width = r.width / f.scale, height = r.height / f.scale;
  return { top, left, width, height, right: left + width, bottom: top + height };
}

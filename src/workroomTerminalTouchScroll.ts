import type {Terminal} from '@xterm/xterm';

type ScrollTerminal = Pick<Terminal, 'buffer' | 'modes' | 'scrollLines'>;

/** A finger travels this far before its drag is read as vertical or sideways: a tap stays a tap. */
export const WORKROOM_TOUCH_SCROLL_SLOP = 6;
const VELOCITY_WINDOW_MS = 100;
const FLING_MIN_SPEED = 0.3;   // CSS px per ms at release
const FLING_STOP_SPEED = 0.02;
const FLING_DECAY_PER_MS = 0.996;
const FLING_MAX_SPEED = 6;
const FRAME_LIMIT_MS = 64;

export type WorkroomTouchScrollOptions = {
  /**
   * The page has to move before the scrollback does: part of the terminal is scrolled out of sight on the side this drag
   * would bring into view (`fingerDown`: the finger moves down, towards earlier rows).
   */
  pageFirst?: (fingerDown: boolean) => boolean;
  now?: () => number;
  requestFrame?: (step: () => void) => number;
  cancelFrame?: (id: number) => void;
};

/**
 * Finger scrolling for the raw terminal on a touch screen. xterm 6.0.0 moves its scrollback on wheel events only (its
 * viewport registers no touch target), so a drag over the terminal did nothing on a phone: earlier output could not be read
 * there and 「최신 출력 ↓」 never appeared.
 *
 * One gesture is one decision, taken when the finger has moved past the slop:
 *  - sideways → the browser's own pan (the Mac-sized terminal pans sideways),
 *  - vertical with rows to show that way (normal buffer, no mouse reporting) → the scrollback, by whole rows,
 *  - otherwise (the newest row and a drag up, the first row and a drag down, a full-screen TUI, a second finger, the
 *    terminal partly scrolled out of the page) → the page, as before.
 * `move` answers whether this gesture owns the touch: the caller then prevents the browser's default for that event.
 */
export function createWorkroomTerminalTouchScroll(terminal: ScrollTerminal, lineHeight: () => number, options: WorkroomTouchScrollOptions = {}) {
  const now = options.now ?? (() => performance.now());
  const requestFrame = options.requestFrame ?? (step => requestAnimationFrame(step));
  const cancelFrame = options.cancelFrame ?? (id => cancelAnimationFrame(id));
  let state: 'idle' | 'pending' | 'scroll' | 'page' = 'idle';
  let originX = 0, originY = 0, lastY = 0, remaining = 0;
  let samples: {time: number; y: number}[] = [];
  let frame: number | undefined;

  const scrollable = () => terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none';
  /** Rows there are to show that way: a finger moving down shows earlier rows. */
  const available = (fingerDown: boolean) => {
    const buffer = terminal.buffer.active;
    return fingerDown ? buffer.viewportY : buffer.baseY - buffer.viewportY;
  };
  const stopFling = () => {
    if (frame !== undefined) cancelFrame(frame);
    frame = undefined;
  };
  /** Moves by whole rows and keeps the part of a row for the next move; false once there is nothing further that way. */
  const scrollBy = (pixels: number) => {
    const rowPixels = lineHeight();
    if (!Number.isFinite(pixels) || !Number.isFinite(rowPixels) || rowPixels <= 0 || !scrollable()) return false;
    // A change of direction starts from the row shown, never from the part of a row kept for the other way.
    remaining = pixels + (Math.sign(pixels) === Math.sign(remaining) ? remaining : 0);
    if (!remaining) return true;
    const fingerDown = remaining > 0, room = available(fingerDown);
    const rows = Math.min(room, Math.floor(Math.abs(remaining) / rowPixels));
    if (rows) {
      terminal.scrollLines(fingerDown ? -rows : rows);
      remaining -= Math.sign(remaining) * rows * rowPixels;
    }
    if (rows >= room) remaining = 0;
    return rows < room;
  };
  const fling = (speed: number) => {
    let velocity = Math.max(-FLING_MAX_SPEED, Math.min(FLING_MAX_SPEED, speed)), last = now();
    const step = () => {
      frame = undefined;
      const time = now(), elapsed = Math.max(0, Math.min(FRAME_LIMIT_MS, time - last));
      last = time;
      velocity *= FLING_DECAY_PER_MS ** elapsed;
      if (state !== 'idle' || Math.abs(velocity) < FLING_STOP_SPEED || !scrollBy(velocity * elapsed)) return;
      frame = requestFrame(step);
    };
    frame = requestFrame(step);
  };

  return {
    /** A finger came down: any glide stops where it is. */
    start(x: number, y: number, touches = 1) {
      stopFling();
      remaining = 0;
      samples = [];
      if (touches !== 1) { state = 'page'; return; }
      state = 'pending'; originX = x; originY = y; lastY = y;
    },
    /** True while this gesture scrolls the terminal: the caller prevents the browser's default for that event. */
    move(x: number, y: number, cancelable = true, touches = 1) {
      if (state === 'idle' || state === 'page') return false;
      // A second finger (pinch) or a move the browser already took: the rest of this gesture is the browser's.
      if (touches !== 1 || !cancelable) { state = 'page'; return false; }
      if (state === 'pending') {
        const dx = x - originX, dy = y - originY;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < WORKROOM_TOUCH_SCROLL_SLOP) return false;
        const fingerDown = dy > 0;
        if (Math.abs(dx) >= Math.abs(dy) || !scrollable() || available(fingerDown) < 1 || options.pageFirst?.(fingerDown)) {
          state = 'page';
          return false;
        }
        // The rows follow the finger from where the decision was taken: the slop is not replayed as a jump.
        state = 'scroll'; lastY = y; samples = [{time: now(), y}];
        return true;
      }
      const time = now();
      samples.push({time, y});
      while (samples.length > 2 && time - samples[0]!.time > VELOCITY_WINDOW_MS) samples.shift();
      scrollBy(y - lastY);
      lastY = y;
      return true;
    },
    /** The finger lifted: a quick drag glides on for a moment, a finger that rested leaves the rows where they are. */
    end() {
      const scrolled = state === 'scroll';
      state = 'idle';
      if (!scrolled || samples.length < 2) return;
      const first = samples[0]!, last = samples[samples.length - 1]!;
      const elapsed = last.time - first.time;
      if (elapsed <= 0 || now() - last.time > VELOCITY_WINDOW_MS) return;
      const speed = (last.y - first.y) / elapsed;
      if (Math.abs(speed) >= FLING_MIN_SPEED) fling(speed);
    },
    cancel() {
      state = 'idle';
      remaining = 0;
      stopFling();
    },
  };
}

/** Wires the gesture to the terminal's box (the phone's raw terminal). Viewing only: nothing is sent, the PTY keeps its size. */
export function attachWorkroomTerminalTouchScroll(terminal: Terminal, host: HTMLElement) {
  const rowPixels = () => {
    const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen');
    return screen && terminal.rows > 0 ? screen.getBoundingClientRect().height / terminal.rows : 0;
  };
  // Part of the terminal is scrolled out of its page on the side this drag would bring into view: the page moves first, so
  // a reader who went down to what follows the terminal is not held in the scrollback on the way back.
  const pageFirst = (fingerDown: boolean) => {
    const view = host.ownerDocument.defaultView;
    if (!view) return false;
    const box = host.getBoundingClientRect();
    if (fingerDown ? box.top < -1 && view.scrollY > 0 : box.bottom > view.innerHeight + 1) return true;
    for (let node = host.parentElement; node; node = node.parentElement) {
      if (!/auto|scroll/.test(view.getComputedStyle(node).overflowY)) continue;
      const clip = node.getBoundingClientRect();
      if (fingerDown ? node.scrollTop > 0 && box.top < clip.top - 1
        : node.scrollTop < node.scrollHeight - node.clientHeight - 1 && box.bottom > clip.bottom + 1) return true;
    }
    return false;
  };
  const gesture = createWorkroomTerminalTouchScroll(terminal, rowPixels, {pageFirst});
  const start = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (touch) gesture.start(touch.clientX, touch.clientY, event.touches.length);
  };
  const move = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    if (gesture.move(touch.clientX, touch.clientY, event.cancelable, event.touches.length)) event.preventDefault();
  };
  const end = () => gesture.end();
  const cancel = () => gesture.cancel();
  host.addEventListener('touchstart', start, {passive: true});
  // Not passive: the vertical drag is taken from the browser one event at a time, a sideways one is never touched.
  host.addEventListener('touchmove', move, {passive: false});
  host.addEventListener('touchend', end, {passive: true});
  host.addEventListener('touchcancel', cancel, {passive: true});
  return () => {
    gesture.cancel();
    host.removeEventListener('touchstart', start);
    host.removeEventListener('touchmove', move);
    host.removeEventListener('touchend', end);
    host.removeEventListener('touchcancel', cancel);
  };
}

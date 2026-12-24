import type {Terminal} from '@xterm/xterm';

type ScrollTerminal = Pick<Terminal, 'buffer' | 'modes' | 'rows' | 'scrollLines'>;

/** Scroll normal output by the same distance as other text panes, using the browser's standard wheel units. */
export function createWorkroomTerminalWheel(terminal: ScrollTerminal, lineHeight: () => number) {
  let remainingPixels = 0;
  return (event: WheelEvent) => {
    const {deltaMode, deltaX, deltaY} = event;
    const buffer = terminal.buffer.active;
    if (!event.cancelable || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || !Number.isFinite(deltaY) || !Number.isFinite(deltaX) || Math.abs(deltaY) <= Math.abs(deltaX)
      || buffer.type !== 'normal' || terminal.modes.mouseTrackingMode !== 'none') {
      remainingPixels = 0;
      return;
    }

    const available = deltaY < 0 ? buffer.viewportY : buffer.baseY - buffer.viewportY;
    if (available < 1) {
      remainingPixels = 0;
      return;
    }

    const rowPixels = lineHeight();
    if (!Number.isFinite(rowPixels) || rowPixels <= 0) return;
    let distance: number;
    switch (deltaMode) {
      case 0: distance = deltaY; break;
      case 1: distance = deltaY * rowPixels; break;
      case 2: distance = deltaY * rowPixels * Math.max(1, terminal.rows - 1); break;
      default: return;
    }
    if (!Number.isFinite(distance) || !distance) return;

    const combined = distance + (Math.sign(distance) === Math.sign(remainingPixels) ? remainingPixels : 0);
    const lines = Math.sign(distance) * Math.min(available, Math.floor(Math.abs(combined) / rowPixels));
    remainingPixels = Math.abs(lines) < available ? combined - lines * rowPixels : 0;

    event.preventDefault();
    event.stopPropagation();
    if (lines) terminal.scrollLines(lines);
  };
}

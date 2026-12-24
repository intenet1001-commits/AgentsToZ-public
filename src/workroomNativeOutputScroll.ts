import type {Terminal} from '@xterm/xterm';
import {createWorkroomTerminalWheel} from './workroomTerminalWheel';

/** Use the browser's native pixel scroll distance while xterm renders the visible rows. */
export function attachWorkroomNativeOutputScroll(terminal: Terminal, host: HTMLElement, screen: Element) {
  const spacer = host.ownerDocument.createElement('div');
  spacer.setAttribute('aria-hidden', 'true');
  host.appendChild(spacer);

  const normalOutput = () => terminal.buffer.active.type === 'normal' && terminal.modes.mouseTrackingMode === 'none';
  let rowPixels = 0;
  let knownRow: number | undefined;
  let extent = -1;
  let enabled = false;
  let applyingNativePosition = false;
  const preciseWheel = createWorkroomTerminalWheel(terminal, () => rowPixels);

  const syncHost = () => {
    if (applyingNativePosition) return;
    const buffer = terminal.buffer.active;
    const nextEnabled = rowPixels > 0 && normalOutput();
    const changed = enabled !== nextEnabled;
    if (changed) {
      enabled = nextEnabled;
      host.classList.toggle('ai-terminal-screen--native-scroll', enabled);
    }
    const nextExtent = enabled ? buffer.baseY * rowPixels : 0;
    if (extent !== nextExtent) {
      extent = nextExtent;
      spacer.style.height = `${extent}px`;
    }
    if (changed || buffer.viewportY !== knownRow) {
      host.scrollTop = enabled ? buffer.viewportY * rowPixels : 0;
      knownRow = buffer.viewportY;
    }
  };
  const measureRows = () => {
    const measured = screen.getBoundingClientRect().height / terminal.rows;
    const nextRowPixels = Number.isFinite(measured) && measured > 0 ? measured : 0;
    if (rowPixels !== nextRowPixels) {
      rowPixels = nextRowPixels;
      knownRow = undefined;
    }
    syncHost();
  };
  const scroll = () => {
    if (!enabled || !normalOutput()) return;
    const buffer = terminal.buffer.active;
    const offset = host.scrollTop;
    const maxOffset = host.scrollHeight - host.clientHeight;
    // Fractional row heights can leave the native endpoint half a CSS pixel from the exact last row.
    const atStart = offset <= 0;
    const atEnd = maxOffset > 0 && maxOffset - offset <= 0.5;
    // Truncating the signed difference keeps fractional motion in either direction until a complete row.
    const step = Math.trunc((offset - buffer.viewportY * rowPixels) / rowPixels);
    const row = atStart ? 0 : atEnd ? buffer.baseY : Math.max(0, Math.min(buffer.baseY, buffer.viewportY + step));
    if (row === buffer.viewportY) return;
    applyingNativePosition = true;
    try {
      terminal.scrollToLine(row);
    } finally {
      knownRow = terminal.buffer.active.viewportY;
      applyingNativePosition = false;
    }
  };
  const wheel = (event: WheelEvent) => {
    // Preserve the terminal's explicit row/page units and scripted wheel handling.
    if (!event.isTrusted || event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
      preciseWheel(event);
      return;
    }
    if (!enabled || !normalOutput() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || !Number.isFinite(event.deltaY) || !Number.isFinite(event.deltaX) || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    // Suppress xterm's competing wheel listener. Preserve browser scrolling, momentum and boundary chaining.
    event.stopPropagation();
  };

  const subscriptions = [terminal.onScroll(syncHost), terminal.onWriteParsed(syncHost), terminal.onResize(syncHost), terminal.buffer.onBufferChange(syncHost)];
  const resize = new ResizeObserver(measureRows);
  resize.observe(screen);
  host.addEventListener('scroll', scroll, {passive:true});
  host.addEventListener('wheel', wheel, {capture:true,passive:false});
  measureRows();
  return () => {
    host.removeEventListener('wheel', wheel, true);
    host.removeEventListener('scroll', scroll);
    resize.disconnect();
    subscriptions.forEach(subscription => subscription.dispose());
    host.classList.remove('ai-terminal-screen--native-scroll');
    spacer.remove();
    host.scrollTop = 0;
  };
}

export interface PortLogRead {
  exists: boolean;
  content: string;
  size: number;
}

export interface PortLogSnapshot {
  lines: string[];
  state: 'missing' | 'empty' | 'ready' | 'unavailable';
}

export const PORT_LOG_LINE_LIMIT = 500;
export const PORT_LOG_RETAINED_BYTES = 512 * 1024;

/** UTF-16 text plus a small per-line allowance; the original log is untouched. */
export function retainPortLogLines(input: readonly string[]): string[] {
  const lines: string[] = [];
  let remaining = PORT_LOG_RETAINED_BYTES;
  for (let i = input.length - 1; i >= 0 && lines.length < PORT_LOG_LINE_LIMIT && remaining > 32; i--) {
    const line = input[i]!;
    const maxChars = Math.floor((remaining - 32) / 2);
    if (!maxChars) break;
    let retained = line.slice(-maxChars);
    // Do not start a truncated line in the middle of a Unicode surrogate pair.
    if (retained.length < line.length && /^[\uDC00-\uDFFF]/.test(retained)) retained = retained.slice(1);
    lines.push(retained);
    remaining -= retained.length * 2 + 32;
    if (retained.length < line.length) break;
  }
  return lines.reverse();
}

/** One viewer lifetime owns its timer, cursor and retained lines. */
export function startPortLogPolling(options: {
  portId: string;
  read: (portId: string, offset: number, signal: AbortSignal) => Promise<PortLogRead>;
  onSnapshot: (snapshot: PortLogSnapshot) => void;
  onLoading: (loading: boolean) => void;
  schedule?: (callback: () => void) => () => void;
}): () => void {
  let stopped = false;
  let offset = 0;
  let snapshot: PortLogSnapshot = { lines: [], state: 'empty' };
  let cancelTimer: (() => void) | undefined;
  const controller = new AbortController();
  const schedule = options.schedule ?? (callback => {
    const timer = setTimeout(callback, 1000);
    return () => clearTimeout(timer);
  });
  const parse = (text: string) => retainPortLogLines(text.split('\n').filter(Boolean));
  const publish = (lines: string[], state: PortLogSnapshot['state']) => {
    if (lines === snapshot.lines && state === snapshot.state) return;
    snapshot = { lines, state };
    options.onSnapshot(snapshot);
  };
  const poll = async (initial: boolean) => {
    try {
      let data = await options.read(options.portId, initial ? 0 : offset, controller.signal);
      if (stopped) return;
      const rotated = !initial && data.exists && data.size < offset;
      if (rotated) {
        data = await options.read(options.portId, 0, controller.signal);
        if (stopped) return;
      }
      if (!data.exists) {
        offset = 0;
        publish(snapshot.lines.length ? [] : snapshot.lines, 'missing');
      } else {
        const replace = initial || rotated;
        let lines = replace ? [] : snapshot.lines;
        if (replace || data.size > offset) {
          const added = parse(data.content);
          if (added.length) lines = lines.length ? retainPortLogLines([...lines, ...added]) : added;
        }
        offset = data.size;
        publish(lines, lines.length ? 'ready' : 'empty');
      }
    } catch {
      if (stopped) return;
      if (initial) publish(snapshot.lines, 'unavailable');
      // A transient read failure keeps the last rendered window and cursor.
    } finally {
      if (initial && !stopped) options.onLoading(false);
    }
    if (!stopped) cancelTimer = schedule(() => void poll(false));
  };
  options.onLoading(true);
  void poll(true);
  return () => {
    stopped = true;
    controller.abort();
    cancelTimer?.();
    cancelTimer = undefined;
  };
}

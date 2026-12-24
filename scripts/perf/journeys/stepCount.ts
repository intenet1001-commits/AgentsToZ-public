/**
 * Journey scoring (M6) — recorded input events → step count, by the BASELINE.md counting rules. Pure.
 *
 * Rules (BASELINE.md 「조작 수 세는 규칙」, M6-DESIGN §1.3):
 * - A tap or click is 1: a trusted `pointerdown`/`touchstart` starts it. The `pointerup`/`touchend`/`click` of the same
 *   gesture id (within 800 ms) belong to it, even when the target was re-rendered in between.
 * - A shortcut is 1: a key with Meta/Ctrl/Alt, or any key outside a text field (Enter, Escape, Tab, arrows, Space, …).
 *   Key repeats do not count. A modifier key alone does not count. Shift alone is not a shortcut: inside a field it is typing.
 * - Typing into a visible field is 「focus + input」 = 1: consecutive input in one field with no other step in between is
 *   one step, and the tap on that field just before it joins that step. Enter inside a field is typing when it inserted a
 *   line, otherwise it is one step (a send). Escape and Tab inside a field are one step each.
 * - Opening a collapsed composer is a tap on another target, so it is 1 on its own.
 * - A scroll needed to reach a control is 1: wheel events less than 400 ms apart are one burst.
 * - A page dialog accepted by the actor is 1; starting the app and a notification tap are 1 (harness marks).
 * - Waiting is 0. Anything recorded before setup was done is dropped; steps after the end condition are not counted.
 * - Untrusted events (synthetic clicks made by the app) are never counted, only tallied.
 */
import type {ActorLogEntry, HarnessMark, RecordedEvent, StepDetail} from './schema';

export const GESTURE_GROUP_MS = 800;
export const WHEEL_BURST_MS = 400;

const MODIFIER_KEYS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS']);
const LINE_INPUT_TYPES = new Set(['insertLineBreak', 'insertParagraph']);

export type StepKind = 'launch' | 'notification-tap' | 'dialog' | 'tap' | 'type' | 'key' | 'shortcut' | 'scroll';
export interface StepOp { kind: StepKind; t: number; target: string | null; field?: string | null }

export interface StepCount {
  /** Steps up to and including the end condition. Null only when there is no end time and `requireEnd` is set. */
  steps: number;
  /** Every step, before and after the end condition. */
  ops: StepOp[];
  /** Steps after the end condition (recorded as `afterEnd`, never counted). */
  afterEnd: number;
  untrusted: number;
  /** Follow-up events (pointerup/touchend/click) with no gesture start the recorder saw. */
  orphans: number;
  droppedBeforeSetup: number;
}

type Item = { t: number; order: number } & ({ source: 'event'; event: RecordedEvent } | { source: 'mark'; mark: HarnessMark });

const targetName = (event: RecordedEvent): string | null => event.target.testId ?? event.target.ariaLabel ?? null;

export function countSteps(events: readonly RecordedEvent[], marks: readonly HarnessMark[], options: { setupDoneAt: number; tEnd: number | null }): StepCount {
  let droppedBeforeSetup = 0;
  const items: Item[] = [];
  let order = 0;
  for (const event of events) {
    if (event.t < options.setupDoneAt) { droppedBeforeSetup += 1; continue; }
    items.push({source: 'event', event, t: event.t, order: order++});
  }
  for (const mark of marks) {
    if (mark.t < options.setupDoneAt) { droppedBeforeSetup += 1; continue; }
    items.push({source: 'mark', mark, t: mark.t, order: order++});
  }
  // Stable by time; at the same instant a harness mark comes first (the launch precedes what the new page records).
  items.sort((a, b) => a.t - b.t || (a.source === b.source ? a.order - b.order : a.source === 'mark' ? -1 : 1));

  const ops: StepOp[] = [];
  const gestures = new Map<string, number>();
  let typingField: string | null = null;
  let wheelOpen = false;
  let lastWheelT = -Infinity;
  let untrusted = 0;
  let orphans = 0;

  const push = (op: StepOp) => {
    ops.push(op);
    typingField = null;
    wheelOpen = false;
  };
  const typing = (field: string, t: number, target: string | null) => {
    if (typingField === field) return;
    const last = ops[ops.length - 1];
    // The tap that focused this field joins the typing step («focus + input» = 1).
    if (last && last.kind === 'tap' && last.field === field) {
      last.kind = 'type';
    } else {
      ops.push({kind: 'type', t, target, field});
    }
    typingField = field;
    wheelOpen = false;
  };
  /** Did this Enter insert a line into the field (typing), rather than act (a send)? */
  const enterInsertedLine = (index: number, field: string | null): boolean => {
    for (let i = index + 1; i < items.length; i += 1) {
      const next = items[i]!;
      if (next.source !== 'event' || !next.event.trusted) continue;
      const e = next.event;
      if (e.kind === 'keydown' || e.kind === 'pointerdown' || e.kind === 'touchstart' || e.kind === 'wheel') return false;
      if ((e.kind === 'beforeinput' || e.kind === 'input') && e.target.field === field) return LINE_INPUT_TYPES.has(e.inputType ?? '');
    }
    return false;
  };

  items.forEach((item, index) => {
    if (item.source === 'mark') {
      const kind: StepKind = item.mark.kind === 'dialog-accept' ? 'dialog' : item.mark.kind;
      push({kind, t: item.t, target: item.mark.target ?? null});
      return;
    }
    const e = item.event;
    if (!e.trusted) { untrusted += 1; return; }
    switch (e.kind) {
      case 'pointerdown':
      case 'touchstart': {
        const id = e.gesture ?? `${e.kind}@${e.t}`;
        if (gestures.has(id)) return; // touchstart + pointerdown of one touch
        gestures.set(id, e.t);
        push({kind: 'tap', t: e.t, target: targetName(e), field: e.target.editable ? e.target.field : null});
        return;
      }
      case 'pointerup':
      case 'touchend':
      case 'click': {
        if (e.gesture === 'key') return; // a click the keyboard made: its keydown already counted
        const start = e.gesture ? gestures.get(e.gesture) : undefined;
        if (start === undefined) { orphans += 1; return; }
        // Within the gesture window the follow-up belongs to its tap; later (a long press) it still is not a new step.
        if (e.t - start <= GESTURE_GROUP_MS) return;
        return;
      }
      case 'wheel': {
        if (wheelOpen && e.t - lastWheelT <= WHEEL_BURST_MS) { lastWheelT = e.t; return; }
        push({kind: 'scroll', t: e.t, target: targetName(e)});
        wheelOpen = true;
        lastWheelT = e.t;
        return;
      }
      case 'keydown': {
        if (e.repeat) return;
        const key = e.key ?? '';
        if (MODIFIER_KEYS.has(key)) return;
        const mods = e.mods ?? {meta: false, ctrl: false, alt: false, shift: false};
        if (mods.meta || mods.ctrl || mods.alt) { push({kind: 'shortcut', t: e.t, target: targetName(e)}); return; }
        const field = e.target.editable ? e.target.field : null;
        if (field === null) { push({kind: 'key', t: e.t, target: targetName(e)}); return; }
        if (key === 'Escape' || key === 'Tab') { push({kind: 'key', t: e.t, target: targetName(e)}); return; }
        if (key === 'Enter' && !enterInsertedLine(index, field)) { push({kind: 'key', t: e.t, target: targetName(e)}); return; }
        typing(field, e.t, targetName(e));
        return;
      }
      case 'beforeinput':
      case 'input': {
        if (e.target.editable && e.target.field !== null) typing(e.target.field, e.t, targetName(e));
        return;
      }
    }
  });

  const counted = options.tEnd === null ? ops : ops.filter(op => op.t <= options.tEnd!);
  return {steps: counted.length, ops, afterEnd: ops.length - counted.length, untrusted, orphans, droppedBeforeSetup};
}

/** `steps_detail` for runs.jsonl: kind, test id and time relative to T0. */
export function stepsDetail(count: StepCount, t0: number, tEnd: number | null): StepDetail[] {
  return count.ops.filter(op => tEnd === null || op.t <= tEnd).map(op => ({kind: op.kind, target: op.target, t: Math.round(op.t - t0)}));
}

export interface CrossCheck { ok: boolean; recorder: number; actor: number; recorderKinds: Record<string, number>; actorKinds: Record<string, number> }

const tally = (kinds: readonly string[]) => kinds.reduce<Record<string, number>>((acc, kind) => ({...acc, [kind]: (acc[kind] ?? 0) + 1}), {});
/** Recorder and actor must agree on the number of steps. A difference means the app swallowed an event or the harness made a hidden one. */
export function crossCheck(count: StepCount, actorLog: readonly ActorLogEntry[]): CrossCheck {
  // The actor logs `launch` as the same step the recorder sees as a mark; both sides use the same kind names.
  const recorderKinds = tally(count.ops.map(op => op.kind));
  const actorKinds = tally(actorLog.map(entry => entry.kind === 'notification-tap' ? 'notification-tap' : entry.kind));
  return {ok: count.ops.length === actorLog.length, recorder: count.ops.length, actor: actorLog.length, recorderKinds, actorKinds};
}

/** The first moment the end condition held at or after `from`, given its recorded edges (false→true / true→false). */
export function firstTrueAt(edges: readonly { t: number; value: boolean }[], from: number): { at: number | null; trueAtStart: boolean } {
  const sorted = [...edges].sort((a, b) => a.t - b.t);
  let state = false;
  for (const edge of sorted) {
    if (edge.t > from) break;
    state = edge.value;
  }
  if (state) return {at: null, trueAtStart: true};
  const next = sorted.find(edge => edge.t > from && edge.value);
  return {at: next ? next.t : null, trueAtStart: false};
}

import {useEffect, useState} from 'react';
import {launchChoiceTarget} from './hermesVariants';

/**
 * 「워크룸 새 세션 AI」 (2026-11-08, the person's request): which AI a new Workroom session starts with on this Mac. It is
 * listed first and chosen when a Workroom opens; a pick in the Workroom itself still applies to that Workroom until the
 * app is restarted. Without a setting nothing changes: Codex first, as before.
 *
 * Kept in this Mac app's localStorage, so the main window and every Workroom pop-out share it (a `storage` event
 * reaches the other windows; the same window hears `WORKROOM_DEFAULT_AGENT_EVENT`). The phone keeps its own choice.
 */
export const WORKROOM_DEFAULT_AGENT_KEY = 'agentstoz-workroom-default-agent';
export const WORKROOM_DEFAULT_AGENT_EVENT = 'agentstoz-workroom-default-agent';

/** A stored launch choice (`codex`, `claude`, `hermes`, `hermes:claude`, `agy`…), or null when unset or unreadable. */
export function parseWorkroomDefaultChoice(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 40) return null;
  try { launchChoiceTarget(value); return value; } catch { return null; }
}

export function readWorkroomDefaultChoice(storage: Pick<Storage, 'getItem'> | null | undefined = globalThis.localStorage): string | null {
  try { return parseWorkroomDefaultChoice(storage?.getItem(WORKROOM_DEFAULT_AGENT_KEY)); } catch { return null; }
}

/** Saves (or with null clears) the setting and tells this window's Workrooms. Throws when it could not be saved. */
export function writeWorkroomDefaultChoice(choice: string | null, storage: Pick<Storage, 'setItem' | 'removeItem'> = globalThis.localStorage): void {
  const value = choice === null ? null : parseWorkroomDefaultChoice(choice);
  if (choice !== null && !value) throw new Error('워크룸에서 열 AI를 다시 고르세요.');
  if (value) storage.setItem(WORKROOM_DEFAULT_AGENT_KEY, value); else storage.removeItem(WORKROOM_DEFAULT_AGENT_KEY);
  try { window.dispatchEvent(new CustomEvent(WORKROOM_DEFAULT_AGENT_EVENT, {detail: value})); } catch { /* no window (tests): nothing to tell */ }
}

/** The choices with the default first; the rest keep their order. An unknown default changes nothing. */
export function orderWorkroomLaunchChoices<T extends string>(choices: readonly T[], preferred: string | null): T[] {
  const first = choices.find(choice => choice === preferred);
  return first === undefined ? [...choices] : [first, ...choices.filter(choice => choice !== first)];
}

/**
 * One-click AI buttons (M4 ⑤, 2026-12-05): the default first, then the others in order, the first `visible` as buttons and
 * the rest behind 「⋯」. `shown` drops the AIs the person hid (src/launchAgentVisibility.ts) — a hidden default is not forced back.
 * When every AI is hidden, the default (or the first, Codex) stays as the one button and `allHidden` says so, so a worktree
 * never loses its only way into the Workroom; the caller shows one line about it.
 */
export function splitWorkroomLaunchChoices<T extends string>(choices: readonly T[], preferred: string | null, shown: (choice: T) => boolean = () => true,
  visible = 3): {front: T[]; rest: T[]; allHidden: boolean} {
  const all = orderWorkroomLaunchChoices(choices, preferred);
  const ordered = all.filter(shown);
  if (!ordered.length) return {front: all.slice(0, 1), rest: [], allHidden: all.length > 0};
  return {front: ordered.slice(0, Math.max(1, visible)), rest: ordered.slice(Math.max(1, visible)), allHidden: false};
}

/** The line shown when `allHidden`: where to turn the AIs back on. */
export const WORKROOM_LAUNCH_ALL_HIDDEN_TEXT = '표시할 AI를 모두 숨겨 기본 AI만 보입니다 — 「표시할 AI 고르기」에서 다시 켤 수 있습니다.';

/** The current setting, updated live from this window and from the others. `enabled=false` (the phone) reads nothing. */
export function useWorkroomDefaultChoice(enabled = true): string | null {
  const [choice, setChoice] = useState<string | null>(() => enabled ? readWorkroomDefaultChoice() : null);
  useEffect(() => {
    if (!enabled) { setChoice(null); return; }
    const read = () => setChoice(readWorkroomDefaultChoice());
    const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === WORKROOM_DEFAULT_AGENT_KEY) read(); };
    read();
    window.addEventListener(WORKROOM_DEFAULT_AGENT_EVENT, read);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(WORKROOM_DEFAULT_AGENT_EVENT, read); window.removeEventListener('storage', onStorage); };
  }, [enabled]);
  return choice;
}

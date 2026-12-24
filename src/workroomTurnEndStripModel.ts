/**
 * 「이번 턴 변경」 (M4 ⑥, 2026-12-05): what the strip under a desktop Workroom's terminal shows when the latest turn ended —
 * the files the host counted for that turn, open without a click, so one click on a file reaches its diff. Pure.
 *
 * Inputs are the turn timeline (src/workroomTurnModel.ts, this Mac's record + live activity) and the host's last answer
 * kept in this window (src/workroomTurnChangesClient.ts). Nothing is guessed:
 *  - only the latest turn, and only once it ended — a running turn or one waiting for an answer has no strip;
 *  - only an answer taken at or after that end (an earlier count of a reopened turn is not this end's);
 *  - a turn that changed no file, or a folder that is not a git working tree, shows nothing;
 *  - a turn the host could not count shows the host's own reason (WORKROOM_TURN_CHANGE_SKIP_TEXT) on one line.
 * The same input shape (WorkroomTurnChangeSummary) is all a later store would have to return for the strip to draw again.
 */
import type {WorkroomTurn} from './workroomTurnModel';
import {WORKROOM_TURN_CHANGE_SKIP_TEXT, workroomTurnChangeLabel, type WorkroomTurnChangeSummary, type WorkroomTurnChangedFile} from './workroomTurnChangesProtocol';

/** At most this many files are listed in the strip; the rest are 「외 N개」 (the turn timeline lists them all). */
export const WORKROOM_TURN_END_STRIP_FILES = 6;

export type WorkroomTurnEndStripView =
  | {kind: 'files'; key: string; turnIndex: number; startedAt: number; label: string; files: WorkroomTurnChangedFile[]; shown: WorkroomTurnChangedFile[]; more: number;
    exactLines: boolean; committed: boolean}
  | {kind: 'skipped'; key: string; turnIndex: number; startedAt: number; text: string};

/** The strip for `sessionId`'s latest ended turn, or null when there is nothing true to show. */
export function workroomTurnEndStrip(sessionId: string, turns: readonly WorkroomTurn[], answers: readonly WorkroomTurnChangeSummary[] | null,
  limit = WORKROOM_TURN_END_STRIP_FILES): WorkroomTurnEndStripView | null {
  const last = turns[turns.length - 1];
  if (!last || last.endedAt === null || last.outcome === null || last.outcome === 'running' || last.outcome === 'needs-answer') return null;
  const endedAt = last.endedAt;
  const summary = answers?.find(item => item.startedAt === last.startedAt && item.at >= endedAt);
  if (!summary) return null;
  const key = `${sessionId}:${last.startedAt}:${endedAt}`;
  if (summary.skipped) return summary.skipped === 'not-git' ? null
    : {kind: 'skipped', key, turnIndex: last.index, startedAt: last.startedAt, text: WORKROOM_TURN_CHANGE_SKIP_TEXT[summary.skipped]};
  // Files git ignores (a hook's cache) are not this turn's changes to review: the turn timeline keeps them, folded.
  const files = (summary.list ?? []).filter(item => !item.ignored);
  const total = summary.files ?? files.length;
  if (!total || !files.length) return null;
  const shown = files.slice(0, Math.max(1, limit));
  return {kind: 'files', key, turnIndex: last.index, startedAt: last.startedAt,
    label: workroomTurnChangeLabel({files: total, added: summary.added ?? 0, deleted: summary.deleted ?? 0, exactLines: summary.exactLines ?? true, committed: summary.committed ?? false}),
    files, shown, more: Math.max(0, total - shown.length), exactLines: summary.exactLines ?? true, committed: summary.committed ?? false};
}

import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortBoost, WorkroomEffortBoostLevel, WorkroomEffortHighReason, WorkroomEffortLevel} from './workroomEffortPolicy';

/**
 * 「어려운 작업은 '높음'보다 더 올리기」 (owner decision 2026-12-12): how a boost (`workroomEffortBoost`,
 * src/workroomEffortPolicy.ts) becomes a level. Browser-safe and pure — no node imports, no model call.
 *
 * **The ladder never passes a level the session's model is not proven to offer**: max, else xhigh, else high.
 * - Codex: the levels its read-only config proof names for the very model (src/codexEffortModel.ts) — never `ultra`.
 * - Hermes: the levels its provider adapter carries for a model and provider this app chose (src/teamEffortCatalog.ts);
 *   Hermes's own configured model is unknown here and stays at high.
 * - Claude: only with proof that thinking is on (below).
 * - Antigravity: stays at high in this change. Its `/effort` pick also saves the person's default model, and the guard
 *   that puts it back (src/agyEffortSettings.ts) recognises only a label it can predict; the label agy writes for a
 *   level above high was never measured, so a mismatch would leave the person's default changed.
 *
 * **Claude needs proof that thinking is on.** Claude Code 2.1.346, measured 2026-12-12 in an isolated tmux server:
 * the start banner and the status line never say whether thinking is on, and the only per-session reader is Alt+T,
 * which opens a dialog whose Enter changes the session — nothing types that. What the CLI does state is per model:
 * for Opus 5.5 and Sonnet 5.5 Alt+T answers 「Thinking can't be turned off for <model>」, and an `xhigh` turn completed
 * on both (at launch with `--effort xhigh`, and through `/effort` → `s`), also with `CLAUDE_CODE_DISABLE_THINKING=1`
 * and `alwaysThinkingEnabled:false`. So the proof is the model the CLI itself names on its screen, or the model this
 * launch chose. 「Names on its screen」 is narrow (review 2026-12-12, `claudeRaiseProofFromScreen`): the start banner at
 * the left edge, or the receipt under the person's own 「❯ /model」 — never a row of the conversation that reads like one,
 * and a row that disputes the proof ends it until the CLI's receipt names a model again. Any other or unidentified model — the person's own default at a launch, Haiku 5.5 and Fable 5.2 (no
 * effort on their banner, no xhigh turn measured), an older model whose thinking can be switched off — stays at high.
 * So does a session whose environment disables thinking, as a person's pin already refuses there.
 */

/** Why a boost did not become a level above high. */
export const WORKROOM_EFFORT_RAISE_HELD = ['thinking-unknown', 'model-unknown', 'model-change', 'cli-refused'] as const;
/**
 * - `thinking-unknown`: Claude — the model is not one whose thinking cannot be turned off, or the environment disables it.
 * - `model-unknown`: the model is not proven to offer a level above high (Codex unproven, Hermes's own model, agy).
 * - `model-change`: 「모델 자동」 changed the model for this request; that pick keeps its own low/medium/high level.
 * - `cli-refused`: the running CLI did not take the level in this session on this model — its picker did not list it, it
 *   cancelled or declined the change, or the change could not be confirmed. Nothing above high (or above the level it
 *   did take) is typed again until the model changes (review 2026-12-12).
 */
export type WorkroomEffortRaiseHeld = typeof WORKROOM_EFFORT_RAISE_HELD[number];

/** The boost of the latest classified request while the option is on. */
export interface WorkroomEffortRaiseState {
  /** What the request asked for. */
  want: WorkroomEffortBoostLevel;
  reasons: WorkroomEffortHighReason[];
  /** What the ladder resolved for this session: `high` ⇔ `held`. Whether the CLI runs at it is the session's `level`. */
  level: WorkroomEffortLevel;
  held?: WorkroomEffortRaiseHeld;
}

/**
 * Claude models whose thinking the CLI will not turn off (measured, see above). A launch choice is an id
 * (`claude-opus-5-5`), a screen names 「Opus 5.5」. An alias (`opus`) is not proof: it moves with releases.
 */
export function claudeThinkingAlwaysOn(model: string | undefined | null): boolean {
  return !!model && /^(?:claude-(?:opus|sonnet)-5-5|(?:opus|sonnet)\s+5\.5)(?![\w.])/i.test(model.trim());
}

/**
 * One comparable name for a Claude model, as an id (`claude-opus-5-5[1m]`, `claude-opus-5-5-20261101`) or as the CLI
 * prints it (「Opus 5.5 (1M context)」): 「opus 5.5」. Null for anything else (an alias, another provider's model).
 */
export function claudeModelKey(model: string | undefined | null): string | null {
  const m = /^(?:claude[- ])?(opus|sonnet|haiku|fable)[- ](\d+)(?:[-.](\d{1,2}))?(?![\w.])/i.exec((model ?? '').trim());
  return m ? `${m[1]!.toLowerCase()} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : null;
}
/** Two names of one Claude model. Names this cannot read are the same only when they are the same text. */
export function sameClaudeModelName(a: string | undefined | null, b: string | undefined | null): boolean {
  const left = claudeModelKey(a), right = claudeModelKey(b);
  return left !== null || right !== null ? left === right : (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/** max, else xhigh, else high — and a request for xhigh never becomes max. */
export function workroomEffortRaisedLevel(want: WorkroomEffortBoostLevel, offered: readonly string[] | null | undefined): WorkroomEffortLevel {
  const has = (level: string) => !!offered?.includes(level);
  if (want === 'max' && has('max')) return 'max';
  return has('xhigh') ? 'xhigh' : 'high';
}

export interface WorkroomEffortRaiseSource {
  agent: AiTerminalAgent;
  /**
   * The levels the model is proven to offer. Codex and Hermes: null or undefined when unproven. Claude: an optional
   * narrower list; without one a proven model offers xhigh and max.
   */
  offered?: readonly string[] | null;
  /** Claude only: the model the CLI names (or this launch chose) and whether the environment disables thinking. */
  claude?: {model?: string | null; thinkingOff: boolean};
  /**
   * The lowest level this running CLI refused on this model in this session. It and everything above it is not asked
   * again: `max` leaves xhigh, `xhigh` leaves nothing above high.
   */
  refused?: WorkroomEffortBoostLevel;
}

/** What a boosted request gets in one session. Its `level` is always `high` or above. */
export function resolveWorkroomEffortRaise(boost: Pick<WorkroomEffortBoost, 'level' | 'reasons'>, source: WorkroomEffortRaiseSource): WorkroomEffortRaiseState {
  const wanted = {want: boost.level, reasons: [...boost.reasons]};
  const held = (why: WorkroomEffortRaiseHeld): WorkroomEffortRaiseState => ({...wanted, level: 'high', held: why});
  const ladder = (offered: readonly string[] | null | undefined): WorkroomEffortRaiseState => {
    const level = workroomEffortRaisedLevel(boost.level, offered);
    if (level === 'high') return held('model-unknown');
    if (!source.refused) return {...wanted, level};
    // What the model offers minus what this CLI already refused here.
    const left = workroomEffortRaisedLevel(boost.level, offered!.filter(next => source.refused === 'max' && next !== 'max'));
    return left === 'high' ? held('cli-refused') : {...wanted, level: left};
  };
  if (source.agent === 'claude') {
    if (!source.claude || source.claude.thinkingOff || !claudeThinkingAlwaysOn(source.claude.model)) return held('thinking-unknown');
    return ladder(source.offered ?? ['xhigh', 'max']);
  }
  // Codex and Hermes from their catalogs; agy from its own headless /effort list (real run F6, 2026-12-13). Without a list: high.
  if (source.agent !== 'codex' && source.agent !== 'hermes' && source.agent !== 'agy') return held('model-unknown');
  return ladder(source.offered);
}

/** Claude: the environment disables thinking (the same two variables a person's pin already refuses on). */
export function claudeThinkingDisabledByEnv(env: Record<string, string | undefined>): boolean {
  return env.CLAUDE_CODE_DISABLE_THINKING === '1' || env.MAX_THINKING_TOKENS === '0';
}

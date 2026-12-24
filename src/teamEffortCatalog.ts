import type {AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortLevel} from './workroomEffortPolicy';

const LMH: readonly WorkroomEffortLevel[] = ['low', 'medium', 'high'];
const ALL: readonly WorkroomEffortLevel[] = [...LMH, 'xhigh', 'max'];
/**
 * Codex models and the reasoning levels Codex's own model metadata lists for each (`~/.codex/models_cache.json`, written
 * by codex-cli 0.163.0, re-read 2026-10-28: every listed model offers low…max, the `ultra` set below also ultra). The hidden
 * `gpt-reserve` and `codex-auto-review` are included because a config file can still name them. Nothing here is inferred:
 * a model this metadata does not list is not a catalog model.
 */
export const TEAM_CODEX_EXTRA_EFFORT_MODELS = new Set(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-reserve', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'codex-auto-review']);
export const TEAM_CODEX_ULTRA_MODELS = new Set(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra']);
/** Older bundled catalog entries the current metadata no longer lists: only their independently established low/medium/high. */
export const TEAM_CODEX_LMH_MODELS = new Set(['gpt-daybreak-blue-latest', 'gpt-daybreak-red-latest', 'gpt-5.5']);
/** The levels a Codex catalog model offers, or null for a model the catalog does not know (Codex rejects an unsupported level). */
export function teamCodexEffortLevels(model: string): readonly WorkroomEffortLevel[] | null {
  if (TEAM_CODEX_EXTRA_EFFORT_MODELS.has(model)) return TEAM_CODEX_ULTRA_MODELS.has(model) ? [...ALL, 'ultra'] : ALL;
  return TEAM_CODEX_LMH_MODELS.has(model) ? LMH : null;
}
// agy exposes distinct model slugs per effort. These are the known variants in its
// existing model picker; never infer levels for a custom/default model.
const AGY_VARIANTS: Readonly<Record<string, readonly WorkroomEffortLevel[]>> = {
  'gemini-4-argon': LMH, 'gemini-3.8-flash': LMH, 'claude-opus-5-5': LMH,
  'claude-sonnet-5-5': LMH, 'gpt-oss-120b': ['medium'],
};
const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1', 'claude-haiku-5-5'];
/**
 * Hermes (v0.20.5) passes `--reasoning` through its provider adapter, which silently moves a level the provider lacks:
 * - `anthropic`: agent/anthropic_adapter.py sends no reasoning at all for a model containing «haiku», so no pin is offered
 *   for Haiku; Opus/Sonnet/Fable 5.x get low…max verbatim (ADAPTIVE_EFFORT_MAP maps ultra to max, so ultra is not offered).
 * - `openai-codex`: agent/reasoning_effort.py codex_supported_efforts clamps to none…max for «gpt-5.6» models and to
 *   none…xhigh for every other model — intersected with the Codex catalog, so an uncatalogued model keeps low/medium/high.
 * Any other provider or no provider keeps low/medium/high, the levels Hermes always accepted here.
 * The Workroom start uses the same list for a Hermes launch whose model and provider it chose (src/workroomEffortSession.ts).
 */
export function teamHermesEffortLevels(model?: string, provider?: string): readonly WorkroomEffortLevel[] {
  if (!model) return LMH;
  if (provider === 'anthropic') {
    if (model.toLowerCase().includes('haiku')) return [];
    return CLAUDE_MODELS.includes(model) ? ALL : LMH;
  }
  if (provider === 'openai-codex') {
    const catalog = teamCodexEffortLevels(model);
    if (!catalog) return LMH;
    const hermes: readonly WorkroomEffortLevel[] = model.toLowerCase().includes('gpt-5.6') ? ALL : [...LMH, 'xhigh'];
    return hermes.filter(level => catalog.includes(level));
  }
  return LMH;
}
/**
 * The levels the team builder and create_team let a person pin for one member. Every list is a level its launch can carry:
 * a Codex model the catalog does not know offers none (the Workroom start would refuse the pin — src/aiTerminalService.ts),
 * and Codex's CLI default keeps low/medium/high, which every catalog model offers (the start still proves this Mac's
 * configured model and refuses an unknown one — src/codexEffortModel.ts).
 *
 * Claude's CLI default differs by surface on purpose (2026-10-28 decision): in the Workroom a pin is enforced — the start is
 * refused when CLAUDE_CODE_EFFORT_LEVEL overrides it — and xhigh ends a turn with thinking off, so an unnamed model keeps
 * low/medium/high. On Orca the same `--effort` is only a request: Orca's shell environment cannot be observed, the member
 * shows 「요청됨 · 실제 적용 확인 필요」, and the CLI accepts low…max for every current Claude model.
 */
export function teamEffortLevels(agent: AiTerminalAgent, model?: string, surface?: string, provider?: string): readonly WorkroomEffortLevel[] {
  if (agent === 'agy') {
    if (!model) return [];
    const match = /^(.*)-(low|medium|high|xhigh|max)$/.exec(model);
    const levels = match && AGY_VARIANTS[match[1]!];
    return levels && levels.includes(match![2] as WorkroomEffortLevel) ? levels : [];
  }
  if (agent === 'hermes') return teamHermesEffortLevels(model, provider);
  // Orca's default Claude model cannot be identified before launch. The CLI accepts
  // these arguments, but the selection is expressly a request, not a capability claim.
  if (agent === 'claude' && !model && (surface === 'orca-worktree' || surface === 'orca-floating')) return ALL;
  if (agent === 'claude' && model && CLAUDE_MODELS.includes(model)) return ALL;
  if (agent === 'codex' && model) return teamCodexEffortLevels(model) ?? [];
  return LMH;
}
/**
 * Whether a pinned level is only a request that the start cannot hold: outside the Workroom (Orca's shell environment is not
 * observed), and Hermes on every surface — it hands `--reasoning` to its provider adapter, which moves or drops a level
 * silently, and the Workroom start cannot see the model Hermes's own config chooses. A Workroom pin for Claude or Codex is
 * refused at start when it cannot be applied (src/aiTerminalService.ts) and agy's pin is the model variant it starts, so those
 * show as fixed. An absent surface is the Workroom (records from before surfaces existed).
 */
export function teamEffortIsRequest(agent: AiTerminalAgent, surface?: string): boolean {
  return agent === 'hermes' || (!!surface && surface !== 'internal');
}
/**
 * Whether 「에포트 자동」 reaches a member that runs outside the Workroom (2026-11-14). Only its start can carry a level: the
 * window runs the CLI directly, so no wrapper sees the leader's later instructions. Claude takes `--effort` on every surface
 * (CLAUDE_CODE_EFFORT_LEVEL in that window's shell still wins, so it reads as a request — teamEffortIsRequest); Codex only
 * with an explicit catalog model, since that shell's own config may otherwise choose a model without the level. Hermes, agy
 * and the desktop app get nothing. Only a local team gets here: a remote Teams start is always a Workroom
 * (src/remoteTeamHost.ts), where the Control-admitted policy decides instead.
 */
export function teamExternalAutoEffortApplies(agent: AiTerminalAgent, surface: string, model?: string,
  /**
   * Codex without a chosen model (2026-12-01): the levels this Mac's Codex config is proven to offer for the member's folder
   * (codexEffortModel — config files, profile, provider, base URL and the model's catalog levels), or null when unproven.
   * cmux, iTerm, Terminal, PowerShell and WSL take no model choice, so before this a Codex member there never got a level.
   * `-c model_reasoning_effort=<level>` is a per-run override (`codex --help`, codex-cli 0.170.0: «Override a configuration
   * value that would otherwise be loaded from ~/.codex/config.toml») — nothing is written to config.toml.
   */
  codexConfigured?: readonly WorkroomEffortLevel[] | null): boolean {
  if (!teamExternalSurfaceTakesLevel(surface)) return false;
  if (agent === 'claude') return true;
  if (agent !== 'codex') return false;
  return model ? !!teamCodexEffortLevels(model) : !!codexConfigured;
}
/** Herdr (TUI and app) start the bare CLI with only its bypass flag, and Paseo picks its own agent: no level rides them. */
export function teamExternalSurfaceTakesLevel(surface: string): boolean {
  return !(surface === 'internal' || surface === 'app' || surface === 'herdr' || surface === 'herdr-app' || surface === 'paseo-app');
}
/**
 * What the team builder's effort cell says when no level is pinned (2026-12-01 audit). `pinnable` is the surface's
 * teamLaunchSupport().effort. Before this, a surface that takes no pin (cmux, iTerm, Terminal, PowerShell, WSL) always read
 * 「워크룸에서만 · 그 터미널의 설정을 그대로 씀」, although a Claude member there does start with 「에포트 자동」's level as
 * `--effort` (teamExternalAutoEffort, src/teamRuntimeBridge.ts). Only the start carries it, so it reads 「첫 요청만」.
 */
export type TeamEffortDefaultLabel = 'effortInModel' | 'effortAuto' | 'effortAutoFirst' | 'effortAutoFirstCodex' | 'effortDefault' | 'workroomOnly';
export function teamEffortDefaultLabel(agent: AiTerminalAgent, surface: string, model: string | undefined, pinnable: boolean): TeamEffortDefaultLabel {
  if (agent === 'agy' && pinnable) return 'effortInModel';
  if (surface === 'internal') return pinnable ? 'effortAuto' : 'workroomOnly';
  if (teamExternalAutoEffortApplies(agent, surface, model || undefined)) return 'effortAutoFirst';
  // Codex with no chosen model: the start carries the level only when the host proves this Mac's configured model at launch
  // (teamExternalAutoEffort's codexConfigured), which the builder cannot see — so it says 「모델 확인 시」, not a promise.
  if (agent === 'codex' && !model && teamExternalSurfaceTakesLevel(surface)) return 'effortAutoFirstCodex';
  return pinnable ? 'effortDefault' : 'workroomOnly';
}
/** The start's level for such a member: the level this Mac's mode planned from the member's task, when it applies. */
export function teamExternalAutoEffort(input: {agent: AiTerminalAgent; surface: string; model?: string; level: WorkroomEffortLevel | null;
  /** See teamExternalAutoEffortApplies: Codex without a model, the levels this Mac's config is proven to offer. */
  codexConfigured?: readonly WorkroomEffortLevel[] | null}): WorkroomEffortLevel | null {
  if (!input.level || !LMH.includes(input.level) || !teamExternalAutoEffortApplies(input.agent, input.surface, input.model, input.codexConfigured)) return null;
  if (input.agent !== 'codex') return input.level;
  const offered = input.model ? teamCodexEffortLevels(input.model) : input.codexConfigured;
  return offered?.includes(input.level) ? input.level : null;
}

import {homedir} from 'node:os';
import {join} from 'node:path';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {codexEffortModel as readCodexEffortModel, codexModelPair, readCodexModelsCache, type CodexEffortModel} from './codexEffortModel';
import {automaticHermesWorkroomModel} from './hermesEffortModel';
import {hermesConfiguredModel} from './workroomEffortTurnEnd';
import {automaticClaudeModelPair} from './workroomModelSelection';
import {TEAM_MODEL_CHOICES} from './workroomTeamInstruction';
import type {TeamAutoModelChoice, TeamAutoModelRequest} from './teamMemberEffort';

/**
 * 「모델 자동」 for one 팀 작전 member (server-only): the model its task tier asks for, from what this Mac has installed —
 * the same pairs the Workroom's own 모델 자동 moves between, never a new policy and never another provider or account.
 *
 * - Codex: this Mac's configured model for the member's folder (codexEffortModel, requireSingleModel) and its same-generation
 *   Sol/Astra pair in Codex's own `models_cache.json` (codexModelPair); the pick is proven again with the launch proof a
 *   Workroom start uses. A registered account other than the host default keeps its CLI default: its own CODEX_HOME is not
 *   read here.
 * - Claude: the Sonnet/Opus pair of the newest generation the team's installed-CLI list names (TEAM_MODEL_CHOICES,
 *   automaticClaudeModelPair): high → Opus, otherwise Sonnet.
 * - Hermes: the provider stays the asked one (a Claude/Codex variant) or Hermes' configured one; the sibling comes from
 *   automaticHermesWorkroomModel, which needs Hermes' own fresh provider catalog. An asked provider without a provable
 *   sibling takes that variant's preset model (as hermesVariant does); no provider keeps Hermes' configured model.
 * - Antigravity and generic CLIs keep their own model (agy's effort rides `--effort`; no account catalog is read here).
 */
export interface TeamAutoModelDeps {
  env: Record<string, string | undefined>;
  codexProof?: (input: Parameters<typeof readCodexEffortModel>[0]) => CodexEffortModel;
  codexCatalog?: (codexHome: string) => string | null;
  hermesConfigured?: (env: Record<string, string | undefined>) => {model: string; provider: string} | null;
  now?: () => number;
}

const choiceIn = (agent: AiTerminalAgent, model: string, provider?: string) =>
  (TEAM_MODEL_CHOICES[agent] ?? []).some(choice => choice.model === model && (provider === undefined || choice.provider === provider));

export function teamAutoModel(input: TeamAutoModelRequest, deps: TeamAutoModelDeps): TeamAutoModelChoice {
  const {agent, tier} = input;
  if (agent === 'claude') {
    const base = TEAM_MODEL_CHOICES.claude.find(choice => /^claude-sonnet-\d+-\d+$/.test(choice.model));
    if (!base) return {why: 'claude-catalog-empty'};
    const pair = automaticClaudeModelPair(base.label, tier);
    const model = pair && choiceIn('claude', pair.selected.modelId) ? pair.selected.modelId : base.model;
    return {model, why: `claude-family-${tier}`};
  }
  if (agent === 'codex') {
    if (input.accountId && input.accountId !== 'host-default') return {why: 'account-catalog-unread'};
    const proof = deps.codexProof ?? readCodexEffortModel;
    let base: CodexEffortModel;
    try { base = proof({env: deps.env, cwd: input.cwd, requireSingleModel: true}); } catch { return {why: 'configured-model-unproven'}; }
    if (!base.ok || !base.model) return {why: 'configured-model-unproven'};
    let catalog: string | null;
    try { catalog = (deps.codexCatalog ?? readCodexModelsCache)(deps.env.CODEX_HOME || join(deps.env.HOME || homedir(), '.codex')); } catch { catalog = null; }
    const pair = codexModelPair(catalog, base.model, tier);
    if (!pair) return {why: 'codex-catalog-no-entry'};
    if (pair.selected.modelId === base.model) return {why: 'configured-model-fits'};
    let selected: CodexEffortModel;
    try { selected = proof({env: deps.env, cwd: input.cwd, launchModel: pair.selected.modelId}); } catch { return {why: 'pair-unproven'}; }
    return selected.ok && selected.model === pair.selected.modelId && selected.allowed.includes(tier)
      ? {model: pair.selected.modelId, why: 'codex-catalog-pair'} : {why: 'pair-unproven'};
  }
  if (agent === 'hermes') {
    let configured: {model: string; provider: string} | null;
    try { configured = (deps.hermesConfigured ?? hermesConfiguredModel)(deps.env); } catch { configured = null; }
    const provider = input.provider ?? configured?.provider;
    if (!provider) return {why: 'hermes-config-unread'};
    const preset = TEAM_MODEL_CHOICES.hermes.find(choice => choice.provider === provider)?.model;
    const base = configured && configured.provider === provider ? configured.model : preset;
    if (!base) return input.provider ? {why: 'hermes-provider-unknown'} : {why: 'hermes-config-unread'};
    let sibling: ReturnType<typeof automaticHermesWorkroomModel> = null;
    try { sibling = automaticHermesWorkroomModel(base, tier, deps.env, deps.now?.() ?? Date.now()); } catch { sibling = null; }
    if (sibling && sibling.provider === provider) return {model: sibling.modelId, provider, why: 'hermes-catalog-sibling'};
    // An asked provider is carried explicitly, so the launch cannot fall back to a configured model of another provider.
    if (input.provider) return {model: base, provider, why: base === configured?.model ? 'hermes-configured-fits' : 'hermes-variant-preset'};
    return {why: 'hermes-configured-fits'};
  }
  return {why: agent === 'agy' ? 'agy-keeps-own-model' : 'agent-keeps-own-model'};
}

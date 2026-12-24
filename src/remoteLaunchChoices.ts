import {AI_TERMINAL_AGENTS, aiTerminalSnapshotUnsupported, type AiTerminalAgent, type AiTerminalLaunchChoices} from './aiTerminalProtocol';
import {HERMES_VARIANT_NAME, launchChoiceLabel, workroomLaunchChoices, type HermesVariant, type WorkroomLaunchChoice} from './hermesVariants';
import {workroomScopeViaCommunity} from './workroomTabActivity';

/**
 * 휴대폰 「새 작업」의 시작 선택지 (wr-start-choice, 2026-12-01). The phone offers exactly what its Mac's own launch path
 * honours at launch time: project, AI, account (CliAccountPicker), the permission bypass, and — new here — 「Hermes ·
 * Claude」/「Hermes · Codex」 once the Mac answered `launch-choices`. Nothing changes a running session: no model or
 * effort switch, no `/effort` typed into a running CLI. A per-start model/effort pick does not exist on the Mac's single
 * Workroom launch either (only a team member pins one), so the phone does not invent it.
 *
 * Browser-safe and pure: the panel holds the state, this module decides what is shown and sent.
 */

/** Only the person's own Mac (relay·LAN) is asked; a community device's Workroom keeps the four AIs. */
export function remoteLaunchChoicesAllowed(remote: boolean, sessionScope: string): boolean {
  return remote && !workroomScopeViaCommunity(sessionScope);
}

export interface RemoteLaunchChoiceItem {value: WorkroomLaunchChoice; label: string; disabled: boolean}

/**
 * The AI list of the phone's 「새 작업」. Without an answer (older Mac, community, not asked yet) it is the four AIs, the
 * same list as before. With one, the variants the Mac named sit right after Hermes, as on the Mac; one the Mac's Hermes
 * is known to lack a provider for is shown but cannot be picked (the Mac's own list does the same).
 */
export function remoteLaunchChoiceItems(choices: AiTerminalLaunchChoices | null): RemoteLaunchChoiceItem[] {
  const offered = new Map<WorkroomLaunchChoice, boolean>((choices?.hermes ?? []).map(item => [`hermes:${item.variant}`, item.available]));
  return workroomLaunchChoices(AI_TERMINAL_AGENTS)
    .filter(value => !value.includes(':') || offered.has(value))
    .map(value => ({value, label: launchChoiceLabel(value), disabled: offered.get(value) === false}));
}

/** The variant a remote start sends: only for Hermes, and only one the Mac offered as available. Otherwise plain Hermes. */
export function remoteLaunchVariant(agent: AiTerminalAgent, variant: HermesVariant | null, choices: AiTerminalLaunchChoices | null): HermesVariant | null {
  if (agent !== 'hermes' || !variant) return null;
  return choices?.hermes.some(item => item.variant === variant && item.available) ? variant : null;
}

/**
 * True when the Mac (or a forwarder on the way) does not know `launch-choices`: the sheet stops asking for this panel
 * and keeps the four AIs. Any other failure (offline, busy relay) is asked again the next time the sheet opens.
 */
export function remoteLaunchChoicesUnsupported(error: unknown): boolean {
  return aiTerminalSnapshotUnsupported(error);
}

/** One line under the AI field while a variant is chosen: what the Mac starts, and that it applies to this launch only. */
export function remoteLaunchVariantHint(variant: HermesVariant): string {
  return `Mac의 Hermes를 ${HERMES_VARIANT_NAME[variant]} 모델로 새로 시작합니다. 이미 실행 중인 세션의 모델·에포트는 바꾸지 않습니다.`;
}

import {isWorkroomEffortMode,isWorkroomEffortRaiseMode,type WorkroomEffortMode,type WorkroomEffortRaiseMode} from './workroomEffortMode';
import {WORKROOM_EFFORT_RAISE_HELD,type WorkroomEffortRaiseHeld,type WorkroomEffortRaiseState} from './workroomEffortRaise';
import {GENERIC_AGENT_CLI_EFFORT_LABEL, isGenericAgentCliId} from './genericAgentCli';
import {AI_TERMINAL_AGENTS, aiTerminalLocalAgent, AI_TERMINAL_REQUEST_INVALID_CODE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, type AiTerminalAgent} from './aiTerminalProtocol';
import type {WorkroomEffortBoostLevel, WorkroomEffortHighReason, WorkroomEffortLevel, WorkroomEffortReason, WorkroomEffortTier} from './workroomEffortPolicy';
import type {WorkroomEffortRecord, WorkroomEffortSkip} from './workroomEffortSession';

/**
 * 「에포트 자동」 on screen (w16 Build B). One view of the Mac setting and one session's record, the same on every Workroom
 * screen: this Mac's main window and pop-outs, a phone (the 「새 작업」 sheet and the full-screen session view) and another
 * community Mac. It rides only the `workroom.effort` workspace action (src/mobileWorkspaceProtocol.ts) — never
 * `AiTerminalSummary`, whose phone normalizer rejects unknown keys. Browser-safe: no node imports.
 */
export interface WorkroomEffortSessionView {
  agent: AiTerminalAgent;
  mode?: WorkroomEffortMode;
  tier?: WorkroomEffortTier;
  reason?: WorkroomEffortReason;
  level?: WorkroomEffortLevel;
  origin?: 'launch' | 'restart' | 'runtime';
  skipped?: WorkroomEffortSkip;
  seen?: string;
  manual: boolean;
  runtimeStatus?: 'applied' | 'deferred' | 'unsupported' | 'unconfirmed';
  advice?: {tier: WorkroomEffortTier; reason: WorkroomEffortReason};
  /** Only in an answer to `effortRaise:true`: what the latest request wanted beyond high (see WorkroomEffortSessionRaise). */
  raise?: WorkroomEffortSessionRaise;
  transition?: WorkroomSelectionEvidence;
}
/**
 * 「어려운 작업은 '높음'보다 더 올리기」 on the wire (owner decision 2026-12-12). Both parts ride only an answer to a request
 * that carried `effortRaise:true` — the same opt-in as `effortModes`/`effortExtended`: without the flag no new key or
 * value is sent, so an older phone's strict reader and an older Mac keep working and no protocol version moves. With the
 * option off (or unreadable) such an answer is byte for byte what it was. With it on, a reader that did not ask still
 * sees the session it is looking at: a level Auto raised is shown to a narrow reader as the tier (높음) beside `seen`, and
 * advice that exists only because of the raise is left out (`workroomEffortView`).
 */
export interface WorkroomEffortRaiseView {
  mode: WorkroomEffortRaiseMode;
  /** The Mac's file is there but could not be read: it runs as off, and the screen says so instead of showing a guess. */
  unreadable?: true;
}
/**
 * The latest classified request of one session, while the option is on: the level the ladder resolved above high
 * (`level`), or why it stayed at high (`held`) — never both. `applied`: the CLI was started at, or changed to, that level
 * (it is carried here because a reader that did not ask for `effortExtended` gets no `level` above high).
 */
export interface WorkroomEffortSessionRaise {
  reasons: WorkroomEffortHighReason[];
  level?: WorkroomEffortBoostLevel;
  applied?: true;
  held?: WorkroomEffortRaiseHeld;
}
export interface WorkroomEffortView {auto: boolean; mode?: WorkroomEffortMode; raise?: WorkroomEffortRaiseView; session?: WorkroomEffortSessionView}

export interface WorkroomSelectionEvidence {
  model: string;
  previousModel?: string;
  effort: WorkroomEffortLevel;
  previousEffort?: string;
  appliesFrom: 'next-request';
  verification: 'cli-screen';
  nextRequestWritten?: true;
}

const TIERS: readonly WorkroomEffortTier[] = ['low', 'medium', 'high'];
/**
 * The reasons on the wire — what every reader, old and new, accepts. `ultrathink` (owner decision 2026-12-13) is not one: a
 * phone, pop-out or community Mac built before it rejects the whole answer on an unknown reason. Until a reader negotiates
 * it, the session's reason is left out and advice carries `standard` (`wireReason`): the tier, 높음, is what it reads.
 */
const REASONS: readonly WorkroomEffortReason[] = ['concurrency', 'security', 'migration', 'unclear-failure', 'design-review', 'typo', 'wording', 'rename', 'translate', 'format', 'standard'];
const wireReason = (reason: WorkroomEffortReason): WorkroomEffortReason | undefined => (REASONS as readonly string[]).includes(reason) ? reason : undefined;
const SKIPS: readonly WorkroomEffortSkip[] = ['recommend', 'off', 'no-request', 'unclassified', 'unsupported', 'restricted', 'history-resume', 'env-override', 'model-unknown', 'manual'];
/** An effort word a CLI printed (`cliInfoFromScreen`): short, lowercase. Anything else is not vouched for and is dropped. */
const SEEN = /^[a-z][a-z0-9-]{0,15}$/;

/** What a community Mac is told when it tries to change another Mac's setting (src/agentDialogueControl.ts). */
export const WORKROOM_EFFORT_COMMUNITY_REFUSAL = '다른 기기의 에포트 자동 설정은 그 기기 화면에서만 바꿀 수 있습니다.';
/** Shown in place of the mode selector on a panel driving another community Mac. */
export const WORKROOM_EFFORT_ELSEWHERE = '다른 Mac의 설정입니다 — 그 Mac 화면에서 바꿉니다. 여기서 여는 작업도 그 Mac의 설정을 따릅니다.';

export const WORKROOM_EFFORT_TIER_LABELS: Readonly<Record<WorkroomEffortTier, string>> = {low: '낮음', medium: '보통', high: '높음'};
export const WORKROOM_EFFORT_REASON_LABELS: Readonly<Record<Exclude<WorkroomEffortReason, 'standard'>, string>> = {
  concurrency: '동시성', security: '보안·권한', migration: '데이터 마이그레이션', 'unclear-failure': '원인 불명 실패', 'design-review': '설계·리뷰',
  typo: '오타', wording: '문구', rename: '이름 바꾸기', translate: '번역', format: '서식', ultrathink: 'ultrathink 요청',
};
const SKIP_TEXT: Readonly<Record<Exclude<WorkroomEffortSkip, 'manual'>, string>> = {
  recommend: '에포트 추천제공',
  off: '에포트 미선택 · CLI 기본값',
  'no-request': '에포트 자동 · 첫 요청이 없어 CLI 기본값',
  unclassified: '에포트 자동 · 명령으로 시작해 CLI 기본값',
  unsupported: '에포트 자동 · Antigravity는 지원 안 함',
  restricted: '에포트 자동 · 대직 세션은 적용 안 함',
  'history-resume': '에포트 자동 · 기록에서 이어 열어 CLI 기본값',
  'env-override': '에포트 자동 · CLAUDE_CODE_EFFORT_LEVEL 설정이 우선',
  'model-unknown': '에포트 자동 · 모델을 확인하지 못해 CLI 기본값',
};
const MANUAL_TEXT = '에포트 직접 설정 · 다음 요청에서 자동 판단';
/** How each CLI changes effort itself while it runs — the advice says it; nothing is typed for the person. */
const CHANGE_HINT: Readonly<Partial<Record<AiTerminalAgent, string>>> = {
  claude: '바꾸려면 「에포트 변경」', codex: '바꾸려면 「모델·에포트 변경」', hermes: '바꾸려면 터미널에서 /reasoning',
};

const HIGH_REASONS: readonly WorkroomEffortHighReason[] = ['concurrency', 'security', 'migration', 'unclear-failure', 'design-review'];
const BOOST_LEVELS: readonly WorkroomEffortBoostLevel[] = ['xhigh', 'max'];
/** Why a request that wanted more stayed at high — said in the receipt's tooltip. */
export const WORKROOM_EFFORT_RAISE_HELD_TEXT: Readonly<Record<WorkroomEffortRaiseHeld, string>> = {
  'thinking-unknown': "이 Claude 모델에서는 '높음'보다 올려도 되는지 확인하지 못해 '높음'까지만 적용했습니다.",
  'model-unknown': "이 모델이 '높음'보다 높은 강도를 지원하는지 확인하지 못해 '높음'까지만 적용했습니다.",
  'model-change': "이번 요청은 모델을 함께 바꿔 '높음'까지만 적용했습니다.",
  'cli-refused': "이 세션의 CLI가 '높음'보다 높은 강도를 받지 않아 이번 요청은 '높음'까지만 적용했습니다.",
};
const reasonSuffix = (reason: WorkroomEffortReason | undefined) => reason && reason !== 'standard' ? ` (${WORKROOM_EFFORT_REASON_LABELS[reason]})` : '';
/** The reasons of a raised level, all of them: 「 (보안·권한+설계·리뷰)」. */
const raiseSuffix = (raise: WorkroomEffortSessionRaise) => raise.reasons.length ? ` (${raise.reasons.map(reason => WORKROOM_EFFORT_REASON_LABELS[reason]).join('+')})` : '';
/** The level Auto raised this session to, when the answer says it was applied. */
const raisedLevel = (session: WorkroomEffortSessionView) => session.raise?.applied && session.raise.level ? session.raise.level : undefined;
const levelWord = (level: string) => (TIERS as readonly string[]).includes(level) ? WORKROOM_EFFORT_TIER_LABELS[level as WorkroomEffortTier] : level;

export function workroomSelectionEvidenceText(evidence:WorkroomSelectionEvidence):string {
  const before = `${evidence.previousModel ?? '모델 미확인'} · ${evidence.previousEffort ? levelWord(evidence.previousEffort) : '에포트 미확인'}`;
  const timing = evidence.nextRequestWritten ? '다음 요청 Mac에 전달됨' : '다음 요청부터';
  return `${before} → ${evidence.model} · ${levelWord(evidence.effort)} · ${timing} · CLI 화면 확인`;
}

/** The receipt next to the model/effort the CLI shows; null when the session has no decision to report. */
export function workroomEffortBadgeText(session: WorkroomEffortSessionView | undefined): string | null {
  if (!session) return null;
  // A generic agent CLI (src/genericAgentCli.ts) never gets an effort from the host: say so, whatever the Mac's mode.
  if (isGenericAgentCliId(session.agent)) return GENERIC_AGENT_CLI_EFFORT_LABEL;
  // A level without a tier is one the person pinned at launch (a 팀 작전 member) or chose for this session
  // (agentstoz_use_set_workroom_effort): the Mac's mode does not apply to it.
  if (session.level && !session.tier) {
    if (session.manual) return '에포트 직접 설정';
    const requested = `에포트 요청 · ${levelWord(session.level)}`;
    return session.seen ? `${requested} · CLI 표시 ${levelWord(session.seen)}` : `${requested} · 적용 확인 전`;
  }
  if (session.mode === 'off') return '에포트 미선택 · CLI 설정 사용';
  if (session.mode === 'recommend') return '에포트 추천제공';
  if (session.manual || session.skipped === 'manual') return MANUAL_TEXT;
  if (session.runtimeStatus === 'unconfirmed') return '에포트 자동 변경 · 확인 필요';
  if (session.runtimeStatus === 'deferred') return '에포트 자동 변경 · 입력 대기';
  // Auto ON and the last request left the CLI at its current effort (neither pending nor unconfirmed): say the change was
  // not made, never the earlier level as if Auto had just set it (2026-10-30). An override that forbids it keeps its reason.
  if (notAdjusted(session) && session.skipped !== 'env-override') return '에포트 자동 · 이번 요청은 변경 안 함';
  // A level raised above high (「더 올리기」) names every reason: 「에포트 자동 · xhigh (보안·권한+설계·리뷰)」. It is read from
  // `raise`, so a reader without `effortExtended` (no `level` above high) shows it too.
  const raised = raisedLevel(session), level = raised ?? session.level;
  if (level) {
    const seen = session.seen && session.seen !== level ? ` · CLI 표시 ${session.seen}` : '';
    return `에포트 자동${session.origin === 'runtime' ? ' 변경' : ''} · ${levelWord(level)}${raised ? raiseSuffix(session.raise!) : reasonSuffix(session.reason)}${seen}`;
  }
  return session.skipped ? SKIP_TEXT[session.skipped] : null;
}

/** Why the latest request, which wanted more than high, stayed at high; null when it did not or was raised. */
export function workroomEffortRaiseHeldText(session: WorkroomEffortSessionView | undefined): string | null {
  return session?.raise?.held ? WORKROOM_EFFORT_RAISE_HELD_TEXT[session.raise.held] : null;
}

/** Auto ON and advice left by the last request that is neither pending nor unconfirmed: Auto did not change the level. */
const notAdjusted = (session: WorkroomEffortSessionView) => session.mode === 'auto' && !!session.advice && session.runtimeStatus !== 'deferred' && session.runtimeStatus !== 'unconfirmed';

/** A later whole request seemed to need another level. Advice only: the CLI is never switched for the person. */
export function workroomEffortAdviceText(session: WorkroomEffortSessionView | undefined): string | null {
  if (!session?.advice || session.manual || session.mode === 'off' || session.level && !session.tier) return null;
  const hint = CHANGE_HINT[session.agent];
  if (!hint) return null;
  const current = session.seen ?? raisedLevel(session) ?? session.level;
  // 「더 올리기」: a high request that the ladder resolved above high is advised at that level, with all its reasons.
  const boosted = session.advice.tier === 'high' && session.raise?.level ? session.raise : undefined;
  const wanted = boosted ? boosted.level! : WORKROOM_EFFORT_TIER_LABELS[session.advice.tier];
  const why = boosted ? raiseSuffix(boosted) : reasonSuffix(session.advice.reason);
  // Under Auto this states the effort only — whether the request itself was typed is its submission receipt's to say.
  if (notAdjusted(session)) return `에포트는 지금${current ? ` ${levelWord(current)}` : ''} 그대로입니다 · 이번 요청의 권장 ${wanted}${why}${boosted ? '로' : '으로'} 바꾸지 않았습니다 · ${hint}`;
  return `이번 요청은 ${wanted}${boosted ? '가' : '이'} 맞아 보입니다${why}${current ? ` · 지금 ${levelWord(current)}` : ''} · ${hint}`;
}

/** Appended to the launch-options button once the Mac has answered (`supported` true). */
export function workroomEffortOptionsSuffix(supported: boolean | null, auto: boolean | null): string {
  return supported === true && auto !== null ? (auto ? ' · 에포트 자동' : ' · 에포트 자동 꺼짐') : '';
}

/** The host side: the record without what stays on the Mac (session id, advice time, the change-line baseline). */
export function workroomEffortView(auto: boolean, record?: WorkroomEffortRecord, mode?: WorkroomEffortMode, extended = false,
  transition?:WorkroomSelectionEvidence,
  /**
   * `setting`: only for a request that carried `effortRaise:true` — the Mac's option; the session's host-only raise state
   * then rides the answer. Without `setting` the reader did not ask (an older phone, an older build): no new key is sent,
   * and `session` is used only so that what it does read stays true (below). No `session` (option off, or the latest
   * request wanted nothing more): every byte is what it was before the option existed.
   */
  raise?: {setting?: WorkroomEffortRaiseView; session?: WorkroomEffortRaiseState}): WorkroomEffortView {
  const asked = raise?.setting;
  const setting = asked ? {raise: {mode: asked.mode, ...(asked.unreadable ? {unreadable: true as const} : {})}} : {};
  // The session's latest request was boosted and this reader knows nothing of it (review 2026-12-12).
  const unasked = asked ? undefined : raise?.session;
  if (!record) return {auto, ...(mode ? {mode} : {}), ...setting};
  const session: WorkroomEffortSessionView = {agent: record.agent, manual: !!record.manual, ...(mode ? {mode} : {})};
  if (record.tier) session.tier = record.tier;
  const reason = record.reason && wireReason(record.reason);
  if (reason) session.reason = reason;
  // Both legacy and v2 peers have strict low/medium/high readers. Until a newer protocol
  // capability is negotiated, preserve their schema; the team status carries the exact pin.
  if (record.level && (extended || (TIERS as readonly string[]).includes(record.level))) session.level = record.level;
  // A reader with the narrow enum on a session Auto raised: before, its level vanished and with it the receipt. It is told
  // the tier Auto decided (높음), which is true, and `seen` beside it still says what the CLI shows.
  else if (unasked && !unasked.held && record.tier && record.level === unasked.level) session.level = record.tier;
  // An older phone has a strict reader: only the explicitly negotiated v2 response may carry new fields/enums.
  if (record.origin && (mode || record.origin !== 'runtime')) session.origin = record.origin;
  if (mode && record.runtimeStatus) session.runtimeStatus = record.runtimeStatus;
  if (record.skipped && (mode || record.skipped !== 'recommend')) session.skipped = record.skipped;
  if (typeof record.seen === 'string' && SEEN.test(record.seen)) session.seen = record.seen;
  // Advice that is there only because of the raise (the CLI is already at the tier; the request wanted more) would read
  // 「지금 높음 … 권장 높음」 to a reader that cannot see the raise: it is not sent to it.
  if (record.advice && !(unasked && record.advice.tier === (record.seen ?? record.level))) session.advice = {tier: record.advice.tier, reason: wireReason(record.advice.reason) ?? 'standard'};
  // Key order fixed so the same record always serializes the same way.
  const ordered = {agent: session.agent, ...(mode ? {mode} : {}), ...(session.tier ? {tier: session.tier} : {}), ...(session.reason ? {reason: session.reason} : {}),
    ...(session.level ? {level: session.level} : {}), ...(session.origin ? {origin: session.origin} : {}), ...(session.skipped ? {skipped: session.skipped} : {}),
    ...(session.runtimeStatus ? {runtimeStatus: session.runtimeStatus} : {}), ...(session.seen ? {seen: session.seen} : {}), manual: session.manual, ...(session.advice ? {advice: session.advice} : {})} as WorkroomEffortSessionView;
  // The raise of the latest request: `applied` only while the session's level is the very level the ladder resolved for it.
  const wanted = asked ? raise?.session : undefined;
  const above = wanted && !wanted.held && (BOOST_LEVELS as readonly string[]).includes(wanted.level) ? wanted.level as WorkroomEffortBoostLevel : undefined;
  const sessionRaise: WorkroomEffortSessionRaise | undefined = wanted ? {reasons: [...wanted.reasons], ...(above ? {level: above} : {}),
    ...(above && record.tier && record.level === above ? {applied: true as const} : {}), ...(wanted.held ? {held: wanted.held} : {})} : undefined;
  return {auto, ...(mode ? {mode} : {}), ...setting, session: {...ordered,...(sessionRaise?{raise:sessionRaise}:{}),...(transition?{transition}:{})}};
}

/** Strict reader for what a Mac answers: exactly these keys and values (an unknown key rejects the whole answer). */
export function normalizeWorkroomEffortView(value: unknown): WorkroomEffortView {
  const fail = (): never => { throw new Error('에포트 자동 응답 형식이 올바르지 않습니다.'); };
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!plain(value) || Object.keys(value).some(k => k !== 'auto' && k !== 'session' && k !== 'mode' && k !== 'raise') || typeof value.auto !== 'boolean') return fail();
  if (value.mode !== undefined && (!isWorkroomEffortMode(value.mode) || value.auto !== (value.mode === 'auto'))) return fail();
  const mode = isWorkroomEffortMode(value.mode) ? value.mode : undefined;
  let raise: WorkroomEffortRaiseView | undefined;
  if (value.raise !== undefined) {
    const r = value.raise;
    if (!plain(r) || Object.keys(r).some(k => k !== 'mode' && k !== 'unreadable') || !isWorkroomEffortRaiseMode(r.mode)
      || r.unreadable !== undefined && (r.unreadable !== true || r.mode !== 'off')) return fail();
    raise = {mode: r.mode, ...(r.unreadable ? {unreadable: true as const} : {})};
  }
  if (value.session === undefined) return {auto: value.auto, ...(mode ? {mode} : {}), ...(raise ? {raise} : {})};
  const s = value.session;
  if (!plain(s) || Object.keys(s).some(k => !['agent', 'mode', 'tier', 'reason', 'level', 'origin', 'skipped', 'seen', 'manual', 'advice', 'runtimeStatus','transition','raise'].includes(k))) return fail();
  if (s.raise !== undefined) {
    const r = s.raise;
    // A session's raise comes only with the Mac's option beside it (both ride the same opt-in answer).
    const reasons: unknown[] | null = plain(r) && Array.isArray(r.reasons) ? r.reasons : null;
    if (!raise || !plain(r) || Object.keys(r).some(k => !['reasons', 'level', 'applied', 'held'].includes(k))
      || !reasons || reasons.length < 1 || reasons.length > HIGH_REASONS.length
      || reasons.some((reason, index) => !(HIGH_REASONS as readonly unknown[]).includes(reason) || reasons.indexOf(reason) !== index)
      || r.level !== undefined && !(BOOST_LEVELS as readonly unknown[]).includes(r.level)
      || r.held !== undefined && !(WORKROOM_EFFORT_RAISE_HELD as readonly unknown[]).includes(r.held)
      || (r.level === undefined) === (r.held === undefined)
      || r.applied !== undefined && (r.applied !== true || r.level === undefined)) return fail();
  }
  if (s.mode !== undefined && (!isWorkroomEffortMode(s.mode) || s.mode !== mode)) return fail();
  if (!aiTerminalLocalAgent(s.agent) || typeof s.manual !== 'boolean') return fail();
  if (s.tier !== undefined && !(TIERS as readonly unknown[]).includes(s.tier)) return fail();
  if (s.level !== undefined && !['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(s.level as string)) return fail();
  if (s.reason !== undefined && !(REASONS as readonly unknown[]).includes(s.reason)) return fail();
  if (s.skipped !== undefined && !(SKIPS as readonly unknown[]).includes(s.skipped)) return fail();
  if (s.origin !== undefined && s.origin !== 'launch' && s.origin !== 'restart' && s.origin !== 'runtime') return fail();
  if (s.runtimeStatus !== undefined && !['applied','deferred','unsupported','unconfirmed'].includes(s.runtimeStatus as string)) return fail();
  if (s.seen !== undefined && (typeof s.seen !== 'string' || !SEEN.test(s.seen))) return fail();
  if (s.advice !== undefined) {
    const a = s.advice;
    if (!plain(a) || Object.keys(a).some(k => k !== 'tier' && k !== 'reason') || !(TIERS as readonly unknown[]).includes(a.tier) || !(REASONS as readonly unknown[]).includes(a.reason)) return fail();
  }
  if(s.transition!==undefined){
    const t=s.transition;
    const label=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=100&&!/[\p{Cc}\p{Cf}]/u.test(v);
    if(!plain(t)||Object.keys(t).some(k=>!['model','previousModel','effort','previousEffort','appliesFrom','verification','nextRequestWritten'].includes(k))
      ||!label(t.model)||t.previousModel!==undefined&&!label(t.previousModel)
      ||!['low','medium','high','xhigh','max','ultra'].includes(t.effort as string)
      ||t.previousEffort!==undefined&&(typeof t.previousEffort!=='string'||!SEEN.test(t.previousEffort))
      ||t.appliesFrom!=='next-request'||t.verification!=='cli-screen'||t.nextRequestWritten!==undefined&&t.nextRequestWritten!==true)return fail();
  }
  return {auto: value.auto, ...(mode ? {mode} : {}), ...(raise ? {raise} : {}), session: s as unknown as WorkroomEffortSessionView};
}

/**
 * The refusal of a Mac (or sidecar, or forwarding Mac) that predates `workroom.effort`: its strict request check rejects the
 * action. The screen then hides the option and the receipt instead of showing an error. A network failure is not this.
 */
const OLDER_HOST_MESSAGES = new Set([
  '모바일 작업 요청 형식이 올바르지 않습니다.', '지원하지 않는 모바일 작업입니다.', '원격 터미널 요청이 올바르지 않습니다.',
  '터미널 요청 형식이 올바르지 않습니다.', AI_TERMINAL_UNKNOWN_REQUEST_ERROR,
]);
export function workroomEffortUnsupported(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as {code?: unknown; message?: unknown};
  return value.code === AI_TERMINAL_REQUEST_INVALID_CODE || (typeof value.message === 'string' && OLDER_HOST_MESSAGES.has(value.message));
}

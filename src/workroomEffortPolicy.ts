import {genericAgentCliRecord} from './genericAgentCli';
import type {AiTerminalAgent} from './aiTerminalProtocol';
import {splitWorkroomAttachmentBlock} from './workroomImageAttachments';

/**
 * Workroom 「에포트 자동」 (w16, user decision 2026-10-16): which reasoning effort a request needs, decided locally and
 * deterministically from the request text — no model call. The only implementation of the table in
 * tests/fixtures/workroom-effort-golden.json; change both together.
 *
 * Rules follow CLAUDE.md «Task-aware model and reasoning advice»: higher for unresolved concurrency, privilege or
 * security isolation, destructive data migration design, repeated failures whose cause is unclear, and
 * architecture/design/review/audit work; lower for routine edits (typo, wording, rename, translation, formatting);
 * medium otherwise.
 *
 * The tier is never above `high`, and below `low` (minimal/none) is never chosen. A request that asks for ultrathink is never
 * below `high` (owner decision 2026-12-13). Whether a `high` request also goes to
 * `xhigh` or `max` is a second, separate decision (`workroomEffortBoost` below, owner decision 2026-12-12) that applies
 * only while the Mac's 「어려운 작업은 '높음'보다 더 올리기」 option is on (src/workroomEffortRaiseSetting.ts, ON by default) and
 * only through a ladder that never passes a level the session's model is not proven to offer
 * (src/workroomEffortRaise.ts). With the option off, auto is exactly what it was: never above `high`. `ultra` is never
 * chosen automatically. Desktop app conversations follow the same option since 2026-12-16 (src/computerUseEffort.ts `lifted`,
 * src/computerUseEffortHostTrigger.ts `boost`). Every other surface that reads this table (external CLI windows, Live's own
 * desktop and Paseo conversations, project agents, community starts) uses the tier alone and stays at `high` or below.
 * An instruction Live hands to a Workroom session on this Mac is a Workroom request and follows the option.
 */

export type WorkroomEffortTier = 'low' | 'medium' | 'high';
/**
 * Every level a launch can carry. The tier maps to WORKROOM_EFFORT_AUTO_LEVELS (accepted by Claude, every Codex catalog
 * model and Hermes). xhigh and max come from a person's pin, offered per model (src/teamEffortCatalog.ts), or from the
 * boost below on a model proven to offer them; ultra only from a person's pin.
 */
export type WorkroomEffortLevel = WorkroomEffortTier | 'xhigh' | 'max' | 'ultra';
export const WORKROOM_EFFORT_AUTO_LEVELS: readonly WorkroomEffortLevel[] = ['low', 'medium', 'high'];

export type WorkroomEffortHighReason = 'concurrency' | 'security' | 'migration' | 'unclear-failure' | 'design-review';
export type WorkroomEffortLowReason = 'typo' | 'wording' | 'rename' | 'translate' | 'format';
/**
 * `ultrathink`: the request asked for ultrathink and matched no high category (owner decision 2026-12-13, 「'ultrathink'가 있으면
 * 항상 high 이상」). It is a reason for the tier only — never a boost category (`WorkroomEffortHighReason`).
 */
export type WorkroomEffortReason = WorkroomEffortHighReason | WorkroomEffortLowReason | 'ultrathink' | 'standard';
export interface WorkroomEffortDecision {tier: WorkroomEffortTier; reason: WorkroomEffortReason}

/**
 * How auto can drive each CLI. `launch`: a flag when the CLI starts (Claude `--effort`, Codex
 * `-c model_reasoning_effort`, Hermes `chat --reasoning`, Antigravity `--effort`). agy's flag is session-only and keeps
 * the model family the person uses — Neon, Argon, Flash and Claude each stayed, a level a model lacks fell back to its
 * highest, and an Orchestrator ignored it (agy 1.5.15, measured 2026-11-23; an older build once moved the person to
 * another model, which is why it was left out until then). A launch that chose an agy model variant is not driven.
 * Runtime changes use the separate session-only adapter in workroomEffortRuntime.ts. Persistent defaults are never changed.
 */
export const WORKROOM_EFFORT_SUPPORT: Readonly<Record<AiTerminalAgent, 'launch' | 'none'>> = {claude: 'launch', codex: 'launch', hermes: 'launch', agy: 'launch',
  // 「에포트 자동 없음」: no generic agent CLI has a proven session-only effort path (src/genericAgentCli.ts).
  ...genericAgentCliRecord(() => 'none' as const)};

/** Only the beginning of a request is read. */
export const WORKROOM_EFFORT_TEXT_MAX_CHARS = 4_000;
/** A routine cue makes a request «low» only while the request itself is short. */
export const WORKROOM_EFFORT_LOW_MAX_CHARS = 300;

type Cue = RegExp;
/** Korean cues are matched as written (Hangul is not a `\b` word character); English cues as whole words. */
const word = (source: string): Cue => new RegExp(`\\b(?:${source})\\b`);

/** First match sets the reason; the order is the order of this table. */
export const WORKROOM_EFFORT_HIGH_CUES: readonly (readonly [WorkroomEffortHighReason, readonly Cue[]])[] = [
  ['concurrency', [
    /동시성|경합|레이스\s*컨디션|경쟁\s*상태|데드락|교착|락\s*순서|원자적|멀티\s*스레드|스레드\s*안전|동시\s*실행/,
    word('race conditions?|data races?|deadlocks?|livelocks?|thread[- ]safe(?:ty)?|concurren(?:cy|t)|mutex(?:es)?|atomicity|atomically'),
    // Distributed-systems races (real run v4349, 2026-12-13: 「Byzantine-tolerant settlement … double-spends … the exact race a
    // naive two-phase commit would miss」 read as standard and the conversation stayed at medium).
    /이중\s*(?:지불|결제|지출)|2\s*단계\s*커밋|비잔틴|스플릿\s*브레인|락\s*프리|분산\s*트랜잭션|합의\s*(?:알고리즘|프로토콜)/,
    word('race windows?|(?:exact|subtle|hidden|possible|same) races?|double[- ]spend(?:s|ing)?|two[- ]phase commits?|byzantine|split[- ]brain|exactly-once|linearizab(?:le|ility)|lock[- ]free|wait[- ]free|memory ordering|distributed (?:transactions?|consensus)|consensus (?:protocols?|algorithms?)'),
  ]],
  ['security', [
    /보안|권한\s*(?:격리|상승|우회)|샌드박스|취약|인증\s*우회|(?:토큰|비밀|키|자격\s*증명)\s*유출|탈취|인젝션/,
    /리플레이\s*공격|재전송\s*공격|토큰\s*재사용/,
    word('replay attacks?|replayed (?:signed )?(?:messages?|requests?|tokens?)|token reuse(?: attacks?)?'),
    word('security|privileges?|privilege escalation|sandbox(?:es|ing)?|vulnerab\\w*|injections?|xss|csrf|ssrf|exploits?|rls|auth(?:entication)? bypass|(?:secret|credential|token|key)s? leaks?'),
  ]],
  ['migration', [
    /마이그레이션|스키마\s*변경|데이터\s*(?:이전|삭제|정리)|일괄\s*삭제|백필|롤백\s*계획|테이블\s*삭제/,
    word('migrations?|backfill(?:s|ing)?|drop table|destructive|schema changes?|rollback plan|data loss'),
  ]],
  ['unclear-failure', [
    /원인\s*(?:불명|을?\s*모르|모를|을?\s*못\s*찾)|왜\s*(?:자꾸|계속)|왜\s*안\s*(?:돼|되|됨|될)|(?:계속|또|자꾸)\s*실패|재현이?\s*안|간헐적|가끔\s*실패|랜덤하게\s*실패/,
    word('flaky|intermittent(?:ly)?|keeps? failing|still failing|root cause|sometimes fails|randomly fails|can(?:no|\')t reproduce|cannot reproduce|no idea why'),
  ]],
  ['design-review', [
    /아키텍처|설계|트레이드\s*오프|(?:코드|설계|디자인|보안|전체|pr)\s*리뷰|리뷰\s*(?:해|부탁|좀)|검토|(?:코드|보안|전체|정밀|권한)\s*감사|감사\s*(?:보고서|결과)/,
    // 「security audit」 is one phrase like 「security review」 and 「보안 감사」: it counts as security alone (workroomEffortBoost).
    word('architecture|architectural|security audits?|audit(?:s|ing)?|trade-?offs?|(?:code|design|security|architecture|pr|pull request) reviews?|review (?:this|the|these|my|our)'),
    /^\s*(?:please\s+)?review\b/,
  ]],
];
export const WORKROOM_EFFORT_LOW_CUES: readonly (readonly [WorkroomEffortLowReason, readonly Cue[]])[] = [
  ['typo', [/오타|맞춤법|띄어쓰기/, word('typos?|spelling')]],
  ['wording', [/문구\s*(?:만|를|을)?\s*(?:수정|바꿔|바꾸|변경|다듬|고쳐)|워딩|문장\s*(?:만\s*)?다듬|표현\s*(?:만|을|를)?\s*(?:바꿔|수정|다듬)/, word('wording|rephrase|reword|copy edit')]],
  ['rename', [/이름\s*(?:만|을|를)?\s*(?:바꿔|바꾸|변경)/, word('rename(?:s|d)?')]],
  ['translate', [/번역/, word('translat(?:e|ion|ing)')]],
  ['format', [/서식|포맷팅|코드\s*포맷|들여쓰기|정렬만|린트/, word('formatting|reformat|prettier|lint|indentation')]],
];

const koreanExclusion=/^(?:\s*(?:문제|이슈|관련|검토|리뷰|작업|점검|설계)){0,2}\s*(?:은|는|이|가|을|를)?\s*(?:아니(?:고|며|라)|빼고|말고|제외하고)(?=\s|[,.;!?]|$)/;
const englishExclusion=/\b(?:not|isn['’]t|aren['’]t|wasn['’]t)\s+(?:(?:an?|the)\s+)?$/;
const englishClauseEnd=/^(?:\s+(?:issue|problem|risk|review))?(?=\s*[,;.!?]|\s+(?:but|just|only)\b|\s*$)/;
// 「no security or concurrency work」 (v4369 real run, 2026-12-14: a routine desktop handoff that said so was raised to high).
// Only a list of topics naming the work that is absent: 「without deadlocks」 or 「no security holes」 still ask for that care.
const englishNoneBefore=/\b(?:no|without)\s+(?:[\w-]+(?:\s*,\s*|\s+(?:or|nor|and)\s+)){0,3}$/;
const englishNoneAfter=/^(?:(?:\s*,\s*|\s+(?:or|nor|and)\s+)[\w-]+){0,3}\s+(?:work|involved|needed|required)\b/;

/** A negation applies only to its adjacent match. An affirmative mention of
 * the same topic elsewhere can still require high effort. The one rule for the classifier and the boost. */
function excludedMatch(text:string,start:number,end:number):boolean{
  const before=text.slice(0,start),suffix=text.slice(end);
  return koreanExclusion.test(suffix)||(englishExclusion.test(before)&&englishClauseEnd.test(suffix))
    ||(englishNoneBefore.test(before)&&englishNoneAfter.test(suffix));
}
function hasHighCue(text:string,cue:Cue,checkExclusions:boolean):boolean{
  if(!checkExclusions)return cue.test(text);
  for(const match of text.matchAll(new RegExp(cue.source,'g')))
    if(!excludedMatch(text,match.index,match.index+match[0].length))return true;
  return false;
}

/** The person's own words: the final Enter and an attachment block (paths, not request) are not read. */
export function workroomEffortRequestText(text: string): string {
  const body = text.endsWith('\r') ? text.slice(0, -1) : text;
  const block = splitWorkroomAttachmentBlock(body);
  return block ? block.text : body;
}

/** What both decisions read: the beginning of the request, NFKC, lowercase; null for nothing to decide from. */
function requestWords(text: string): {normalized: string; checkExclusions: boolean} | null {
  const normalized = text.slice(0, WORKROOM_EFFORT_TEXT_MAX_CHARS).normalize('NFKC').toLowerCase().trim();
  if (!normalized || /^[/$!]/.test(normalized)) return null;
  return {normalized, checkExclusions: /아니(?:고|며|라)|빼고|말고|제외하고|\b(?:not|isn['’]t|aren['’]t|wasn['’]t|no|without)\b/.test(normalized)};
}

/**
 * The tier a request needs, or null when there is nothing to decide from: empty text, or a CLI command (`/…`),
 * a skill (`$…`) or a shell escape (`!…`) — those are not requests the CLI reasons about.
 * Only explicitly excluded, adjacent high cues are ignored.
 * A request that asks for ultrathink is at least `high` (owner decision 2026-12-13): a high category keeps its own reason,
 * otherwise the reason is `ultrathink` — above a routine cue too. Whether it asks is the boost's own reading of the word
 * (`ultrathinkAsked`); a word that is only named, negated or refused leaves the request where it was.
 */
export function classifyWorkroomEffort(text: string): WorkroomEffortDecision | null {
  const words = requestWords(text);
  if (!words) return null;
  const {normalized, checkExclusions} = words;
  for (const [reason, cues] of WORKROOM_EFFORT_HIGH_CUES)
    if (cues.some(cue => hasHighCue(normalized,cue,checkExclusions))) return {tier: 'high', reason};
  if (ultrathinkAsked(normalized)) return {tier: 'high', reason: 'ultrathink'};
  if (normalized.length <= WORKROOM_EFFORT_LOW_MAX_CHARS)
    for (const [reason, cues] of WORKROOM_EFFORT_LOW_CUES) if (cues.some(cue => cue.test(normalized))) return {tier: 'low', reason};
  return {tier: 'medium', reason: 'standard'};
}

export type WorkroomEffortBoostLevel = 'xhigh' | 'max';
export interface WorkroomEffortBoost {
  level: WorkroomEffortBoostLevel;
  /** Every high category the request matches with a phrase of its own, in table order — the first is `classifyWorkroomEffort`'s reason. */
  reasons: WorkroomEffortHighReason[];
  /** A depth cue matched (철저히, in depth …). */
  depth: boolean;
  /** The request asked for maximum depth in so many words (최대한 깊게, max effort …). */
  maximum: boolean;
}
/**
 * Words that ask for depth. They never make a request `high` by themselves: a boost needs a high category first.
 * 「깊게」 and 「끝까지」 count only before a verb of looking into something (깊게 봐줘, 끝까지 찾아줘) — 「끝까지 스크롤」 and
 * 「끝까지 읽고」 are not requests for depth. `deeply` is a separate cue below, for the same reason.
 */
export const WORKROOM_EFFORT_DEPTH_CUES: readonly Cue[] = [
  /철저히|철저하게|꼼꼼히|꼼꼼하게|깊게(?=(?:\s*(?:좀|더|한\s*번|다시))*\s*(?:찾|파|추적|분석|검토|조사|확인|보|봐|볼|살펴|들여다|들어가|생각|고민|따져|점검|리뷰|디버깅|이해))|깊이\s*(?:있게|파|분석|검토|살펴|들여다)|심층|전수\s*(?:조사|검사|점검|검토|확인)|근본\s*원인|끝까지(?=(?:\s*(?:좀|다|한\s*번))*\s*(?:찾|파|추적|분석|검토|조사|확인|살펴|들여다|따라가|밝혀|디버깅|해결))|빠짐없이|샅샅이/,
  word('thorough(?:ly)?|in[- ]depth|deep dives?|exhaustive(?:ly)?|root cause analysis|rigorous(?:ly)?'),
];
/**
 * `deeply` asks for depth only beside a verb of looking into something in its own clause (analyze the deadlock deeply,
 * think deeply about …) and never as 「deeply nested」: a description of the code is not a request.
 */
const DEEPLY_CUE: Cue = /\bdeeply\b(?!\s+(?:nested|embedded|coupled|buried|rooted|indented|linked|tied)\b)/;
const DEEPLY_VERB = /\b(?:think|analy[sz]e|investigate|review|look|dig|examine|debug|reason|study|inspect|check)\b/;
/**
 * Words that ask for the maximum outright. (「최대한 자세히」 is not one: a detailed summary is not maximum reasoning.)
 * The adverbs (최대한 깊게 …, as deep as possible) are read like a depth cue. The names of the maximum — `MAXIMUM_NOUN` —
 * count only where the person asks for them (`maximumNounAsked`).
 */
export const WORKROOM_EFFORT_MAX_CUES: readonly Cue[] = [
  /최대한\s*(?:깊게|깊이|꼼꼼|철저)|최고\s*강도|최대\s*강도|최대\s*(?:에포트|노력)/,
  word('max(?:imum)? effort|maximum depth|ultrathink|as (?:deep|deeply|thorough|thoroughly) as (?:possible|you can)'),
];
const MAXIMUM_NOUN = /^(?:max(?:imum)? effort|maximum depth|ultrathink|최고\s*강도|최대\s*(?:강도|에포트|노력))$/;

type Span = readonly [start: number, end: number];
const overlaps = (a: Span, b: Span) => a[0] < b[1] && b[0] < a[1];
const spansOf = (text: string, cue: Cue): Span[] => [...text.matchAll(new RegExp(cue.source, 'g'))].map(match => [match.index, match.index + match[0].length] as const);
/** Where a high cue matches without its adjacent exclusion (the classifier's rule, `hasHighCue`). */
function highCueSpans(text: string, cue: Cue, checkExclusions: boolean): Span[] {
  return spansOf(text, cue).filter(([start, end]) => !checkExclusions || !excludedMatch(text, start, end));
}
/** A match that names a thing, not a task: 「audit log」 is a table, not an audit. It still makes the request high. */
const namesAThing = (reason: WorkroomEffortHighReason, text: string, [start, end]: Span) =>
  reason === 'design-review' && /^audit/.test(text.slice(start, end)) && /^\s+(?:logs?|trails?|tables?|events?|records?)\b/.test(text.slice(end));

const CLAUSE_BREAK = /[,.;:!?\n—–]/;
/**
 * Thoroughness said with a negative: 「놓치지 말고」, 「빼먹지 마」, 「생략 없이」, 「빼먹은 거 없는지」 ask for more, not
 * less. Removed before the negation is read.
 */
const KOREAN_THOROUGH_IDIOM = /(?:놓치|빠뜨리|빠트리|빠지|빼먹|빼놓|누락하|누락되|건너뛰|넘어가|생략하|미루|대충\s*하)지\s*(?:말|않|마)\S*|(?:생략|누락|빠짐|예외|타협|빈틈|실수|남김|오차)\s*없이|(?:빼먹|빠뜨|빠트|놓친|빠진|누락된)\S*\s*(?:거|것|게|건)\s*없\S*/g;
/**
 * A Korean negation of the cue in its own few words (review 2026-12-12, second and third pass). Every form here was a
 * sentence that forbade depth or the maximum and still raised:
 * - prohibitions: 말고·말아·말자·마세요·마라·마요, 「…지(는/도/만) 마」·「…진 마」 (also 마시고·마십시오), 「말 것」·「말도록」,
 *   「…면 안 돼/됩니다/된다」, 「안 써/해/봐」, 「안 돼/됨」, 금지, 그만, 자제;
 * - not needed: 않, 「필요/것/거/건/이유/수 … 없」, 「시간/여유 … 없」, 「안 …도 돼/됩니다/된다/괜찮/좋/무방」, 불필요, 「… 없이(도)」·
 *   「… 없어도」 as a word of their own, 「…서 뭐 해」;
 * - left out or replaced: 빼(고/줘 — not 빼먹·빼놓), 제외(하고/해), 대신(not 대신 봐줘), 아니(고/야), 생략(해 — not 생략된),
 *   건너뛰, 과해, 오버(not 오버라이드·오버플로…), 별로, 비싸, 비추(천), 패스, 「건/거 됐」, 낭비, 노노, 노.
 * `KOREAN_DONE_WITH` adds 「꼼꼼히는 됐어」 (enough of it), read only right after the cue; `koreanPutOff` adds 「나중에」,
 * 「이따」, 「미뤄」 and 「다음에/다음 번에」 (not 「조사한 다음에」, which is after, not later).
 */
const KOREAN_NEGATION = /말고|말아|말자|마세요|마라|마요|(?:지(?:는|도|만)?|진)\s*마(?=\s|$|[세시십라요])|말\s*(?:것|도록)|않|(?:필요|것|거|건|이유|수)(?:는|가|도|까지는|까진|까지)?\s*없|(?:시간|여유)\S*\s*없|(?:^|\s)없(?:이도?|어도)(?=\s|$)|안\s*\S{0,8}도\s*(?:돼|됨|되|된|됩|될|괜찮|좋|무방)|면\s*안\s*(?:돼|되|됨|된|됩|될)|안\s*(?:써|쓰|씀|해|함|봐|봄)|안\s*(?:돼|됨|돼요|되요)(?=\s|$)|금지|불필요|그만(?!큼)|자제|빼(?!먹|놓)|제외(?=\s*$|하|해|시)|대신(?!\s*(?:봐|해|확인|검토|분석|찾|살펴|조사|점검|들여다))|아니|생략(?![된되])|건너뛰|과해|오버(?!라이드|헤드|플로|레이|롤|로드)|별로|비싸|비추천|비추(?=\s|$|야|요|임|함)|패스(?!워드|트|키|포트)|(?:건|거)\s*됐|서\s*뭐\s*(?:해|하|함)|낭비|노노|(?:^|\s)노(?=\s|$)/;
const KOREAN_DONE_WITH = /^(?:은|는|도)?\s*됐/;
const hasNieunBatchim = (syllable: string) => { const code = syllable.charCodeAt(0) - 0xac00; return code >= 0 && code < 11172 && code % 28 === 4; };
/**
 * 「꼼꼼히는 나중에」, 「심층 분석은 이따」, 「철저하게는 다음에 하자」, 「깊게 보는 건 다음 번에」: put off, not asked for now. Only when
 * the putting off is what the cue's words end with — nothing but 하/해/봐/보/할/볼/가 (하자, 해줘, 봐줘 …) after it: in
 * 「깊게 파고들어 나중에 정리해줘」 what waits is the write-up, not the depth.
 */
function koreanPutOff(words: readonly string[]): boolean {
  const ends = (from: number) => words.slice(from).every(word => /^(?:하|해|봐|보|할|볼|가)/.test(word));
  return words.some((word, index) => {
    if (/^(?:나중|이따(?!금))/.test(word) || /^미(?:뤄|루|룰|뤘)/.test(word)) return ends(index + 1);
    const later = /^다음(?:에|번에?|으로)$/.test(word) ? index + 1 : word === '다음' && /^번/.test(words[index + 1] ?? '') ? index + 2 : -1;
    if (later < 0 || !ends(later)) return false;
    // 「조사한 다음에」·「본 다음에」 mean after it: the word before ends in an ㄴ-adnominal. A particle (「는 다음에」) or 건 (것은) does not.
    const previous = words[index - 1];
    return !(previous && !/^(?:은|는|건|난)$/.test(previous) && hasNieunBatchim(previous.at(-1)!));
  });
}
/** An English negation in the few words before the cue: 「do not / no / can't / shouldn't / stop / hold off … max effort」. */
const ENGLISH_NEGATION_BEFORE = /\b(?:do not|does not|did not|don['’]?t|doesn['’]?t|didn['’]?t|no need|no point|no reason|needn['’]?t|need not|not|no|nothing|without|never|skip|avoid|instead of|rather than|can['’]?t|cannot|shouldn['’]?t|should not|won['’]?t|will not|mustn['’]?t|must not|isn['’]?t|stop|hold off|pass on|less|lower than)\b/;
/**
 * After the cue: 「… is not needed / not allowed」, 「… is unnecessary / overkill / optional」, 「… isn't the goal」, and put off: 「… for
 * later」, 「… can wait」, 「… next time」, 「… later」.
 */
const ENGLISH_NEGATION_AFTER = /\b(?:not|isn['’]?t|aren['’]?t|wasn['’]?t|no longer)\s+(?:really\s+)?(?:needed|necessary|required|wanted|worth|allowed|permitted)\b|\b(?:unnecessary|overkill|optional)\b|\b(?:isn['’]?t|is\s+not|aren['’]?t|are\s+not|not)\s+(?:really\s+)?(?:the|a|my|our)\s+(?:goal|point|priority|aim|focus)\b|\b(?:for|till|until)\s+later\b|\bcan\s+wait\b|\b(?:next|another|some\s+other)\s+(?:time|day)\b|^\s*later\b/;
/** The cue itself the subject, within two words: 「max effort is too expensive」, 「a deep dive would be a waste」. */
const ENGLISH_NEGATION_SUBJECT = /^(?:\s+[\w-]+){0,2}?(?:\s+(?:is|are|was|would\s+be)|['’]s)\s+(?:way\s+)?(?:too\s+(?:expensive|costly)|a\s+waste)\b/;
/** Switched off right after the cue: 「max effort: off」, 「deep dive - no」. */
const SWITCHED_OFF = /^\s*[:=-]\s*(?:off|no|nope|nah|none|false|never|x)(?![\w])/;
/** A clause that is only a refusal, answering the cue's clause: 「max effort? no」, 「thorough? nah」, 「max effort, never」. */
const LONE_REFUSAL = /^(?:no|nope|nah|never|never mind|not now|not needed|no thanks|not this time|later|skip|pass|패스|아니|아니야|아니요|아니오|아냐|노|노노|ㄴㄴ|됐어|됐다|필요\s*없어|안\s*돼|나중에|다음에)$/;
/**
 * A request ending (…해줘, …줘요, …주세요, …주십시오, …해라, …하자, …부탁해(요), …부탁합니다) or a connective ending (…고, …는데,
 * …지만, …니까, …되, …며, …면서, …서) closes the cue's own words: in 「이 데드락 꼼꼼히 분석해줘 코드는 고치지 말고」 the
 * negation belongs to the next clause, not to the cue. A negation inside the ending word itself (「쓰지 말아줘」) still counts.
 * 「…려고」 (「깊게 파려고 하지 마」) and 「…고 그러지 마」 do not close it: the negation that follows is the cue's own.
 */
const KOREAN_CLAUSE_END = /\S*(?:(?<!려)고(?!\s+(?:싶|있|나서|계|그러))|는데|지만|니까|되|며|면서|[아어해봐]서|줘요?|주세요|주십시오|해라|하자|부탁해요?|부탁합니다)(?=\s)/;
const ENGLISH_CLAUSE_WORD = /\b(?:but|so|then|because|please|just)\b/g;
const NEGATION_WORDS_BEFORE = 6, NEGATION_WORDS_AFTER = 5;
/** The words of the clause around a span: back to the last break before it, on to the first break after it. */
function clauseAround(text: string, [start, end]: Span): {before: string; after: string} {
  let before = text.slice(0, start), after = text.slice(end);
  for (let index = before.length - 1; index >= 0; index--) if (CLAUSE_BREAK.test(before[index]!)) { before = before.slice(index + 1); break; }
  const word = [...before.matchAll(ENGLISH_CLAUSE_WORD)].at(-1);
  if (word) before = before.slice(word.index + word[0].length);
  const stop = after.search(CLAUSE_BREAK);
  if (stop >= 0) after = after.slice(0, stop);
  return {before, after};
}
/** The cue ends its clause and the next clause is only a refusal (`LONE_REFUSAL`). */
function answeredNo(text: string, span: Span, after: string): boolean {
  if (after.trim()) return false;
  const rest = text.slice(span[1] + after.length).replace(/^[\s,.;:!?—–]+/, '');
  const stop = rest.search(CLAUSE_BREAK);
  return LONE_REFUSAL.test((stop >= 0 ? rest.slice(0, stop) : rest).trim());
}
/**
 * A depth or maximum cue the person negated or put off in its own clause does not count (review 2026-12-12, widened on the
 * second and third pass): 「최대 에포트는 쓰지 말고」, 「max effort 쓰면 안 돼」, 「깊게 볼 필요 없고」, 「심층 분석은 나중에」,
 * "do not use max effort", "no deep dive", "max effort is too expensive", "the deep dive can wait". Korean negates after
 * the cue, up to the first request or connective ending and within five words (`KOREAN_NEGATION`, `KOREAN_DONE_WITH`,
 * `koreanPutOff`); English before it within six words (`ENGLISH_NEGATION_BEFORE`) or after it (`ENGLISH_NEGATION_AFTER`,
 * `ENGLISH_NEGATION_SUBJECT`); either as 「: off」 right after it or as a next clause that only refuses (`answeredNo`).
 * When this is wrong it is wrong toward not raising: the request still gets `high`.
 */
function depthCueNegated(text: string, span: Span): boolean {
  if (SWITCHED_OFF.test(text.slice(span[1]))) return true;
  const {before, after} = clauseAround(text, span);
  if (answeredNo(text, span, after)) return true;
  // 「꼼꼼히 하되 코드는 고치지 마」: the negation belongs to the next clause. Only the cue's own few words are read.
  const end = KOREAN_CLAUSE_END.exec(after);
  const own = (end ? after.slice(0, end.index + end[0].length) : after).replace(KOREAN_THOROUGH_IDIOM, ' ').trimStart();
  const ownWords = own.split(/\s+/).slice(0, NEGATION_WORDS_AFTER);
  if (KOREAN_NEGATION.test(ownWords.join(' ')) || KOREAN_DONE_WITH.test(own) || koreanPutOff(ownWords)) return true;
  if (ENGLISH_NEGATION_BEFORE.test(before.trim().split(/\s+/).slice(-NEGATION_WORDS_BEFORE).join(' '))) return true;
  const next = /\b(?:but|so|then|because|and)\b/.exec(after);
  return ENGLISH_NEGATION_AFTER.test(next ? after.slice(0, next.index) : after) || ENGLISH_NEGATION_SUBJECT.test(after);
}
/**
 * A cue that is named, not asked for (review 2026-12-12, third pass): in quotes (「"max effort" 라벨」, 「「꼼꼼히」 문자열」), or
 * a noun cue right before the name of a thing — 「심층 분석 탭」, 「max effort 옵션」, "the deep dive page", "the max effort
 * toggle", "with max effort enabled". Korean adverbs (꼼꼼히·깊게·끝까지…) and English -ly adverbs say how to work, so the
 * noun after them is what to work on (「꼼꼼히 설정 확인해줘」) and is not read.
 */
const QUOTE_BEFORE = /["'“‘「『`]$/, QUOTE_AFTER = /^["'”’」』`]/;
const ADVERB_CUE = /(?:히|게|이|까지|ly)$/;
const KOREAN_THING = /^\s*(?:(?:분석|조사|검토|리뷰)\s*)?(?:탭|페이지|화면|버튼|토글|옵션|설정|라벨|메뉴|필드|문자열|키워드|플래그|체크박스|스위치|파서|패널|카드|아이콘|문구|로직|기능)/;
const ENGLISH_THING = /^\s+(?:(?:analysis|review|report|mode)\s+)?(?:tabs?|pages?|screens?|buttons?|toggles?|options?|settings?|labels?|menus?|fields?|strings?|keywords?|flags?|checkbox(?:es)?|switch(?:es)?|parsers?|features?|panels?|dialogs?|modals?|cards?|icons?|enabled|disabled)\b/;
function cueIsNamed(text: string, [start, end]: Span): boolean {
  if (QUOTE_BEFORE.test(text.slice(0, start)) && QUOTE_AFTER.test(text.slice(end))) return true;
  if (ADVERB_CUE.test(text.slice(start, end))) return false;
  return KOREAN_THING.test(text.slice(end)) || ENGLISH_THING.test(text.slice(end));
}
/**
 * The name of the maximum (`MAXIMUM_NOUN`: max effort, maximum depth, ultrathink, 최대 에포트/노력, 최고/최대 강도) counts only
 * where the person asks for it (review 2026-12-12, third pass — it raised to max when switched off, refused, deferred or
 * merely mentioned: 「max effort는 끄고」, "turn off max effort", 「max effort 옵션의 레이스 컨디션」). Affirmative forms only:
 * - Korean, right after it: (을/를) 써(줘/서/봐/야/도 …)·쓰자·사용(해/하자 — not 사용 시/중/때)·적용(해/하자)·올려·부탁…·필요해·가자·
 *   기울여·다해·켜줘/켜자; or (모드)(으)로 as the means. After the means or a connective (써서·사용해서·써도·써야), none of the
 *   next three words may describe instead of ask (「…로 올리는 로직」, 「…로 바뀌면」, 「…로 인해」, 「…로 돌렸더니」, 「…로 데드락이 나는」,
 *   「…써서 돌리면」: `koreanDescribes`). 「…로는」·「…로도」 are not the means.
 * - English: use/using/with/at/apply/go/give/need/want/enable/try/turn on/switch to within three words before it — not beside
 *   when/if/unless/while/once/happens/occurs/appears/hangs/crashes/fails/breaks, nor after 「there is」 in its clause (「when you
 *   use max effort」, 「there is a deadlock with max effort」 describe a case) — or please/on/for/here/now/this time right after it.
 * - ultrathink also at the start of its clause, before about/on/through/this/the/it/hard/and … or 해(줘/서)/하고/하자.
 * - Any of them alone in a clause of its own (「데드락 고쳐줘. max effort」, "max effort: fix the deadlock") — not as a question
 *   (「max effort?」) and not when the next clause only refuses (`answeredNo`).
 * `depthCueNegated` and `cueIsNamed` still apply on top. The adverbs (최대한 깊게, as deep as possible) are read like a depth cue.
 */
const KOREAN_MAXIMUM_VERB = /^(?:을|를)?\s*(?:써(?:줘요?|주세요|요|라|서|봐(?:줘)?|야|도)?|쓰자|써\s*보자|사용(?:해(?:줘|서|요)?|하자|하세요|하여)?|적용(?:해(?:줘|서|요)?|하자)?|올려(?:줘|서)?|부탁\S*|필요해요?|필요합니다|가자|기울여|다해|켜(?:줘요?|주세요|자))(?=\s|$)(?!\s+(?:시|중|때|후)(?=\s|$))/;
const KOREAN_MAXIMUM_MEANS = /^(?:\s*모드)?(?:으로|로)(?=\s|$)/;
const KOREAN_DESCRIBING_ENDING = /(?:는|던|된|될|할|면|더니|는데|니까|다가|인해|인한|인하여)$/;
const KOREAN_SUBJECT = /\S[이가]$/, KOREAN_ADVERB_I = /(?:같|깊|많|높|샅샅|낱낱|일일|없|꼼꼼|틈틈)이$/;
const koreanDescribes = (word: string) => KOREAN_DESCRIBING_ENDING.test(word) || KOREAN_SUBJECT.test(word) && !KOREAN_ADVERB_I.test(word);
const ENGLISH_MAXIMUM_BEFORE = /\b(?:use|using|with|at|apply|applying|go|give|gives|need|needs|want|wants|enable|try|turn on|switch to)\b/;
const ENGLISH_MAXIMUM_AFTER = /^\s+(?:please|on|for|here|now|this time)\b(?![/-])/;
const ULTRATHINK_LEAD = /^\s+(?:about|on|through|over|this|the|it|hard|carefully|and|first|before)\b|^\s*(?:해(?:줘|서|요|주세요)?|하고|하자)(?=\s|$)/;
function maximumNounAsked(text: string, span: Span): boolean {
  const cue = text.slice(span[0], span[1]);
  if (!MAXIMUM_NOUN.test(cue)) return true;
  const {before, after} = clauseAround(text, span);
  const describesNext = (from: number) => after.slice(from).trim().split(/\s+/).slice(0, 3).some(koreanDescribes);
  // A finished request (써줘, 부탁해, 가자 …) asks; a connective (써서, 사용해서, 써도, 써야) asks only if what follows does not describe.
  const verb = KOREAN_MAXIMUM_VERB.exec(after);
  if (verb) return !/(?:서|여|야|도)$/.test(verb[0]) || !describesNext(verb[0].length);
  const means = KOREAN_MAXIMUM_MEANS.exec(after);
  if (means) return !describesNext(means[0].length);
  // 「when you use max effort」, 「the deadlock happens with max effort」, 「there is a deadlock with max effort」 describe a case.
  const lead = before.trim().split(/\s+/).slice(-3).join(' ');
  const describing = /\b(?:when|whenever|if|unless|while|once|happens?|occurs?|appears?|hangs?|crashe?s?|fails?|breaks?)\b/.test(lead) || /\bthere(?:['’]s|\s+is|\s+are|\s+was)\b/.test(before);
  if (ENGLISH_MAXIMUM_BEFORE.test(lead) && !describing || ENGLISH_MAXIMUM_AFTER.test(after)) return true;
  if (cue === 'ultrathink' && !before.trim() && ULTRATHINK_LEAD.test(after)) return true;
  // Alone in its clause: not a question, and not answered with a refusal.
  return !before.trim() && !after.trim() && !/^\s*\?/.test(text.slice(span[1] + after.length)) && !answeredNo(text, span, after);
}
const ULTRATHINK_CUE: Cue = word('ultrathink');
/**
 * Whether the person asked for ultrathink (owner decision 2026-12-13) — exactly how `workroomEffortBoost` reads that word as a
 * maximum cue: asked for in an affirmative form (`maximumNounAsked`), not merely named (`cueIsNamed`), not negated, put off
 * or refused (`depthCueNegated`). Read on the request's normalized words (`requestWords`).
 */
function ultrathinkAsked(normalized: string): boolean {
  return spansOf(normalized, ULTRATHINK_CUE).some(span => maximumNounAsked(normalized, span) && !cueIsNamed(normalized, span) && !depthCueNegated(normalized, span));
}
/** `deeply` beside a verb of looking into something: up to five words back in its clause, or the next word. */
function deeplyAsksForDepth(text: string, span: Span): boolean {
  const {before, after} = clauseAround(text, span);
  return DEEPLY_VERB.test(before.trim().split(/\s+/).slice(-5).join(' ')) || DEEPLY_VERB.test(after.trim().split(/\s+/)[0] ?? '');
}

/**
 * Whether a `high` request needs more than high (owner decision 2026-12-12) — local and deterministic like the tier.
 * Null for everything that is not `high`.
 * - `xhigh`: two or more distinct high categories, or one category with a depth cue.
 * - `max`: three or more categories with a depth cue, or an explicit request for the maximum with at least one category.
 *
 * What counts (review 2026-12-12 — every rule errs toward not raising):
 * - A category counts once per phrase: 「보안 리뷰」 is one phrase and one category (the first in table order), not security
 *   plus design-review. A later category needs a phrase that overlaps no earlier category's. A match that names a thing
 *   (「audit log」) does not add a category. The first category is always the tier's reason.
 * - A depth or maximum cue inside a category phrase is not a second signal (「root cause analysis of the flaky test」).
 * - A depth or maximum cue the person negated or put off in its own clause does not count (`depthCueNegated`), nor one that
 *   is named rather than asked for (`cueIsNamed`). The name of the maximum counts only in an affirmative form
 *   (`maximumNounAsked`).
 * This says what the request needs. Whether a session gets it is decided by the option and the ladder
 * (src/workroomEffortRaise.ts): a level the model is not proven to offer is never passed.
 */
export function workroomEffortBoost(text: string): WorkroomEffortBoost | null {
  const words = requestWords(text);
  if (!words) return null;
  const {normalized, checkExclusions} = words;
  const reasons: WorkroomEffortHighReason[] = [], taken: Span[] = [];
  for (const [reason, cues] of WORKROOM_EFFORT_HIGH_CUES) {
    const spans = cues.flatMap(cue => highCueSpans(normalized, cue, checkExclusions));
    if (!spans.length) continue;
    const own = spans.filter(span => !namesAThing(reason, normalized, span) && !taken.some(other => overlaps(span, other)));
    if (reasons.length && !own.length) continue;
    reasons.push(reason); taken.push(...spans);
  }
  if (!reasons.length) return null;
  const asked = (cues: readonly Cue[], also: (span: Span) => boolean = () => true) => cues.some(cue => spansOf(normalized, cue)
    .some(span => !taken.some(other => overlaps(span, other)) && also(span) && !cueIsNamed(normalized, span) && !depthCueNegated(normalized, span)));
  const depth = asked(WORKROOM_EFFORT_DEPTH_CUES) || asked([DEEPLY_CUE], span => deeplyAsksForDepth(normalized, span));
  const maximum = asked(WORKROOM_EFFORT_MAX_CUES, span => maximumNounAsked(normalized, span));
  const level = reasons.length >= 3 && depth || maximum ? 'max' : reasons.length >= 2 || depth ? 'xhigh' : null;
  return level ? {level, reasons, depth, maximum} : null;
}

/**
 * The level a CLI receives for a tier, or null for none. `allowed` narrows it to what the model is proven to offer
 * (Codex, src/codexEffortModel.ts): a level outside it is never passed — the CLI keeps its own default instead.
 */
export function workroomEffortLevel(agent: AiTerminalAgent, tier: WorkroomEffortLevel, allowed?: readonly string[]): WorkroomEffortLevel | null {
  if (WORKROOM_EFFORT_SUPPORT[agent] !== 'launch') return null;
  if (!['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(tier)) return null;
  if (allowed && !allowed.includes(tier)) return null;
  return tier;
}

/** Ordinal of an effort word a CLI shows, for comparing what it runs at with what a request needs. */
export function workroomEffortRank(level: string | undefined): number | null {
  const ranks: Record<string, number> = {none: 0, minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5, ultra: 6};
  return level !== undefined && level in ranks ? ranks[level]! : null;
}

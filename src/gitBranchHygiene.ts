export const GIT_BRANCH_HYGIENE_MAX_LOCAL_BRANCHES = 8;
export const GIT_BRANCH_HYGIENE_STALE_DAYS = 30;
export const GIT_BRANCH_HYGIENE_UNPUBLISHED_DAYS = 7;
/** Per-branch rev-list fallback (Git older than 2.41) looks at this many newest branches per scope. */
export const GIT_BRANCH_HYGIENE_DETAIL_CAP = 200;
/**
 * UTF-8 bytes of candidate lines in the cleanup prompt. The whole prompt must fit the
 * Workroom submit limit (AI_INITIAL_PROMPT_MAX_BYTES, 24,000): one line per candidate made
 * it 29,586 bytes on this repository and 「AI에게 정리 맡기기」 could not send (2026-12-06 L2).
 */
export const GIT_BRANCH_HYGIENE_PROMPT_EVIDENCE_BYTES = 12_000;

export type GitBranchHygieneScope = 'local' | 'remote';
export type GitBranchHygieneRecommendation =
  | 'keep-default'
  | 'keep-active'
  | 'delete-merged'
  | 'review-unpublished'
  | 'review-stale'
  | 'keep-recent';

export interface GitBranchHygieneObservation {
  name: string;
  scope: GitBranchHygieneScope;
  lastCommitAt: string | null;
  checkedOut: boolean;
  uniqueCommits: number | null;
  behindDefault: number | null;
  upstream: string | null;
}

export interface GitBranchHygieneBranch extends GitBranchHygieneObservation {
  mergedIntoDefault: boolean | null;
  ageDays: number | null;
  recommendation: GitBranchHygieneRecommendation;
}

export interface GitBranchHygieneSummary {
  defaultBranch: string | null;
  defaultRemoteRef: string | null;
  defaultReliable: boolean;
  generatedAt: string;
  totalLocalBranches: number;
  totalRemoteBranches: number;
  safeDeleteCount: number;
  reviewCount: number;
  overflowCount: number;
  attentionCount: number;
  needsAttention: boolean;
  truncated: boolean;
  branches: GitBranchHygieneBranch[];
  /** Branches compared one by one; below the totals only when `truncated`. Absent from older servers. */
  checkedLocalBranches?: number;
  checkedRemoteBranches?: number;
  /** What local branches were compared with (origin/<default> once origin/HEAD is reliable). */
  localBaseRef?: string | null;
  /**
   * Scopes whose branch listing failed (lock, corrupt ref, timeout, Git too old). Their
   * totals are unknown, not 0, and nothing is offered for deletion. Absent when all were read.
   */
  unreadableScopes?: GitBranchHygieneScope[];
}

function unreadableScopeList(scopes: readonly GitBranchHygieneScope[] | undefined): GitBranchHygieneScope[] {
  const set = new Set(scopes ?? []);
  return (['local', 'remote'] as const).filter(scope => set.has(scope));
}

function unreadableLabel(scopes: readonly GitBranchHygieneScope[]): string {
  return scopes.map(scope => scope === 'local' ? '로컬' : 'origin').join('·');
}

function nonNegativeInteger(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) >= 0 ? Number(value) : null;
}

function ageInDays(lastCommitAt: string | null, now: number): number | null {
  if (!lastCommitAt) return null;
  const timestamp = Date.parse(lastCommitAt);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.floor((now - timestamp) / 86_400_000));
}

export function summarizeGitBranchHygiene(input: {
  defaultBranch: string | null;
  defaultRemoteRef: string | null;
  defaultReliable: boolean;
  observations: readonly GitBranchHygieneObservation[];
  now?: number;
  truncated?: boolean;
  /** True branch counts per scope; the observations may be fewer when `truncated`. */
  totals?: { local: number; remote: number };
  localBaseRef?: string | null;
  unreadableScopes?: readonly GitBranchHygieneScope[];
}): GitBranchHygieneSummary {
  const now = input.now ?? Date.now();
  const unreadableScopes = unreadableScopeList(input.unreadableScopes);
  // An incomplete list can hide the branch that makes a "merged" one worth keeping (and
  // its counts are not the real ones), so it offers nothing as safe to delete.
  const listComplete = unreadableScopes.length === 0;
  const defaultBranch = input.defaultBranch?.trim() || null;
  const defaultRemoteRef = input.defaultRemoteRef?.trim() || null;
  const branches = input.observations.map((raw): GitBranchHygieneBranch => {
    const uniqueCommits = nonNegativeInteger(raw.uniqueCommits);
    const behindDefault = nonNegativeInteger(raw.behindDefault);
    const ageDays = ageInDays(raw.lastCommitAt, now);
    const isDefault = raw.scope === 'local'
      ? raw.name === defaultBranch
      : raw.name === defaultRemoteRef;
    const mergedIntoDefault = input.defaultReliable && uniqueCommits !== null
      ? uniqueCommits === 0
      : null;
    let recommendation: GitBranchHygieneRecommendation;
    if (isDefault) recommendation = 'keep-default';
    else if (raw.checkedOut) recommendation = 'keep-active';
    else if (mergedIntoDefault === true && listComplete) recommendation = 'delete-merged';
    else if (raw.scope === 'local' && !raw.upstream && uniqueCommits !== null && uniqueCommits > 0
      && ageDays !== null && ageDays >= GIT_BRANCH_HYGIENE_UNPUBLISHED_DAYS) {
      recommendation = 'review-unpublished';
    } else if (ageDays !== null && ageDays >= GIT_BRANCH_HYGIENE_STALE_DAYS) {
      recommendation = 'review-stale';
    } else recommendation = 'keep-recent';
    return {
      ...raw,
      uniqueCommits,
      behindDefault,
      mergedIntoDefault,
      ageDays,
      recommendation,
    };
  });
  const checkedLocalBranches = branches.filter(branch => branch.scope === 'local').length;
  const checkedRemoteBranches = branches.filter(branch => branch.scope === 'remote').length;
  const totalLocalBranches = Math.max(checkedLocalBranches, nonNegativeInteger(input.totals?.local) ?? 0);
  const totalRemoteBranches = Math.max(checkedRemoteBranches, nonNegativeInteger(input.totals?.remote) ?? 0);
  const safeDeleteCount = branches.filter(branch => branch.recommendation === 'delete-merged').length;
  const reviewCount = branches.filter(branch => branch.recommendation === 'review-stale'
    || branch.recommendation === 'review-unpublished').length;
  const overflowCount = Math.max(0, totalLocalBranches - GIT_BRANCH_HYGIENE_MAX_LOCAL_BRANCHES);
  const attentionCount = Math.max(safeDeleteCount + reviewCount, overflowCount);
  return {
    defaultBranch,
    defaultRemoteRef,
    defaultReliable: input.defaultReliable,
    generatedAt: new Date(now).toISOString(),
    totalLocalBranches,
    totalRemoteBranches,
    safeDeleteCount,
    reviewCount,
    overflowCount,
    attentionCount,
    needsAttention: attentionCount > 0 || input.truncated === true || !listComplete,
    truncated: input.truncated === true,
    branches,
    checkedLocalBranches,
    checkedRemoteBranches,
    ...(input.localBaseRef !== undefined ? { localBaseRef: input.localBaseRef?.trim() || null } : {}),
    ...(listComplete ? {} : { unreadableScopes }),
  };
}

type GitBranchHygieneRun = (args: string[]) => Promise<{ ok: boolean; stdout: string }>;

interface ListedBranchRef {
  refname: string;
  name: string;
  lastCommitAt: string | null;
  upstream: string | null;
  aheadBehind: string;
}

// Full ref names only; the display names are derived in parseBranchRefs. :short
// disambiguates: with a tag named like the checked-out default it printed 'heads/main', so
// the default was neither "default" nor "checked out" and was offered as 「병합 완료 · 지워도 됨」,
// and a local branch named 'origin/main' turned the remote ref into 'remotes/origin/main'
// (2026-12-06 review L1). lstrip=2 needs Git 2.13; on older Git both listings failed and
// read as 0 branches (delta review LN1). Full names work on every Git with the other atoms.
const BRANCH_REF_FIELDS = '%(refname)%09%(committerdate:iso-strict)%09%(upstream)%09%(symref)';

/** 'refs/remotes/origin/x' → 'origin/x', 'refs/heads/x' → 'x'; anything else stays whole. */
function displayRefName(refname: string): string {
  if (refname.startsWith('refs/remotes/')) return refname.slice('refs/remotes/'.length);
  if (refname.startsWith('refs/heads/')) return refname.slice('refs/heads/'.length);
  return refname;
}

function parseBranchRefs(stdout: string, prefix: string): ListedBranchRef[] {
  return stdout.split(/\r?\n/u).flatMap(line => {
    const [refname = '', lastCommitAt = '', upstream = '', symref = '', aheadBehind = ''] = line.split('\t');
    // refs/remotes/origin/HEAD is an alias, not a branch: its %(symref) is set. A short-name
    // filter never caught it (its short name is 'origin'; 279 origin branches read as 280).
    if (!refname.startsWith(`${prefix}/`) || symref || refname === `${prefix}/HEAD`) return [];
    // Local names drop refs/heads/; remote names drop refs/remotes/ and keep 'origin/'.
    const name = displayRefName(refname);
    if (!name) return [];
    return [{ refname, name, lastCommitAt: lastCommitAt || null, upstream: upstream ? displayRefName(upstream) : null, aheadBehind }];
  });
}

function count(raw: string | undefined): number | null {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Reads one scope's branches and how each relates to `baseRef`. Git 2.41+ answers for
 * every branch in one `for-each-ref` with %(ahead-behind:<base>) — no cap, and no
 * per-branch git process in the app's one-at-a-time git queue. Older Git falls back to
 * one rev-list per branch for the newest GIT_BRANCH_HYGIENE_DETAIL_CAP only (`capped`).
 * A base that does not resolve compares nothing: no fallback, no cap. A listing that fails
 * is `listFailed` — unknown, never "0 branches".
 */
export async function readGitBranchHygieneRefs(input: {
  run: GitBranchHygieneRun;
  scope: GitBranchHygieneScope;
  baseRef: string | null;
  checkedOutBranches: ReadonlySet<string>;
}): Promise<{ observations: GitBranchHygieneObservation[]; total: number; capped: boolean; listFailed: boolean }> {
  const { run, scope, baseRef } = input;
  const prefix = scope === 'local' ? 'refs/heads' : 'refs/remotes/origin';
  const observe = (row: ListedBranchRef, uniqueCommits: number | null, behindDefault: number | null): GitBranchHygieneObservation => ({
    name: row.name,
    scope,
    lastCommitAt: row.lastCommitAt,
    checkedOut: scope === 'local' && input.checkedOutBranches.has(row.name),
    uniqueCommits,
    behindDefault,
    upstream: scope === 'local' ? row.upstream : null,
  });
  let comparableBase = baseRef;
  if (baseRef) {
    const listed = await run(['for-each-ref', '--sort=-committerdate', `--format=${BRANCH_REF_FIELDS}%09%(ahead-behind:${baseRef})`, prefix]);
    if (listed.ok) {
      const rows = parseBranchRefs(listed.stdout, prefix);
      return {
        // "<ahead> <behind>": ahead = commits only on the branch, behind = only on the base.
        observations: rows.map(row => {
          const [ahead, behind] = row.aheadBehind.trim().split(/\s+/u);
          return observe(row, count(ahead), count(behind));
        }),
        total: rows.length,
        capped: false,
        listFailed: false,
      };
    }
    // %(ahead-behind:) fails on Git older than 2.41 and on a base that does not exist (a
    // dangling origin/HEAD). Only the first may fall back: the second sent every branch
    // through a failing rev-list and still claimed 「200개씩 확인」 (2026-12-06 review L4).
    const base = await run(['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
    if (!base.ok) comparableBase = null;
  }
  const listed = await run(['for-each-ref', '--sort=-committerdate', `--format=${BRANCH_REF_FIELDS}`, prefix]);
  if (!listed.ok) return { observations: [], total: 0, capped: false, listFailed: true };
  const rows = parseBranchRefs(listed.stdout, prefix);
  if (!comparableBase) return { observations: rows.map(row => observe(row, null, null)), total: rows.length, capped: false, listFailed: false };
  const observations: GitBranchHygieneObservation[] = [];
  for (const row of rows.slice(0, GIT_BRANCH_HYGIENE_DETAIL_CAP)) {
    const relation = await run(['rev-list', '--left-right', '--count', `${comparableBase}...${row.refname}`]);
    const [behind, unique] = relation.ok ? relation.stdout.trim().split(/\s+/u) : [];
    observations.push(observe(row, relation.ok ? count(unique) : null, relation.ok ? count(behind) : null));
  }
  return { observations, total: rows.length, capped: rows.length > GIT_BRANCH_HYGIENE_DETAIL_CAP, listFailed: false };
}

function branchLine(branch: GitBranchHygieneBranch): string {
  const unique = branch.uniqueCommits === null ? '고유 커밋 미확인' : `고유 ${branch.uniqueCommits}`;
  const age = branch.ageDays === null ? '날짜 미확인' : `${branch.ageDays}일 전`;
  const upstream = branch.upstream ? `upstream ${branch.upstream}` : 'upstream 없음';
  return `- [${branch.scope}] ${branch.name}: ${branch.recommendation}, ${unique}, ${age}, ${upstream}${branch.checkedOut ? ', checkout 중' : ''}`;
}

export function buildGitBranchHygienePrompt(input: {
  folderPath: string;
  projectName?: string;
  summary: GitBranchHygieneSummary;
}): string {
  const unreadable = unreadableScopeList(input.summary.unreadableScopes);
  const candidates = input.summary.branches.filter(branch =>
    branch.recommendation === 'delete-merged'
    || branch.recommendation === 'review-stale'
    || branch.recommendation === 'review-unpublished');
  // Local before remote, newest first, then as many lines as the byte budget holds.
  const committedAt = (branch: GitBranchHygieneBranch) => {
    const value = branch.lastCommitAt ? Date.parse(branch.lastCommitAt) : Number.NaN;
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  };
  const ordered = candidates
    .map((branch, index) => ({ branch, index }))
    .sort((a, b) => (a.branch.scope === b.branch.scope ? 0 : a.branch.scope === 'local' ? -1 : 1)
      || (committedAt(b.branch) - committedAt(a.branch) || 0)
      || a.index - b.index)
    .map(entry => entry.branch);
  const encoder = new TextEncoder();
  const listed: string[] = [];
  let evidenceBytes = 0;
  for (const branch of ordered) {
    const line = branchLine(branch);
    const size = encoder.encode(line).byteLength + 1;
    if (evidenceBytes + size > GIT_BRANCH_HYGIENE_PROMPT_EVIDENCE_BYTES) break;
    listed.push(line);
    evidenceBytes += size;
  }
  const omitted = ordered.slice(listed.length);
  const omittedLocal = omitted.filter(branch => branch.scope === 'local').length;
  const evidence = candidates.length > 0
    ? [
      ...listed,
      ...(omitted.length > 0
        ? [`- 나머지 ${omitted.length}개(로컬 ${omittedLocal} · origin ${omitted.length - omittedLocal})는 요청 길이 때문에 적지 않았습니다. 직접 다시 계산하세요.`]
        : []),
    ].join('\n')
    : unreadable.length > 0
      ? '- 브랜치 목록을 읽지 못해 후보를 적지 못했습니다.'
      : '- 개별 후보는 없지만 브랜치 수 기준을 초과했거나 전체 조회가 잘렸습니다.';
  const baseRef = input.summary.localBaseRef ?? input.summary.defaultRemoteRef ?? null;
  const scopeLines = [
    `병합 여부 비교 기준: ${baseRef || '미확인'}`,
    ...(unreadable.length > 0
      ? [`앱이 ${unreadableLabel(unreadable)} 브랜치 목록을 읽지 못했습니다. 아래 후보는 일부이거나 비어 있으니 브랜치를 직접 나열해 다시 계산하세요.`]
      : []),
    ...(input.summary.truncated
      ? [`앱은 로컬 ${input.summary.totalLocalBranches}·origin ${input.summary.totalRemoteBranches}개 중 최근 바뀐 ${GIT_BRANCH_HYGIENE_DETAIL_CAP}개씩만 자세히 봤습니다. 나머지는 직접 다시 계산하세요.`]
      : []),
    ...(omitted.length > 0
      ? [`정리 후보 ${candidates.length}개(병합 완료 ${input.summary.safeDeleteCount} · 확인 필요 ${input.summary.reviewCount}) 중 ${listed.length}개만 적었습니다(로컬 먼저, 최근 바뀐 순). 전체 브랜치는 로컬 ${input.summary.totalLocalBranches} · origin ${input.summary.totalRemoteBranches}개입니다.`]
      : []),
  ].join('\n');
  return `다음 Git 저장소의 브랜치 정리를 안전하게 진행해 주세요.

프로젝트: ${input.projectName || '(이름 없음)'}
등록 경로: ${input.folderPath}
앱이 마지막으로 관찰한 기본 브랜치: ${input.summary.defaultBranch || '미확인'}
기본 브랜치 근거: ${input.summary.defaultReliable ? input.summary.defaultRemoteRef || 'origin/HEAD' : '신뢰 가능한 origin/HEAD 미확인 — 실행 전에 원격 기본 브랜치를 반드시 재확인'}
${scopeLines}

관찰된 정리 후보:
${evidence}

안전 절차:
1. 실제 저장소 루트와 remote URL, 원격의 실제 기본 브랜치, git status --short, branch -vv, worktree list --porcelain을 먼저 확인하세요. main이라고 가정하지 마세요.
2. git fetch --prune 후 각 로컬·원격 브랜치의 기본 브랜치 포함 여부, 고유 커밋, patch-equivalence, 연결 worktree와 dirty 여부를 다시 계산하세요.
3. dirty·잠금·실행 중 worktree 또는 다른 사용자의 변경은 보존하세요. reset --hard, clean, force push, 공유 커밋 rebase, 자동 ours/theirs 해결은 금지합니다.
4. 이미 기본 브랜치에 포함됐거나 현재 구현으로 명확히 대체된 브랜치만 삭제하세요. 고유 기능은 현재 코드와 테스트를 대조하고 필요한 것만 별도 검증 후 병합하세요.
5. 병합할 변경은 저장소 계약의 테스트를 통과시킨 뒤 일반 merge/fast-forward와 일반 push만 사용하세요. 충돌·원격 분기·불명확한 의도가 있으면 삭제하지 말고 남겨서 보고하세요.
6. 마지막에 남은 로컬·원격 브랜치, 삭제·병합한 이름, 최종 기본 브랜치의 로컬/원격 SHA를 보고하세요.

이 목록은 마지막 로컬 추적 ref 기준의 유도 신호일 뿐 삭제 승인이 아닙니다. 실행 시점의 Git 증거가 우선합니다.`;
}

/**
 * Card text whose numbers match the branch list under it (VOC 2026-09-25). The
 * old headline showed attentionCount = max(delete+review, over-limit), so 24 local
 * branches read as 「정리 필요 16건」 over a list of 7. The over-limit part is now
 * stated as what it is: a count against the recommended maximum.
 */
export function branchHygieneHeadline(summary: Pick<GitBranchHygieneSummary, 'safeDeleteCount' | 'reviewCount' | 'totalLocalBranches' | 'overflowCount'> & Partial<Pick<GitBranchHygieneSummary, 'truncated' | 'unreadableScopes'>>): {title: string; detail: string} {
  const unreadable = unreadableScopeList(summary.unreadableScopes);
  if (unreadable.length > 0) {
    return {title: '브랜치 목록을 읽지 못했습니다', detail: `${unreadableLabel(unreadable)} 목록 확인 실패 · 지울 브랜치를 고르지 않았어요`};
  }
  const actionable = summary.safeDeleteCount + summary.reviewCount;
  const limit = `로컬 브랜치 ${summary.totalLocalBranches}개(권장 ${GIT_BRANCH_HYGIENE_MAX_LOCAL_BRANCHES}개 이하)`;
  // Only when the per-branch look was capped (older Git): the counts are a lower bound.
  const capped = summary.truncated === true ? `최근 바뀐 ${GIT_BRANCH_HYGIENE_DETAIL_CAP}개씩 확인` : null;
  if (actionable > 0) {
    const parts = [
      summary.safeDeleteCount > 0 ? `병합 완료 ${summary.safeDeleteCount}` : null,
      summary.reviewCount > 0 ? `오래됨 ${summary.reviewCount}` : null,
      summary.overflowCount > 0 ? limit : null,
      capped,
    ].filter(Boolean);
    return {title: `정리할 브랜치 ${actionable}개${capped ? ' 이상' : ''}`, detail: parts.join(' · ')};
  }
  if (summary.overflowCount > 0) {
    return {
      title: `로컬 브랜치가 많아요 ${summary.totalLocalBranches}개`,
      detail: capped
        ? `권장 ${GIT_BRANCH_HYGIENE_MAX_LOCAL_BRANCHES}개 이하 · ${capped} · 그 안에는 지울 수 있는 병합 완료 브랜치가 없어요`
        : `권장 ${GIT_BRANCH_HYGIENE_MAX_LOCAL_BRANCHES}개 이하 · 지울 수 있는 병합 완료 브랜치는 없어요`,
    };
  }
  return {title: '브랜치 정리 상태 양호', detail: capped ?? ''};
}

/** The card's 「로컬 N · origin M」, with 미확인 for a scope whose listing failed. */
export function branchHygieneCounts(summary: Pick<GitBranchHygieneSummary, 'totalLocalBranches' | 'totalRemoteBranches'> & Partial<Pick<GitBranchHygieneSummary, 'unreadableScopes'>>): string {
  const unreadable = new Set(summary.unreadableScopes ?? []);
  const local = unreadable.has('local') ? '미확인' : String(summary.totalLocalBranches);
  const remote = unreadable.has('remote') ? '미확인' : String(summary.totalRemoteBranches);
  return `로컬 ${local} · origin ${remote}`;
}

/** Project-card badge text: never a count the list could not back. */
export function branchHygieneBadge(summary: Pick<GitBranchHygieneSummary, 'attentionCount'> & Partial<Pick<GitBranchHygieneSummary, 'unreadableScopes'>>): {short: string; long: string} {
  if ((summary.unreadableScopes?.length ?? 0) > 0) return {short: '목록 확인 실패', long: '브랜치 목록을 읽지 못함'};
  return {short: `정리 ${summary.attentionCount}`, long: `브랜치 정리 필요 ${summary.attentionCount}건`};
}

/** Label for a branch that belongs in the cleanup list; null when it should stay. */
export function branchHygieneListLabel(recommendation: GitBranchHygieneRecommendation): string | null {
  if (recommendation === 'delete-merged') return '병합 완료 · 지워도 됨';
  if (recommendation === 'review-stale') return '30일 넘게 변화 없음 · 확인 필요';
  if (recommendation === 'review-unpublished') return '원격에 없는 커밋 · 확인 필요';
  return null;
}

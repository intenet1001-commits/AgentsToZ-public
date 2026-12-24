import { createHash } from "node:crypto";
import { projectMemoryFeedbackScopeKey, projectMemoryPromotionState } from "./projectMemoryFeedback";

export interface ProjectMemoryEntry {
  /** Stable logical identity. Explicit markers survive title/section changes. */
  entryId: string;
  /** Backward-compatible alias used by the v1 feedback/storage contract. */
  entryKey: string;
  /** Hash of normalized body content, deliberately separate from logical identity. */
  contentVersionHash: string;
  identitySource: "explicit" | "legacy";
  section: string;
  title: string;
  body: string;
  ordinal: number;
}

export interface ProjectMemoryFeedbackSummary {
  applied: number;
  confirmed: number;
  corrected: number;
  contradicted: number;
}

export interface ProjectMemoryRecallHit extends ProjectMemoryEntry {
  score: number;
  matchedTerms: string[];
  feedback: ProjectMemoryFeedbackSummary;
  feedbackBoost: number;
  promotionState: "candidate" | "active" | "contested" | "superseded";
  caution: boolean;
}

export interface ProjectMemoryQualityReport {
  score: number;
  entryCount: number;
  duplicateTitles: string[];
  emptyEntries: string[];
  oversizedEntries: Array<{ title: string; bytes: number }>;
  contestedEntries: number;
}

const EMPTY_FEEDBACK: ProjectMemoryFeedbackSummary = {
  applied: 0,
  confirmed: 0,
  corrected: 0,
  contradicted: 0,
};

const GENERIC_TERMS = new Set([
  "project", "memory", "work", "task", "session", "remember",
  "프로젝트", "기억", "작업", "세션", "내용", "관련", "장기기억",
]);

// Project memories commonly mix Korean prose with English identifiers and Git
// vocabulary. Keep this deliberately small and domain-specific: a general
// thesaurus would manufacture weak matches and defeat bounded recall.
const TERM_ALIASES: Record<string, string[]> = {
  "충돌": ["conflict"],
  "conflict": ["충돌"],
  "동기화": ["sync"],
  "sync": ["동기화"],
  "백업": ["backup"],
  "backup": ["백업"],
  "복원": ["restore"],
  "restore": ["복원"],
  "제약": ["constraint"],
  "constraint": ["제약"],
};

const CONSTRAINT_SECTION = /constraint|제약|규칙|원칙/i;
const CONTESTED_SECTION = /contest|논쟁|충돌|미확정|검토/i;
const CAUTION_TEXT = /미확정|검증되지|주의|금지|위험|충돌|사용자 검토/i;
const ENTRY_ID_MARKER = /^<!--\s*memory-entry-id:([0-9a-f]{24})\s*-->$/i;

interface MarkdownFence {
  marker: "`" | "~";
  openingLength: number;
}

function advanceMarkdownFence(
  line: string,
  fence: MarkdownFence | null,
): { fence: MarkdownFence | null; fenceLine: boolean } {
  const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
  if (!match) return { fence, fenceLine: false };
  const sequence = match[1]!;
  const marker = sequence[0] as MarkdownFence["marker"];
  if (fence === null) {
    return { fence: { marker, openingLength: sequence.length }, fenceLine: true };
  }
  const closes = marker === fence.marker
    && sequence.length >= fence.openingLength
    && match[2]!.trim().length === 0;
  return { fence: closes ? null : fence, fenceLine: true };
}

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

function hashIdentity(value: string): string {
  return createHash("sha256")
    .update(value, "utf8")
    .digest("hex")
    .slice(0, 24);
}

function legacyEntryId(section: string, title: string, occurrence: number): string {
  const base = `${normalize(section)}\n${normalize(title)}`;
  // Preserve the v1 key for the first occurrence so existing feedback remains
  // attributable. Only otherwise-colliding duplicate headings receive a suffix.
  return hashIdentity(occurrence === 0 ? base : `${base}\nduplicate:${occurrence}`);
}

export function contentVersionHash(body: string): string {
  // Fail closed: normalize only platform line endings and canonical Unicode
  // composition. Case, compatibility characters, punctuation, paths, env names,
  // and trailing spaces in Markdown/code can all change meaning.
  const canonicalBody = body
    .normalize("NFC")
    .replace(/\r\n?/g, "\n");
  return createHash("sha256")
    .update(canonicalBody, "utf8")
    .digest("hex")
    .slice(0, 32);
}

/**
 * Gives legacy headings a stored identity exactly once. Existing markers are
 * preserved, duplicate legacy titles get distinct deterministic IDs, and code
 * examples are left byte-for-byte alone. When an AI drops a marker, the previous
 * document can recover it by location or exact content; explicit markers in the
 * new document always win. Body edits advance contentVersionHash.
 */
export function stabilizeProjectMemoryEntryIds(markdown: string, previousMarkdown?: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const nextEntries = parseProjectMemoryEntries(markdown);
  const reservedExplicitIds = new Set(
    nextEntries
      .filter(entry => entry.identitySource === "explicit")
      .map(entry => entry.entryId),
  );
  const previousEntries = previousMarkdown ? parseProjectMemoryEntries(previousMarkdown) : [];
  const previousByLocation = new Map<string, ProjectMemoryEntry[]>();
  const previousByContent = new Map<string, ProjectMemoryEntry[]>();
  for (const entry of previousEntries) {
    const location = `${normalize(entry.section)}\n${normalize(entry.title)}`;
    previousByLocation.set(location, [...(previousByLocation.get(location) ?? []), entry]);
    previousByContent.set(
      entry.contentVersionHash,
      [...(previousByContent.get(entry.contentVersionHash) ?? []), entry],
    );
  }
  const output: string[] = [];
  const occurrences = new Map<string, number>();
  const seenEntryIds = new Set<string>();
  const usedPreviousIds = new Set<string>();
  let section = "Unsectioned";
  let fence: MarkdownFence | null = null;
  let entryOrdinal = 0;

  const claimPrevious = (candidates: ProjectMemoryEntry[] | undefined): string | null => {
    const match = candidates?.find(entry => (
      !usedPreviousIds.has(entry.entryId)
      && !seenEntryIds.has(entry.entryId)
      && !reservedExplicitIds.has(entry.entryId)
    ));
    if (!match) return null;
    usedPreviousIds.add(match.entryId);
    return match.entryId;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    output.push(line);
    const fenceState = advanceMarkdownFence(line, fence);
    fence = fenceState.fence;
    if (fenceState.fenceLine) {
      continue;
    }
    if (fence !== null) continue;

    const sectionMatch = line.match(/^##\s+(.+?)\s*$/);
    if (sectionMatch) {
      section = sectionMatch[1]!.trim();
      continue;
    }
    const titleMatch = line.match(/^###\s+(.+?)\s*$/);
    if (!titleMatch) continue;

    const title = titleMatch[1]!.trim();
    const nextEntry = nextEntries[entryOrdinal++];
    const legacyKey = `${normalize(section)}\n${normalize(title)}`;
    const occurrence = occurrences.get(legacyKey) ?? 0;
    occurrences.set(legacyKey, occurrence + 1);
    let nextContent = index + 1;
    while (nextContent < lines.length && !lines[nextContent]!.trim()) nextContent += 1;
    const marker = nextContent < lines.length
      ? lines[nextContent]!.trim().match(ENTRY_ID_MARKER)
      : null;
    if (marker) {
      const explicitId = marker[1]!.toLowerCase();
      if (!seenEntryIds.has(explicitId)) {
        seenEntryIds.add(explicitId);
        usedPreviousIds.add(explicitId);
        lines[nextContent] = `<!-- memory-entry-id:${explicitId} -->`;
        continue;
      }
    }

    let collision = occurrence;
    let nextEntryId = claimPrevious(previousByLocation.get(legacyKey))
      ?? claimPrevious(nextEntry ? previousByContent.get(nextEntry.contentVersionHash) : undefined)
      ?? legacyEntryId(section, title, collision);
    while (seenEntryIds.has(nextEntryId) || reservedExplicitIds.has(nextEntryId)) {
      collision += 1;
      nextEntryId = hashIdentity(`${legacyKey}\nidentity-collision:${collision}`);
    }
    seenEntryIds.add(nextEntryId);
    if (marker) lines[nextContent] = `<!-- memory-entry-id:${nextEntryId} -->`;
    else output.push(`<!-- memory-entry-id:${nextEntryId} -->`);
  }
  return output.join("\n");
}

function queryTerms(query: string): string[] {
  const terms = normalize(query)
    .split(/[\s,.;:!?()[\]{}"'`/\\|+=*&^%$#@~<>]+/)
    .map(term => term.trim())
    .filter(term => term.length >= 2 && !GENERIC_TERMS.has(term));
  return Array.from(new Set(terms)).slice(0, 24);
}

/**
 * How related a task was to a delivered correction, as counts only. The terms themselves never leave this function:
 * the counts go into the durable exposure receipt, which must not hold the user's task text.
 * matchedTerms: distinct query terms found in the entry (title, section, body) or the correction evidence.
 * evidenceMatchedTerms: distinct query terms found in the correction evidence alone.
 */
export function correctionRelatedness(
  query: string,
  entry: Pick<ProjectMemoryEntry, "title" | "section" | "body">,
  evidence: readonly string[],
): { queryTerms: number; matchedTerms: number; evidenceMatchedTerms: number } {
  const terms = queryTerms(query);
  const entryText = normalize(`${entry.title}\n${entry.section}\n${entry.body}`);
  const evidenceText = normalize(evidence.join("\n"));
  let matchedTerms = 0, evidenceMatchedTerms = 0;
  for (const term of terms) {
    const inEvidence = containsTerm(evidenceText, term);
    if (inEvidence) evidenceMatchedTerms++;
    if (inEvidence || containsTerm(entryText, term)) matchedTerms++;
  }
  return { queryTerms: terms.length, matchedTerms, evidenceMatchedTerms };
}

/**
 * How related a task is to an ordinary memory entry the app may deliver with it (src/projectMemoryTaskOutcome.ts), as
 * counts only — like correctionRelatedness, the terms never leave this function.
 * matchedTerms: distinct query terms found in the entry's title, section or body.
 * titleMatchedTerms: distinct query terms found in the title alone.
 */
export function taskMemoryRelatedness(
  query: string,
  entry: Pick<ProjectMemoryEntry, "title" | "section" | "body">,
): { queryTerms: number; matchedTerms: number; titleMatchedTerms: number } {
  const terms = queryTerms(query);
  const title = normalize(entry.title);
  const entryText = normalize(`${entry.title}\n${entry.section}\n${entry.body}`);
  let matchedTerms = 0, titleMatchedTerms = 0;
  for (const term of terms) {
    if (containsTerm(title, term)) titleMatchedTerms++;
    if (containsTerm(entryText, term)) matchedTerms++;
  }
  return { queryTerms: terms.length, matchedTerms, titleMatchedTerms };
}

/** An entry filed under a contested/unconfirmed section. Never delivered into a task as project memory. */
export function isContestedProjectMemorySection(section: string): boolean {
  return CONTESTED_SECTION.test(section);
}

function termVariants(term: string): string[] {
  return [term, ...(TERM_ALIASES[term] ?? [])];
}

function containsTerm(text: string, term: string): boolean {
  return termVariants(term).some(variant => text.includes(variant));
}

/**
 * Parses level-2 sections and level-3 durable entries without treating headings
 * inside fenced code examples as real memory. Text before the first entry is not
 * an entry: metadata/preambles cannot accidentally become recall results.
 */
export function parseProjectMemoryEntries(markdown: string): ProjectMemoryEntry[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const entries: ProjectMemoryEntry[] = [];
  let section = "Unsectioned";
  let title: string | null = null;
  let body: string[] = [];
  let fence: MarkdownFence | null = null;
  const legacyOccurrences = new Map<string, number>();

  const flush = () => {
    if (title === null) return;
    const bodyLines = [...body];
    const firstContent = bodyLines.findIndex(line => line.trim().length > 0);
    const marker = firstContent >= 0 ? bodyLines[firstContent]!.trim().match(ENTRY_ID_MARKER) : null;
    if (marker && firstContent >= 0) bodyLines.splice(firstContent, 1);
    // Discard only structural blank lines around an entry. String.trim() would
    // erase indentation and trailing spaces that are meaningful in Markdown/code
    // and must therefore advance contentVersionHash.
    while (bodyLines.length > 0 && bodyLines[0]!.trim().length === 0) bodyLines.shift();
    while (bodyLines.length > 0 && bodyLines.at(-1)!.trim().length === 0) bodyLines.pop();
    const text = bodyLines.join("\n");
    const legacyKey = `${normalize(section)}\n${normalize(title)}`;
    const occurrence = legacyOccurrences.get(legacyKey) ?? 0;
    legacyOccurrences.set(legacyKey, occurrence + 1);
    const entryId = marker?.[1]?.toLowerCase() ?? legacyEntryId(section, title, occurrence);
    entries.push({
      entryId,
      entryKey: entryId,
      contentVersionHash: contentVersionHash(text),
      identitySource: marker ? "explicit" : "legacy",
      section,
      title,
      body: text,
      ordinal: entries.length,
    });
    title = null;
    body = [];
  };

  for (const line of lines) {
    const fenceState = advanceMarkdownFence(line, fence);
    fence = fenceState.fence;
    if (fenceState.fenceLine) {
      if (title !== null) body.push(line);
      continue;
    }
    if (fence !== null) {
      if (title !== null) body.push(line);
      continue;
    }
    const sectionMatch = line.match(/^##\s+(.+?)\s*$/);
    if (sectionMatch) {
      flush();
      section = sectionMatch[1]!.trim();
      continue;
    }
    const titleMatch = line.match(/^###\s+(.+?)\s*$/);
    if (titleMatch) {
      flush();
      title = titleMatch[1]!.trim();
      continue;
    }
    if (title !== null) body.push(line);
  }
  flush();
  return entries;
}

function boundedFeedbackBoost(feedback: ProjectMemoryFeedbackSummary): number {
  // Logarithmic evidence: the 500th confirmation must not matter as much as the
  // first. Corrections and contradictions outweigh confirmations because stale
  // confidence is more dangerous than missing a small positive boost.
  // `applied` counts deliveries (src/projectMemoryTaskOutcome.ts). A delivery is not a success, so it adds weight only
  // alongside a confirmation; otherwise every delivery would rank the entry higher and deliver it again.
  const confirmed = Math.max(0, feedback.confirmed);
  const positive = Math.log2(1 + confirmed) * 3
    + Math.log2(1 + Math.min(Math.max(0, feedback.applied), confirmed)) * 1.2;
  const negative = Math.log2(1 + Math.max(0, feedback.corrected)) * 5
    + Math.log2(1 + Math.max(0, feedback.contradicted)) * 9;
  return Math.max(-24, Math.min(24, positive - negative));
}

/*
 * Ranking terms (2026-12-19). Ranking reads the query its own way and leaves queryTerms() alone, because the relatedness
 * counts above feed an outcome protocol whose thresholds a person confirmed.
 * Measured on queries written without seeing this code: "Is it OK to open a remote debugging port …" used to rank by
 * "is, it, to, on, the", and "실패해" or "워크트리를" never met "실패" or "워크트리".
 */
const RANKING_STOPWORDS = new Set((
  "a an and are as at be been but by can could did do does for from get gets go got had has have how if in into is it its "
  + "just me my of ok on one only or our out over should so some still than that the their them then there these "
  + "they this those to up us was we were what when where which while who why will with would you your any all "
  + "after before about also am "
  + "그냥 다시 아니면 어떻게 어떤 어디 어디에 어디서 언제 무엇 뭐가 뭐야 알려줘 알고 싶어 하는지 되는지 있는지 없는지 인지 하나 되나 있나 "
  + "없나 하려고 하려는데 했는데 하는데 되는데 해야 해도 되면 하면 이거 그거 저거 이걸 그걸 이게 그게 지금 이제 계속 자꾸 같은 같이 바로 "
  + "먼저 그리고 그런데 근데 해줘 있어 없어 있는 없는 하는 되는 된다 한다 대한 위한 여부 때문 때문에 아직 이미 모두 전부 조금 많이 정말 "
  + "진짜 혹시 우리 내가 나는 경우 정도 이런 그런 저런 해서"
).split(" "));
// The same word in both scripts, not synonyms: a Korean note answers an English question about the same thing.
const RANKING_ALIASES = new Map<string, string[]>();
for (const pair of (
  "browser=브라우저 port=포트 workroom=워크룸 login=로그인 email=이메일 code=코드 lyrics=가사 build=빌드 test=테스트 remote=원격 "
  + "account=계정 phone=휴대폰 iphone=아이폰 token=토큰 install=설치 delete=삭제 sync=동기화 backup=백업 restore=복원 conflict=충돌 "
  + "constraint=제약 server=서버 key=키 release=출시 deploy=배포 error=오류 update=업데이트 screen=화면 button=버튼 setting=설정 "
  + "permission=권한 worktree=워크트리 branch=브랜치 cache=캐시 app=앱 file=파일 folder=폴더 notification=알림 schedule=예약 "
  + "download=다운로드 upload=업로드 signing=서명 keychain=키체인 terminal=터미널 web=웹 default=기본 voice=음성 mac=맥 song=곡 "
  + "cloud=클라우드 debug=디버깅 debugging=디버깅 embedded=내장"
).split(" ")) {
  const [english, korean] = pair.split("=") as [string, string];
  RANKING_ALIASES.set(english, [...(RANKING_ALIASES.get(english) ?? []), korean]);
  RANKING_ALIASES.set(korean, [...(RANKING_ALIASES.get(korean) ?? []), english]);
}
const KOREAN_VERB_ENDING = /(?:하려는데|했는데도|했는데|하는데|했더니|하려고|하려면|하는지|했는지|되는지|됐는지|되는데|됐는데|합니다|됩니다|하면서|해야|해도|해서|하면|되면|하다|하고|하는|하기|하지|하게|한다|된다|했다|됐다|했던|되나|하나|돼|해|한|할|함|됨|된|될)$/;
const KOREAN_PARTICLE = /(?:으로부터|에서부터|이라고|이라는|에서는|에서도|에게서|으로는|으로도|까지|부터|에서|에게|으로|이나|이랑|하고|처럼|보다|마다|조차|밖에|한테|라고|라는|에는|에도|이라|이면|들은|들이|들을|은|는|이|가|을|를|의|에|도|로|와|과|만|랑|나)$/;

/** "설치하려는데" → "설치", "sdk는" → "sdk". A stem shorter than two letters says too little, so the word stays whole. */
function rankingStem(term: string): string {
  for (const ending of [KOREAN_VERB_ENDING, KOREAN_PARTICLE]) {
    const stem = term.replace(ending, "");
    if (stem !== term && stem.length >= 2) return stem;
  }
  return term;
}

function rankingTerms(query: string): string[] {
  const counts = (term: string) => term.length >= 2 && !GENERIC_TERMS.has(term) && !RANKING_STOPWORDS.has(term);
  const terms = normalize(query).split(/[\s,.;:!?()[\]{}"'`/\\|+=*&^%$#@~<>「」·—“”‘’]+/)
    .flatMap(term => {
      const mixed = term.match(/^([a-z0-9_.-]{2,})([가-힣]+)$/);
      return mixed ? [mixed[1]!, mixed[2]!] : [term];
    })
    .filter(counts).map(rankingStem).filter(counts);
  return Array.from(new Set(terms)).slice(0, 24);
}

/** Counts a term in text. An English word starts at a word boundary ("port" is not in "support"); a short one also ends at one ("port" is not "portal"). */
function rankingCounter(term: string): (text: string) => number {
  const patterns = [term, ...(RANKING_ALIASES.get(term) ?? [])].map(variant => {
    const literal = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(/^[a-z0-9]/.test(variant) ? `(?<![a-z0-9])${literal}${variant.length <= 4 ? "s?(?![a-z0-9])" : ""}` : literal, "g");
  });
  return text => patterns.reduce((sum, pattern) => sum + (text.match(pattern)?.length ?? 0), 0);
}

/** A memory this small is short enough to read; how rare a word is in it says little, so nothing is dropped. */
const RELEVANCE_FLOOR_MIN_ENTRIES = 20;
/** An entry matching less than this share of the best match is left out instead of filling the limit. */
const RELEVANCE_FLOOR = 0.5;
/** Unconfirmed notes and raw copies of a sync conflict repeat a settled entry; they follow it. */
const CONTESTED_WEIGHT = 0.6;
const RAW_CONFLICT_COPY = /^원격 변경 원문/;

export function recallProjectMemoryEntries(
  markdown: string,
  query: string,
  options: {
    limit?: number;
    feedback?: Record<string, ProjectMemoryFeedbackSummary>;
    entryFilter?: (entry: ProjectMemoryEntry) => boolean;
    searchText?: (entry: ProjectMemoryEntry) => string;
    /** Keep weak matches too. For reported corrections, where a missed one costs more than an extra one. */
    keepWeak?: boolean;
  } = {},
): ProjectMemoryRecallHit[] {
  const terms = rankingTerms(query);
  if (terms.length === 0) return [];
  const normalizedQuery = normalize(query);
  const limit = Math.max(1, Math.min(20, options.limit ?? 8));
  const entries = parseProjectMemoryEntries(markdown).map(entry => ({
    entry,
    title: normalize(entry.title),
    section: normalize(entry.section),
    body: normalize(entry.body + "\n" + (options.searchText?.(entry) ?? "")),
  }));
  const averageLength = Math.max(1, entries.reduce((sum, item) => sum + item.body.length, 0) / Math.max(1, entries.length));
  // BM25-style: a word few entries use says more than one they all use, and repeating a word adds less each time.
  const rarity = (documents: number) => Math.log(1 + (entries.length - documents + 0.5) / (documents + 0.5));
  const weighted = terms.map(term => {
    const count = rankingCounter(term);
    const found = entries.map(item => ({ title: count(item.title), section: count(item.section), body: count(item.body) }));
    const documents = found.filter(item => item.title || item.body).length;
    return { term, found, weight: documents ? Math.min(1, rarity(documents) / rarity(1)) : 1 };
  });

  const hits = entries.flatMap(({ entry, title, body }, index) => {
    if (options.entryFilter && !options.entryFilter(entry)) return [];
    const matchedTerms: string[] = [];
    let relevance = 0;
    for (const { term, found, weight } of weighted) {
      const at = found[index]!;
      if (!at.title && !at.section && !at.body) continue;
      matchedTerms.push(term);
      relevance += weight * ((at.title ? 14 : 0) + (at.section ? 4 : 0)
        + 6 * at.body * 2.2 / (at.body + 1.2 * (0.5 + 0.5 * body.length / averageLength)));
    }
    if (matchedTerms.length === 0) return [];
    const unsettled = CONTESTED_SECTION.test(entry.section);
    if (unsettled) relevance *= CONTESTED_WEIGHT;
    if (RAW_CONFLICT_COPY.test(entry.title)) relevance *= CONTESTED_WEIGHT;

    let score = relevance;
    if (title === normalizedQuery) score += 80;
    else if (title.includes(normalizedQuery) || normalizedQuery.includes(title)) score += 45;
    if (CONSTRAINT_SECTION.test(entry.section)) score += 2;
    const feedback = options.feedback?.[
      projectMemoryFeedbackScopeKey(entry.entryKey, entry.contentVersionHash)
    ] ?? EMPTY_FEEDBACK;
    const feedbackBoost = boundedFeedbackBoost(feedback);
    const promotionState = projectMemoryPromotionState(feedback);
    score += feedbackBoost;
    const caution = unsettled
      || CAUTION_TEXT.test(`${entry.title}\n${entry.body}`)
      || promotionState === "contested"
      || promotionState === "superseded";
    return [{ relevance, settledForFloor: !unsettled && !RAW_CONFLICT_COPY.test(entry.title)
      && promotionState !== "contested" && promotionState !== "superseded",
      hit: { ...entry, score, matchedTerms, feedback, feedbackBoost, promotionState, caution } }];
  });
  // A disputed copy may match more query words than the settled rule it disputes.
  // Let settled matches set the cutoff; only use disputed ones when there is no settled match.
  const settledHits = hits.filter(item => item.settledForFloor);
  const floorCandidates = settledHits.length ? settledHits : hits;
  // Feedback and title bonuses order the hits; only how well the text matches decides whether an entry is returned.
  const floor = options.keepWeak || entries.length < RELEVANCE_FLOOR_MIN_ENTRIES
    ? 0 : RELEVANCE_FLOOR * Math.max(0, ...floorCandidates.map(item => item.relevance));
  const ranked = hits.filter(item => item.relevance >= floor)
    .sort((a, b) => Number(b.settledForFloor) - Number(a.settledForFloor)
      || b.hit.score - a.hit.score || a.hit.ordinal - b.hit.ordinal);
  const selected = ranked.slice(0, limit);
  const bestSettled = ranked.find(item => item.settledForFloor);
  if (bestSettled && selected.length === limit && !selected.some(item => item.settledForFloor)) {
    // Preserve one slot for a relevant settled rule when disputed copies fill the page.
    selected[limit - 1] = bestSettled;
  }
  return selected.map(item => item.hit);
}

export function inspectProjectMemoryQuality(markdown: string): ProjectMemoryQualityReport {
  const entries = parseProjectMemoryEntries(markdown);
  const titleCounts = new Map<string, { title: string; count: number }>();
  for (const entry of entries) {
    const key = normalize(entry.title);
    const previous = titleCounts.get(key);
    titleCounts.set(key, { title: previous?.title ?? entry.title, count: (previous?.count ?? 0) + 1 });
  }
  const duplicateTitles = Array.from(titleCounts.values())
    .filter(item => item.count > 1)
    .map(item => item.title)
    .sort((a, b) => a.localeCompare(b));
  const emptyEntries = entries.filter(entry => entry.body.trim().length === 0).map(entry => entry.title);
  const oversizedEntries = entries
    .map(entry => ({ title: entry.title, bytes: Buffer.byteLength(entry.body, "utf8") }))
    .filter(entry => entry.bytes > 4_000)
    .sort((a, b) => b.bytes - a.bytes);
  const contestedEntries = entries.filter(entry => CONTESTED_SECTION.test(entry.section)).length;
  const deductions = duplicateTitles.length * 12 + emptyEntries.length * 8 + oversizedEntries.length * 10;
  return {
    score: Math.max(0, 100 - deductions),
    entryCount: entries.length,
    duplicateTitles,
    emptyEntries,
    oversizedEntries,
    contestedEntries,
  };
}

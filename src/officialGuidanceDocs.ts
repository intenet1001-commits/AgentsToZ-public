import type {ModelDocsProviderId} from './modelPromptingDocs';

/**
 * 「공식 문서 팔로업」: every official provider page whose guidance AgentsToZ code or instructions were written against,
 * with the content fingerprint of the copy that was reviewed. Browser-safe: no I/O here.
 *
 * One registry, three readers, so the follow-up cannot drift apart:
 *  - the app's watcher (src/modelDocsWatch.ts), only for `prompting` pages and only while 「프롬프트 자동 교정」 is on;
 *  - `bun run eval doctor` / `bun run eval run` (scripts/agentstoz-eval.ts), for `eval` and `judge-cli` pages;
 *  - the maintainer check `bun scripts/check-model-docs.ts`, for all of them.
 * A page whose fingerprint differs from `reviewedSha256` was edited after the review: a person reads it, updates the
 * code named in `consumers` if the guidance changed, and moves `reviewedSha256`/`reviewedAt` here.
 *
 * Only a sha256 ever leaves a fetched page — never its text — so a page cannot put words into an instruction file,
 * a report or the card. URLs are fixed here; a redirect to a host outside `hosts` is refused.
 */
export type OfficialGuidancePurpose='prompting'|'eval'|'judge-cli';
export interface OfficialGuidanceDoc{
  id:string;
  provider:ModelDocsProviderId;
  title:string;
  /** What a person opens. */
  url:string;
  /** What is fetched and fingerprinted: the provider's plain-markdown copy (stable byte for byte between reads). */
  watchUrl:string;
  hosts:readonly string[];
  purpose:OfficialGuidancePurpose;
  /** The day a person last read this page against the code below. */
  reviewedAt:string;
  /** officialGuidanceSha256 of the reviewed copy. */
  reviewedSha256:string;
  /** The code or instruction written against this page — what to re-read when it changes. */
  consumers:readonly string[];
}

export const OFFICIAL_GUIDANCE_DOCS:readonly OfficialGuidanceDoc[]=[
  {
    id:'anthropic-prompting',provider:'anthropic',title:'Anthropic prompt engineering',purpose:'prompting',
    url:'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview',
    watchUrl:'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview.md',
    hosts:['platform.claude.com','docs.claude.com','docs.anthropic.com'],
    reviewedAt:'2026-12-11',reviewedSha256:'02ecbe2ebe6d089527f2aaac0872aab71bddaf5d692050e4ccd64483c2a41b73',
    consumers:['src/promptClarityPolicy.ts'],
  },
  {
    id:'openai-prompting',provider:'openai',title:'OpenAI prompt engineering',purpose:'prompting',
    url:'https://developers.openai.com/api/docs/guides/prompt-engineering',
    watchUrl:'https://developers.openai.com/api/docs/guides/prompt-engineering.md',
    hosts:['developers.openai.com','platform.openai.com'],
    reviewedAt:'2026-12-11',reviewedSha256:'c0bc1dfb03ac76a18f125e76a1199130753603722328e746cd114e7e99e146c2',
    consumers:['src/promptClarityPolicy.ts'],
  },
  {
    id:'google-prompting',provider:'google',title:'Google prompting strategies',purpose:'prompting',
    url:'https://aistudio.google.com/docs/prompting-strategies',
    watchUrl:'https://aistudio.google.com/docs/prompting-strategies.md',
    hosts:['aistudio.google.com','ai.google.dev'],
    reviewedAt:'2026-12-11',reviewedSha256:'a3425fbae0144981ee7c64145938cff4afdf78327c5d9e1391d2392751f75ae6',
    consumers:['src/promptClarityPolicy.ts'],
  },
  {
    id:'anthropic-eval',provider:'anthropic',title:'Anthropic: define success criteria and build evaluations',purpose:'eval',
    url:'https://platform.claude.com/docs/en/test-and-evaluate/develop-tests',
    watchUrl:'https://platform.claude.com/docs/en/test-and-evaluate/develop-tests.md',
    hosts:['platform.claude.com','docs.claude.com','docs.anthropic.com'],
    reviewedAt:'2026-12-11',reviewedSha256:'d068637bc876f6fc1c7851f01586c3bf9bd9b0ece1d76a77bd5490ff076dbc19',
    consumers:['src/evalJudge.ts evalJudgePrompt·evalAgreement·selectEvalJudges','src/evalSuite.ts graders'],
  },
  {
    id:'claude-code-headless',provider:'anthropic',title:'Claude Code: run programmatically (headless)',purpose:'judge-cli',
    url:'https://code.claude.com/docs/en/headless',
    watchUrl:'https://code.claude.com/docs/en/headless.md',
    hosts:['code.claude.com','docs.claude.com'],
    reviewedAt:'2026-12-11',reviewedSha256:'94cf42c1c634dafd331faada62831a984ca64c195246d116a26f1940630d5bc5',
    consumers:['src/evalJudge.ts evalJudgeArgv(claude)·parseEvalJudgeOutput(claude)','EVAL_JUDGE_REQUIRED_FLAGS.claude'],
  },
  {
    id:'codex-noninteractive',provider:'openai',title:'Codex: non-interactive mode (codex exec)',purpose:'judge-cli',
    url:'https://learn.chatgpt.com/docs/non-interactive-mode',
    watchUrl:'https://learn.chatgpt.com/docs/non-interactive-mode.md',
    hosts:['learn.chatgpt.com','developers.openai.com'],
    reviewedAt:'2026-12-11',reviewedSha256:'abd065b7e93ac739c6f84d51ff0744a760ea5aadcf50c06d459a3800e20d1877',
    consumers:['src/evalJudge.ts evalJudgeArgv(codex)·parseEvalJudgeOutput(codex)','EVAL_JUDGE_REQUIRED_FLAGS.codex'],
  },
];

/** After this long without a review, `bun run eval` asks for one even when nothing was seen to change. */
export const OFFICIAL_GUIDANCE_REVIEW_MAX_AGE_DAYS=90;
export const OFFICIAL_GUIDANCE_PAGE_MAX_BYTES=4*1024*1024;
export const OFFICIAL_GUIDANCE_FETCH_TIMEOUT_MS=10_000;

/** Every host a registry link may point at (the card refuses any other link from the sidecar). */
export const OFFICIAL_GUIDANCE_HOSTS:ReadonlySet<string>=new Set(OFFICIAL_GUIDANCE_DOCS.flatMap(doc=>doc.hosts));

export function officialGuidanceDoc(id:unknown):OfficialGuidanceDoc|null{
  return OFFICIAL_GUIDANCE_DOCS.find(doc=>doc.id===id)??null;
}

export function officialGuidanceDocsFor(...purposes:OfficialGuidancePurpose[]):OfficialGuidanceDoc[]{
  return OFFICIAL_GUIDANCE_DOCS.filter(doc=>purposes.includes(doc.purpose));
}

export function isOfficialGuidanceHost(doc:OfficialGuidanceDoc,url:string):boolean{
  try{const parsed=new URL(url);return parsed.protocol==='https:'&&doc.hosts.includes(parsed.hostname);}catch{return false;}
}

/**
 * The text that is fingerprinted: line endings, a byte-order mark, trailing spaces and runs of blank lines do not
 * count as a change; every word does.
 */
export function normalizeOfficialGuidanceText(text:string):string{
  return text.replace(/^﻿/,'').replace(/\r\n?/g,'\n').split('\n').map(line=>line.replace(/[ \t]+$/,'')).join('\n').replace(/\n{3,}/g,'\n\n').trim();
}

export const isSha256=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);

/** Whole days between a registry date and now (NaN-safe: an unreadable date counts as overdue). */
export function officialGuidanceReviewAgeDays(reviewedAt:string,now=Date.now()):number{
  const at=Date.parse(`${reviewedAt}T00:00:00Z`);
  return Number.isNaN(at)?Number.POSITIVE_INFINITY:Math.max(0,Math.floor((now-at)/86_400_000));
}

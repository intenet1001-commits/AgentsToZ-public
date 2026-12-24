/**
 * The official model and prompting documents the 「프롬프트 자동 교정」 instructions point AI agents at, and the
 * rules for spotting a newly published model on those pages. Browser-safe: no I/O here.
 *
 * Two loops keep this current:
 *  - Runtime (each device, only while the person has the prompt-clarity switch on): src/modelDocsWatch.ts reads
 *    the three `watchUrl` pages at most once a day and records model ids it had not seen before.
 *  - Maintainer: `bun scripts/check-model-docs.ts` lists ids on the pages that `knownModels` does not name yet.
 *    When a provider ships a new model, add it to `knownModels`, re-check the URLs and move `REVIEWED_AT`.
 *
 * Only ids matching `pattern` ever leave a fetched page — never its prose — so a page cannot put words into a
 * person's global AI instructions. URLs are fixed here; a redirect to a host outside `hosts` is refused.
 */
export type ModelDocsProviderId='anthropic'|'openai'|'google';
export interface ModelDocsProvider{
  id:ModelDocsProviderId;
  name:string;
  /** Human-facing list of the provider's current models. */
  modelsUrl:string;
  /** The provider's official prompting guide. */
  promptingUrl:string;
  /** What the watcher fetches (a plain-text copy where the provider offers one). */
  watchUrl:string;
  /** Hosts a fetch may end on after redirects. */
  hosts:readonly string[];
  /** Current general-purpose text models as of MODEL_PROMPTING_DOCS_REVIEWED_AT, newest family first. */
  knownModels:readonly string[];
  /** A model id as the provider writes it. Global flag; matched case-sensitively. */
  pattern:RegExp;
}

export const MODEL_PROMPTING_DOCS_REVIEWED_AT='2026-12-10';

/** Ids for speech, images, live audio and the like are left out: the prompting guidance here is for text work. */
const NON_TEXT_PARTS=/-(?:tts|image|images|audio|live|transcribe|translate|realtime|embedding|embeddings|native|models|vision-only)(?:-|$)/;

export const MODEL_DOCS_PROVIDERS:readonly ModelDocsProvider[]=[
  {
    id:'anthropic',name:'Anthropic',
    modelsUrl:'https://platform.claude.com/docs/en/models/overview',
    promptingUrl:'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview',
    watchUrl:'https://platform.claude.com/docs/en/models/overview.md',
    hosts:['platform.claude.com','docs.claude.com','docs.anthropic.com'],
    knownModels:['claude-fable-5-2','claude-opus-5-5','claude-sonnet-5-5','claude-haiku-5-5'],
    pattern:/\bclaude-[a-z]+-\d+(?:-\d+)*(?:-\d{8})?\b/g,
  },
  {
    id:'openai',name:'OpenAI',
    modelsUrl:'https://developers.openai.com/api/docs/models',
    promptingUrl:'https://developers.openai.com/api/docs/guides/prompt-engineering',
    watchUrl:'https://developers.openai.com/api/docs/models',
    hosts:['developers.openai.com','platform.openai.com'],
    knownModels:['gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna'],
    pattern:/\bgpt-\d+(?:\.\d+)?(?:-[a-z0-9]+)*\b/g,
  },
  {
    id:'google',name:'Google',
    modelsUrl:'https://aistudio.google.com/docs/models',
    promptingUrl:'https://aistudio.google.com/docs/prompting-strategies',
    watchUrl:'https://aistudio.google.com/docs/models',
    hosts:['aistudio.google.com','ai.google.dev'],
    knownModels:['gemini-4-hydrogen','gemini-4-neon','gemini-4-carbon','gemini-4-argon','gemini-3.5-flash-lite'],
    pattern:/\bgemini-\d+(?:\.\d+)?(?:-[a-z0-9]+)*\b/g,
  },
];

export const MODEL_DOCS_ID_MAX=48,MODEL_DOCS_IDS_PER_PROVIDER_MAX=300;

export function modelDocsProvider(id:string):ModelDocsProvider|null{
  return MODEL_DOCS_PROVIDERS.find(provider=>provider.id===id)??null;
}

/** Whether a string is one id this provider could publish (the same rule the extractor uses). */
export function isModelDocsId(provider:ModelDocsProvider,value:unknown):value is string{
  if(typeof value!=='string'||value.length>MODEL_DOCS_ID_MAX||NON_TEXT_PARTS.test(value))return false;
  const pattern=new RegExp(`^(?:${provider.pattern.source.replace(/^\\b|\\b$/g,'')})$`);
  return pattern.test(value);
}

/**
 * The distinct text-model ids on a fetched page, in order of first appearance. An id followed by an image
 * extension is a picture's file name, not a mention.
 */
export function extractModelIds(provider:ModelDocsProvider,page:string):string[]{
  const found:string[]=[];
  for(const match of page.matchAll(new RegExp(provider.pattern.source,'g'))){
    const id=match[0],after=page.slice((match.index??0)+id.length,(match.index??0)+id.length+6);
    if(/^\.(?:png|webp|jpe?g|svg|gif)/i.test(after)||!isModelDocsId(provider,id)||found.includes(id))continue;
    found.push(id);
    if(found.length>=MODEL_DOCS_IDS_PER_PROVIDER_MAX)break;
  }
  return found;
}

/** Whether a URL a fetch ended on belongs to this provider. */
export function isModelDocsHost(provider:ModelDocsProvider,url:string):boolean{
  try{const parsed=new URL(url);return parsed.protocol==='https:'&&provider.hosts.includes(parsed.hostname);}catch{return false;}
}

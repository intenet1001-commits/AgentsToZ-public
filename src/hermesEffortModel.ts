import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {readLocalMetadataFile} from './localMetadataFile';
import {teamHermesEffortLevels} from './teamEffortCatalog';
import type {WorkroomEffortTier} from './workroomEffortPolicy';
import type {WorkroomModelSelection} from './workroomModelSelectionProtocol';

const HERMES_MODEL_CACHE_AGE_SECONDS=60*60;

/** Propose a sibling from the same provider and generation. The CLI still verifies the current provider and choice. */
export function automaticHermesWorkroomModel(model:string,tier:WorkroomEffortTier,env:Record<string,string|undefined>,now=Date.now()):WorkroomModelSelection|null {
  if(tier==='medium')return null;
  const anthropic=/^claude-(opus|sonnet)-(\d+(?:-\d+)?)$/.exec(model);
  const codex=/^(gpt-\d+\.\d+)-(sol|astra|terra|luna)(-900k)?$/.exec(model);
  if(!anthropic&&!codex)return null;
  const provider=anthropic?'anthropic':'openai-codex';
  const high=tier==='high';
  const codexFamily=codex?.[2]==='terra'||codex?.[2]==='luna';
  const sibling=anthropic?`claude-${high?'opus':'sonnet'}-${anthropic[2]}`
    :`${codex![1]}-${codexFamily?(high?'terra':'luna'):(high?'astra':'sol')}${codex![3]??''}`;
  if(sibling===model||!teamHermesEffortLevels(sibling,provider).includes(tier))return null;
  return hermesCatalogOffers(provider,[model,sibling],env,now)?{model:sibling,modelId:sibling,provider}:null;
}

/** A fresh local Hermes catalog is evidence that the current provider offers these exact IDs. */
export function hermesCatalogOffers(provider:string,models:readonly string[],env:Record<string,string|undefined>,now=Date.now()):boolean {
  const profile=env.HERMES_HOME||join(env.HOME||homedir(),'.hermes');
  if(!isAbsolute(profile))return false;
  const content=readLocalMetadataFile(join(profile,'provider_models_cache.json'),65536);
  if(!content)return false;
  try{
    const entry=JSON.parse(content)?.[provider];
    const age=now/1000-entry?.at;
    return !!entry&&typeof entry.at==='number'&&Number.isFinite(age)&&age>=0&&age<=HERMES_MODEL_CACHE_AGE_SECONDS
      &&typeof entry.fp==='string'&&/^[a-f0-9]{16}$/.test(entry.fp)
      &&Array.isArray(entry.models)&&models.every(model=>entry.models.includes(model));
  }catch{return false;}
}

/** Hermes TUI's display label for a model ID — ui-tui `shortModelLabel` (Hermes 0.22, appChrome.tsx), character for character. */
export function hermesModelStatusLabel(model:string):string {
  return model.split('/').pop()!.replace(/^claude[-_]/,'').replace(/^anthropic[-_]/,'')
    .replace(/[-_]/g,' ').replace(/\b(\d+)\s+(\d+)\b/g,'$1.$2').trim();
}

/**
 * The model ID behind a Hermes TUI status-bar label (src/workroomCliCommands.ts `hermesStatusBar`). The label drops the
 * vendor and the separators, so it is not reversible by itself: 「opus 5.5」 is both anthropic's 「claude-opus-5-5」 and
 * copilot's 「claude-opus-5.5」 in the same local catalog. First an ID on this screen with exactly that label (the TUI's
 * start banner row 「│  claude-opus-5-5 · Nous Research」, a `/status` row 「Model: claude-opus-5-5 (anthropic)」 — no other
 * row, since a transcript or a typed draft can quote any ID); then one in
 * Hermes's own provider catalog. Two candidates, or none, is null — never a guess. Reads one local file; no network.
 */
export function hermesModelIdFromStatusLabel(label:string,rows:readonly string[],env:Record<string,string|undefined>):string|null {
  const unique=(ids:Iterable<string>)=>{const set=new Set([...ids].filter(id=>hermesModelStatusLabel(id)===label));return set.size===1?[...set][0]!:set.size>1?false:null;};
  // Only the rows that name the session's model: a transcript or a typed draft can quote any ID.
  const shown=unique(rows.flatMap(row=>{
    const id=/^\s*│\s+([A-Za-z0-9][\w.:/-]*[A-Za-z0-9]) · \S/.exec(row)??/^\s*│?\s*Model:\s+([A-Za-z0-9][\w.:/-]*[A-Za-z0-9])\s+\([A-Za-z0-9._-]+\)/.exec(row);
    return id?[id[1]!]:[];
  }));
  if(shown!==null)return shown||null;
  const profile=env.HERMES_HOME||join(env.HOME||homedir(),'.hermes');
  if(!isAbsolute(profile))return null;
  const content=readLocalMetadataFile(join(profile,'provider_models_cache.json'),65536);
  if(!content)return null;
  try{
    const catalog=JSON.parse(content);
    const ids=Object.values(catalog??{}).flatMap((entry:any)=>Array.isArray(entry?.models)?entry.models.filter((id:unknown)=>typeof id==='string'):[]);
    return unique(ids)||null;
  }catch{return null;}
}

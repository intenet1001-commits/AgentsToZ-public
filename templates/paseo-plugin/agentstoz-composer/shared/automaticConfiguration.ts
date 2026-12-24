export const effortTiers=['low','medium','high'] as const;
export type EffortTier=typeof effortTiers[number];
export type Configuration={model:string;effort:string};

interface ThinkingOption {id:string;label:string}
interface Model {id:string;provider:string;label:string;aliases?:string[];isSelectable?:boolean;thinkingOptions?:ThinkingOption[]}
interface Catalogue {provider:string;models?:Model[];error?:string|null}

export function preferredPaseoSiblingId(provider:string,modelId:string,tier:EffortTier):string|undefined {
  if(tier==='medium')return undefined;
  if(provider==='codex'){
    const family=/^(gpt-\d+\.\d+)-(?:sol|astra)$/.exec(modelId)?.[1];
    if(family)return `${family}-${tier==='high'?'astra':'sol'}`;
  }
  if(provider==='claude'){
    const generation=/^claude-(?:opus|sonnet)-(\d+-\d+)$/.exec(modelId)?.[1];
    if(generation)return `claude-${tier==='high'?'opus':'sonnet'}-${generation}`;
  }
  return undefined;
}

/** The app and host choose from the same local provider catalogue and the same current settings. */
export function planPaseoConfiguration(tier:EffortTier,current:Configuration,catalog:Catalogue){
  if(catalog.error||!catalog.models||catalog.models.length>256)return null;
  const models=catalog.models.filter(model=>model.provider===catalog.provider&&model.isSelectable!==false);
  const unique=(id:string)=>{
    const matches=models.filter(model=>model.id===id||model.aliases?.includes(id));
    if(matches.length!==1||models.filter(model=>model.label===matches[0]?.label).length!==1)return null;
    return matches[0]!;
  };
  const before=unique(current.model);
  if(!before||!effortTiers.some(value=>value===current.effort)||!before.thinkingOptions?.some(option=>option.id===current.effort))return null;
  const effort=(model:Model):ThinkingOption|null=>{
    const matches=model.thinkingOptions?.filter(option=>option.id===tier)??[];
    if(matches.length!==1||model.thinkingOptions?.filter(option=>option.label===matches[0]?.label).length!==1)return null;
    return matches[0]!;
  };
  const sibling=preferredPaseoSiblingId(catalog.provider,before.id,tier);
  const wanted=sibling?unique(sibling):null;
  const model=wanted&&effort(wanted)?wanted:before;
  const thinking=effort(model);
  if(!thinking||model.id===before.id&&thinking.id===current.effort)return null;
  if([before.label,model.label,thinking.label].some(label=>!label||label.length>100||/[\p{Cc}\p{Cf}]/u.test(label)))return null;
  return {tier,previous:current,before,model,thinking};
}

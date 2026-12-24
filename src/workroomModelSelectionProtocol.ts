export interface WorkroomModelSelection {
  /** Native provider model ID plus its exact visible model label. */
  modelId: string;
  model: string;
  provider?: string;
}

export function parseWorkroomModelSelection(value:unknown):WorkroomModelSelection|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const choice=value as Record<string,unknown>;
  if (Object.keys(choice).some(key=>!['model','modelId','provider'].includes(key))
    ||typeof choice.model!=='string'||choice.model.trim()!==choice.model||!choice.model||choice.model.length>100||/[\p{Cc}\p{Cf}]/u.test(choice.model)
    ||typeof choice.modelId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(choice.modelId)
    ||choice.provider!==undefined&&(typeof choice.provider!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(choice.provider)))return null;
  return {model:choice.model,modelId:choice.modelId,...(typeof choice.provider==='string'?{provider:choice.provider}:{})};
}

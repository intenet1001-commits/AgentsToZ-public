/**
 * Invisible direction marks some apps wrap around what they show: Calculator's display reads 「\u200e1\u200e0」 for 10
 * (LRM/RLM, the embeddings and overrides U+202A–U+202E, the isolates U+2066–U+2069). They are not on screen, so a
 * `find` for 「10」 must match it and an AI must never see them as part of the text (2026-12-20 cross-agent run).
 */
export const SCREEN_BIDI_MARKS=/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const withoutBidiMarks=(text:string)=>text.replace(SCREEN_BIDI_MARKS,'');
export const hasBidiMarks=(text:string)=>/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text);

/**
 * One elements line as an AI reads it: `name` and `value` without the marks. When a mark was taken out, the exact text
 * stays beside it under `raw` (only the fields that changed), so nothing the app said is lost.
 */
export function screenLine<T extends Record<string,unknown>>(line:T):T{
  const raw:Record<string,string>={};
  const out:Record<string,unknown>={...line};
  for(const key of ['name','value'] as const){
    const text=line[key];
    if(typeof text==='string'&&hasBidiMarks(text)){raw[key]=text;out[key]=withoutBidiMarks(text);}
  }
  return (Object.keys(raw).length?{...out,raw}:out) as T;
}

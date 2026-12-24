import { createHash } from 'node:crypto';
import { lstatSync, readSync, realpathSync } from 'node:fs';
import { withLocalRegularFile } from './localMetadataFile';
import { saveToken } from './memorySaveContract';

const MAX_TAIL_BYTES = 1024 * 1024;
const record = (value: unknown): Record<string, unknown> | null =>
  !!value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const boundedText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.length && value.length <= max && value.trim() === value && !/[\p{Cc}\p{Cf}]/u.test(value);

export interface OrcaClaudeQuestion {
  toolId: string;
  question: string;
  options: string[];
  answer: string | null;
}

/** Read only Claude's own interactive question and its typed result. A
 * terminal message that merely looks like a prompt cannot authorize a key. */
export function readOrcaClaudeQuestion(path: string, sessionId: string, cwd: string): OrcaClaudeQuestion | null {
  try {
    if (realpathSync(path)!==path) return null;
    return withLocalRegularFile(path,(fd,before)=>{
      if (before.nlink!==1||!before.size) return null;
      const start=Math.max(0,before.size-MAX_TAIL_BYTES),bytes=Buffer.alloc(before.size-start);
      let offset=0;
      while(offset<bytes.length){
        const read=readSync(fd,bytes,offset,bytes.length-offset,start+offset);
        if(!read)return null;
        offset+=read;
      }
      if(bytes.at(-1)!==10)return null;
      const after=lstatSync(path);
      if(after.dev!==before.dev||after.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)return null;
      const tail=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(start?bytes.indexOf(10)+1:0,-1));
      let current:OrcaClaudeQuestion|null=null;
      for(const line of tail.split('\n')){
        const row=record(JSON.parse(line)),message=record(row?.message);
        const content=message?.content;
        if(!row||row.sessionId!==sessionId||row.cwd!==cwd||row.isSidechain===true)continue;
        if(row.type==='user'&&!row.isMeta&&typeof content==='string')current=null;
        if(!Array.isArray(content))continue;
        if(row.type==='assistant'&&message?.role==='assistant'){
          const tools=content.map(record).filter(block=>block?.type==='tool_use');
          if(!tools.length)continue;
          current=null;
          const tool=tools.length===1?tools[0]:null;
          const questions=record(tool?.input)?.questions;
          if(tool?.name!=='AskUserQuestion'||!saveToken(tool.id)||!Array.isArray(questions)||questions.length!==1)continue;
          const item=record(questions[0]),question=item?.question,options=item?.options;
          if(item?.multiSelect!==false||item.isSecret===true||!boundedText(question,320)||!Array.isArray(options)
            ||options.length<2||options.length>4)continue;
          const labels=options.map(option=>record(option)?.label);
          if(!labels.every(label=>boundedText(label,64))||new Set(labels).size!==labels.length)continue;
          current={toolId:tool.id,question,options:labels,answer:null};
        }
        if(row.type==='user'&&message?.role==='user'&&current&&content.some(value=>{
          const block=record(value);
          return block?.type==='tool_result'&&block.tool_use_id===current?.toolId;
        })){
          const answers=record(record(row.toolUseResult)?.answers),answer=answers&&Object.hasOwn(answers,current.question)?answers[current.question]:null;
          if(typeof answer!=='string'||!current.options.includes(answer))current=null;
          else current.answer=answer;
        }
      }
      return current;
    });
  }catch{return null;}
}

export function orcaClaudeQuestionScreen(question:OrcaClaudeQuestion,rows:readonly string[],sessionId:string):string|null {
  if(question.answer!==null)return null;
  const tail=rows.slice(-40).map(row=>row.trim());
  if(tail.at(-1)!=='Enter to select · ↑/↓ to navigate · Esc to cancel')return null;
  const indexed=tail.flatMap((row,position)=>{
    const match=/^(?:❯\s+)?([1-9])\. (.+)$/.exec(row);
    return match?[{position,number:Number(match[1]),label:match[2]}]:[];
  });
  const options=indexed.slice(-question.options.length-2);
  if(options.length!==question.options.length+2
    ||question.options.some((label,index)=>options[index]?.number!==index+1||options[index]?.label!==label)
    ||options.at(-2)?.label!=='Type something.'||options.at(-1)?.label!=='Chat about this')return null;
  const first=options[0]!.position,before=tail.slice(0,first);
  const matches=before.some((_,index)=>before.slice(index).join(' ').replace(/\s+/g,' ')===question.question.replace(/\s+/g,' '));
  if(!matches)return null;
  return createHash('sha256').update(JSON.stringify([sessionId,question.toolId,question.question,options.map(option=>tail[option.position])])).digest('hex');
}

export function orcaClaudeQuestionRef(question:OrcaClaudeQuestion,sessionId:string):string{
  return createHash('sha256').update(JSON.stringify([sessionId,question.toolId,question.question,question.options])).digest('hex');
}

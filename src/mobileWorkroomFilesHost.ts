import {createHmac,randomBytes} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync,type Stats} from 'node:fs';
import type {MobileWorkspaceRequest} from './mobileWorkspaceProtocol';
import {isMobileFileAction,mobileFileLabel,MOBILE_FILE_LIST_LIMIT,MOBILE_FILE_TEXT_BYTES,MOBILE_FILES_UNAVAILABLE,MOBILE_FILES_CHECKOUT,type MobileFileContent,type MobileFileResult,type MobileFileRow,type MobileFileState} from './mobileWorkroomFilesProtocol';
import {withoutDatalessMaterialization} from './localMetadataFile';
import {withMobileWorkroomGit} from './projectStateBundleSources';
import {containsHighConfidenceWhatISaidSecret,redactWhatISaidForFeed} from './whatISaidRedaction';

const SOURCE_LIMIT=32*1024;
const decoder=new TextDecoder('utf-8',{fatal:true});
const sensitive=/(?:^|[._ -])(?:secret(?:s)?|credentials?|passwords?|private[-_ ]?keys?|service[-_ ]?account|access[-_ ]?tokens?)(?:$|[._ -])/i;
const sourceExt=/\.(?:[cm]?[jt]sx?|swift|rs|py|rb|go|java|kt|c|cc|cpp|h|hpp|cs|vue|svelte|css|scss|html|md|mdx|txt|sql|sh|zsh|fish)$/i;
const sourceConfig=/^(?:package\.json|tsconfig(?:\.[a-z0-9_-]+)?\.json|Cargo\.toml|pyproject\.toml|go\.mod|Makefile|Dockerfile)$/i;
const confidential=/^(?:node_modules|vendor|dist|build|logs?|artifacts?|auth|memory|id_(?:rsa|ed25519)|package-lock\.json|bun\.lock|pnpm-lock\.yaml|yarn\.lock)$/i;
function visiblePath(path:string){
  if(!mobileFileLabel(path)||path.split('/').length>16||containsHighConfidenceWhatISaidSecret(path))return false;
  const parts=path.split('/');
  if(parts.some(part=>part.startsWith('.')||sensitive.test(part)||confidential.test(part)))return false;
  const name=parts.at(-1)!;
  return sourceExt.test(name)||sourceConfig.test(name)||/^(?:LICENSE|README)$/i.test(name);
}
const digestPattern=/^[a-f0-9]{40}$/;
const cleanMode=/^100(?:644|755)$/;
interface GitTreeRow {mode:string;object:string}
interface GitChange {staged:MobileFileState;worktree:MobileFileState;before?:string;head:GitTreeRow;index:GitTreeRow}
const marks:Record<string,MobileFileState>={'.':'unchanged',M:'modified',A:'added',D:'deleted',R:'renamed',C:'renamed',U:'conflict',T:'type-changed'};
function treeRows(bytes:Buffer,head=false){
  const rows=new Map<string,GitTreeRow>();
  for(const line of decoder.decode(bytes).split('\0')){
    const tab=line.indexOf('\t');if(tab<0)continue;
    const [mode,second,third]=line.slice(0,tab).split(' '),name=line.slice(tab+1);
    const object=head?third:second;
    if(mode&&object&&digestPattern.test(object)&&cleanMode.test(mode)&&(head?second==='blob':third==='0')&&visiblePath(name))rows.set(name,{mode,object});
  }
  return rows;
}
function changes(bytes:Buffer){
  const lines=decoder.decode(bytes).split('\0'),entries=new Map<string,GitChange>();
  for(let i=0;i<lines.length;i++){
    const line=lines[i]!,renamed=line.startsWith('2 '),conflict=line.startsWith('u ');
    if(!renamed&&!conflict&&!line.startsWith('1 '))continue;
    const parts=line.split(' '),state=parts[1]??'';
    const path=parts.slice(renamed?9:conflict?10:8).join(' '),old=renamed?lines[++i]:undefined;
    const modeHead=parts[3]??'',modeIndex=parts[4]??'',modeWork=parts[conflict?6:5]??'';
    if((renamed&&(!old||!visiblePath(old)))||!visiblePath(path)||![modeHead,modeIndex,modeWork].every(mode=>mode==='000000'||cleanMode.test(mode)))continue;
    const staged=conflict?'conflict':marks[state[0]??''],worktree=conflict?'conflict':marks[state[1]??''];
    if(!staged||!worktree)continue;
    entries.set(path,{staged,worktree,...(old?{before:old}:{}),head:{mode:modeHead,object:parts[6]??''},index:{mode:modeIndex,object:parts[7]??''}});
  }
  return entries;
}

const matches=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.ctimeMs===b.ctimeMs&&a.mtimeMs===b.mtimeMs&&a.size===b.size;
function rootIdentity(root:string){
  const stat=lstatSync(root);
  if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(root)!==root)throw Error(MOBILE_FILES_UNAVAILABLE);
  return {dev:stat.dev,ino:stat.ino};
}
type OpenAt=(directory:number,name:Uint8Array,flags:number)=>number;
let nativeOpenAt:{symbols:{openat:OpenAt}}|undefined;
function openAt(directory:number,name:string,flags:number):number{
  if(process.platform==='linux')return openSync(`/proc/self/fd/${directory}/${name}`,flags);
  if(process.platform!=='darwin')throw Error(MOBILE_FILES_UNAVAILABLE);
  if(!nativeOpenAt){
    const {dlopen,FFIType}=require('bun:ffi') as typeof import('bun:ffi');
    nativeOpenAt=dlopen('/usr/lib/libSystem.B.dylib',{openat:{args:[FFIType.i32,FFIType.ptr,FFIType.i32],returns:FFIType.i32}}) as unknown as typeof nativeOpenAt;
  }
  if(!nativeOpenAt)throw Error(MOBILE_FILES_UNAVAILABLE);
  // O_CLOEXEC on Darwin. Every component is opened relative to its already-pinned parent descriptor.
  const opened=nativeOpenAt.symbols.openat(directory,Buffer.from(name+'\0'),flags|0x01000000);
  if(opened<0)throw Error(MOBILE_FILES_UNAVAILABLE);
  return opened;
}
function guardedBytes(root:string,path:string,identity:{dev:number;ino:number}):Buffer|null{
  return withoutDatalessMaterialization(()=>{
    const directory=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    const ordinary=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
    const descriptors:number[]=[];
    const walk=()=>{
      const rootFd=openSync(root,directory);descriptors.push(rootFd);
      const stat=fstatSync(rootFd);
      if(stat.dev!==identity.dev||stat.ino!==identity.ino)throw Error(MOBILE_FILES_UNAVAILABLE);
      let fd=rootFd;
      const parts=path.split('/');
      for(const [index,part] of parts.entries()){fd=openAt(fd,part,index===parts.length-1?ordinary:directory);descriptors.push(fd);}
      return fd;
    };
    try{
      const fd=walk(),before=fstatSync(fd);
      if(!before.isFile()||before.nlink!==1||before.size>SOURCE_LIMIT)return null;
      const bytes=Buffer.alloc(before.size+1);
      let total=0;
      while(total<bytes.length){const got=readSync(fd,bytes,total,bytes.length-total,total);if(!got)break;total+=got;}
      const after=fstatSync(fd),current=fstatSync(walk());
      return total===before.size&&matches(before,after)&&matches(before,current)?bytes.subarray(0,total):null;
    }catch{return null;}
    finally{for(const fd of descriptors.reverse())closeSync(fd);}
  });
}

const literalCredential=/(?:password|passwd|passphrase|client[_-]?secret|api[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|authorization|service[_-]?role|secret|token)\s*["']?\s*[:=]\s*["'`][^"'`\r\n]{2,}/i;
function sourceText(bytes:Buffer|null):string|null{
  if(!bytes)return null;
  if(bytes.includes(0))return null;
  let text:string;
  try{text=decoder.decode(bytes);}catch{return null;}
  if(containsHighConfidenceWhatISaidSecret(text)||literalCredential.test(text))return null;
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/gu,'').replace(/\r\n?/g,'\n');
}
function projectContent(label:string,text:string|null):MobileFileContent {
  if(text===null)return {label,state:'withheld',text:'',truncated:false};
  const projected=redactWhatISaidForFeed(text,MOBILE_FILE_TEXT_BYTES);
  if(projected.withheld)return {label,state:'withheld',text:'',truncated:false};
  // The workspace also caps the escaped JSON bytes (quotes, backslashes and newlines expand).
  const chars=[...(projected.text??'')];
  let end=chars.length;
  while(end>0&&Buffer.byteLength(JSON.stringify(chars.slice(0,end).join('')))>6500)end=Math.floor(end*.9);
  return {label,state:'ready',text:chars.slice(0,end).join(''),truncated:projected.truncated||end<chars.length};
}
/** Bounded line diff with shared context. Whole-file projections are credential-checked before clipping. */
function diffText(from:string,to:string):string {
  if(from===to)return '';
  const old=from.split('\n'),next=to.split('\n');
  let prefix=0,suffix=0;
  while(prefix<old.length&&prefix<next.length&&old[prefix]===next[prefix])prefix++;
  while(suffix<old.length-prefix&&suffix<next.length-prefix&&old[old.length-1-suffix]===next[next.length-1-suffix])suffix++;
  const start=Math.max(0,prefix-3),oldEnd=old.length-suffix,newEnd=next.length-suffix;
  const before=old.slice(start,prefix).map(line=>' '+line),after=old.slice(oldEnd,oldEnd+Math.min(suffix,3)).map(line=>' '+line);
  return [`@@ -${start+1},${oldEnd-start+after.length} +${start+1},${newEnd-start+after.length} @@`,...before,
    ...old.slice(prefix,oldEnd).map(line=>'-'+line),...next.slice(prefix,newEnd).map(line=>'+'+line),...after].join('\n');
}

export function createMobileWorkroomFilesReader(resolveTarget:(targetId:string)=>Promise<{cwd:string;revalidate?:()=>Promise<unknown>}>) {
  const secret=randomBytes(32);
  let reading=false;
  return async(request:MobileWorkspaceRequest,targetId:string,owner:string,allowed:()=>boolean):Promise<MobileFileResult>=>{
    const action=request.workspace.action;
    if(!isMobileFileAction(action)||!allowed()||!['darwin','linux'].includes(process.platform))throw Error(MOBILE_FILES_UNAVAILABLE);
    if(reading)throw Error('Mac이 다른 파일·변경을 읽고 있습니다. 잠시 후 다시 확인하세요.');
    reading=true;
    try{
      const target=await resolveTarget(targetId);await target.revalidate?.();
      const root=realpathSync(target.cwd),identity=rootIdentity(root);
      const fileId=(path:string)=>createHmac('sha256',secret).update(JSON.stringify([owner,targetId,root,identity.dev,identity.ino,path])).digest('hex');
      const search=request.workspace.query?.toLowerCase();
      const matchesSearch=(name:string)=>!search||name.toLowerCase().includes(search);
      const result=await withMobileWorkroomGit(root,AbortSignal.timeout(3800),async git=>{
        const index=treeRows(await git.snapshot('mobileFiles'));
        if(action==='files.list'){
          const found=[...index.keys()].filter(matchesSearch);
          const entries=found.slice(0,MOBILE_FILE_LIST_LIMIT).map(label=>({id:fileId(label),label,staged:'unchanged' as const,worktree:'unchanged' as const}));
          return {entries,more:found.length>entries.length};
        }
        if(!allowed())throw Error(MOBILE_FILES_UNAVAILABLE);
        if(action==='files.read'){
          const label=[...index.keys()].find(label=>fileId(label)===request.workspace.fileId);
          if(!label)throw Error(MOBILE_FILES_UNAVAILABLE);
          return {content:projectContent(label,sourceText(guardedBytes(root,label,identity)))};
        }
        const tracked=changes(await git.snapshot('mobileChanges'));
        // A deleted tracked entry can be absent from the index. Verify its old path/mode in the same isolated HEAD.
        const head=treeRows(await git.snapshot('mobileHead'),true);
        for(const [label,change] of tracked){
          const old=head.get(change.staged==='renamed'?change.before??label:label);
          const current=index.get(change.worktree==='renamed'?change.before??label:label);
          if(!old&&!current||old&&change.head.object!==old.object&&change.staged!=='conflict'||current&&change.index.object!==current.object&&change.staged!=='conflict')tracked.delete(label);
        }
        if(action==='changes.list'){
          const entries:MobileFileRow[]=[];let wire=0,more=false;
          for(const [label,change] of tracked){
            if(!matchesSearch(label)&&!(change.before&&matchesSearch(change.before)))continue;
            const row={id:fileId(label),label,staged:change.staged,worktree:change.worktree,...(change.before?{before:change.before}:{})};
            wire+=Buffer.byteLength(JSON.stringify(row));
            if(entries.length>=MOBILE_FILE_LIST_LIMIT||wire>7500){more=true;break;}
            entries.push(row);
          }
          return {entries,more};
        }
        const picked=[...tracked].find(([label])=>fileId(label)===request.workspace.fileId);
        if(!picked)throw Error(MOBILE_FILES_UNAVAILABLE);
        const [label,change]=picked,lane=request.workspace.fileLane;
        const laneState=lane==='index'?change.staged:change.worktree;
        if(laneState==='unchanged'||laneState==='conflict'||laneState==='type-changed')return {content:{label,state:'withheld',text:'',truncated:false}} as const;
        const readBlob=async(item:GitTreeRow)=>item.mode==='000000'?'':digestPattern.test(item.object)?sourceText(await git.blob(item.object,SOURCE_LIMIT)):null;
        const from=await readBlob(lane==='index'?change.head:change.index);
        if(!allowed())throw Error(MOBILE_FILES_UNAVAILABLE);
        const to=lane==='index'?await readBlob(change.index):laneState==='deleted'?'':sourceText(guardedBytes(root,label,identity));
        return {content:projectContent(label,from===null||to===null?null:diffText(from,to))};
      });
      await target.revalidate?.();
      const current=rootIdentity(root);
      if(!allowed()||current.dev!==identity.dev||current.ino!==identity.ino||realpathSync(target.cwd)!==root)throw Error(MOBILE_FILES_UNAVAILABLE);
      return result;
    }catch{throw Error(MOBILE_FILES_CHECKOUT);}
    finally{reading=false;}
  };
}

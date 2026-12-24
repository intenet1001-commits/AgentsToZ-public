/** Browser and host share the same closed, path-free request and response shapes. */
export const MOBILE_FILE_ACTIONS = ['files.list','files.read','changes.list','changes.read'] as const;
export type MobileFileAction = typeof MOBILE_FILE_ACTIONS[number];
export const MOBILE_FILE_LIST_LIMIT = 24;
export const MOBILE_FILE_TEXT_BYTES = 4000;
export const MOBILE_FILES_UNAVAILABLE = '연결한 Mac에서 워크룸 파일·변경을 볼 수 없습니다.';
export const MOBILE_FILES_CHECKOUT = '등록한 Git 프로젝트의 파일·변경을 확인하지 못했습니다.';
export const MOBILE_FILES_COMMUNITY_REFUSAL = '파일·변경은 휴대폰이 직접 연결한 Mac에서만 볼 수 있습니다.';
export const MOBILE_FILES_PERMISSION = 'Mac에서 이 기기와 프로젝트의 ‘워크룸 파일·변경 보기’ 권한을 허용하세요.';
export const MOBILE_FILE_STATES = ['unchanged','added','modified','deleted','renamed','conflict','type-changed'] as const;
export type MobileFileState = typeof MOBILE_FILE_STATES[number];
export type MobileFileLane = 'index'|'worktree';
export interface MobileFileRow { id:string; label:string; staged:MobileFileState; worktree:MobileFileState; before?:string }
export interface MobileFileContent { label:string; state:'ready'|'withheld'|'missing'; text:string; truncated:boolean }
export type MobileFileResult = { entries:MobileFileRow[]; more:boolean } | { content:MobileFileContent };
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v:Record<string,unknown>,names:string[])=>Object.keys(v).length===names.length&&names.every(k=>Object.hasOwn(v,k));
const utf8=new TextEncoder();
const controls=/[\p{Cc}\p{Cf}\p{Cs}]/u;
export function isMobileFileAction(value:unknown):value is MobileFileAction {
  return (MOBILE_FILE_ACTIONS as readonly unknown[]).includes(value);
}
export function mobileFileId(value:unknown):value is string {
  return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
}
export function mobileFileLabel(value:unknown):value is string {
  return typeof value==='string'&&!!value&&utf8.encode(value).length<=160&&!controls.test(value)&&!value.startsWith('/')
    &&!value.includes('\\')&&!value.includes(':')&&value.split('/').every(p=>p!==''&&!p.startsWith('.'));
}
export function mobileFileLane(value:unknown):value is MobileFileLane {return value==='index'||value==='worktree';}
export function mobileFileSearch(value:unknown):value is string {
  return typeof value==='string'&&value.trim()===value&&value.length>0&&utf8.encode(value).length<=120&&!controls.test(value);
}
export function normalizeMobileFileResult(action:MobileFileAction,value:unknown):MobileFileResult {
  const fail=():never=>{throw Error('워크룸 파일·변경 응답 형식이 올바르지 않습니다.');};
  if(!record(value))return fail();
  if(action==='files.list'||action==='changes.list'){
    if(!keys(value,['entries','more'])||typeof value.more!=='boolean'||!Array.isArray(value.entries)||value.entries.length>MOBILE_FILE_LIST_LIMIT)return fail();
    const entries:MobileFileRow[]=[],ids=new Set<string>();
    for(const v of value.entries){
      if(!record(v)||!keys(v,Object.hasOwn(v,'before')?['id','label','staged','worktree','before']:['id','label','staged','worktree'])
        ||!mobileFileId(v.id)||ids.has(v.id)||!mobileFileLabel(v.label)
        ||!(MOBILE_FILE_STATES as readonly unknown[]).includes(v.staged)||!(MOBILE_FILE_STATES as readonly unknown[]).includes(v.worktree)
        ||(Object.hasOwn(v,'before')&&(!mobileFileLabel(v.before)||v.staged!=='renamed'&&v.worktree!=='renamed'))
        ||(action==='changes.list'&&v.staged==='unchanged'&&v.worktree==='unchanged'))return fail();
      ids.add(v.id); entries.push({id:v.id,label:v.label,staged:v.staged as MobileFileState,worktree:v.worktree as MobileFileState,...(typeof v.before==='string'?{before:v.before}:{})});
    }
    return {entries,more:value.more};
  }
  const c=value.content;
  if(!keys(value,['content'])||!record(c)||!keys(c,['label','state','text','truncated'])||!mobileFileLabel(c.label)
    ||(c.state!=='ready'&&c.state!=='withheld'&&c.state!=='missing')||typeof c.text!=='string'||utf8.encode(c.text).length>MOBILE_FILE_TEXT_BYTES
    ||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(c.text)
    ||typeof c.truncated!=='boolean'||(c.state!=='ready'&&(c.text!==''||c.truncated)))return fail();
  return {content:{label:c.label,state:c.state,text:c.text,truncated:c.truncated}};
}

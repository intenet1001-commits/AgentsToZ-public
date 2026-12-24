import {afterEach, expect, test} from 'bun:test';
import {confirmAction} from '../src/confirmAction';

const original=Object.getOwnPropertyDescriptor(globalThis,'window');
afterEach(()=>{if(original)Object.defineProperty(globalThis,'window',original);else Reflect.deleteProperty(globalThis,'window');});
const prompt=(confirm:()=>unknown)=>Object.defineProperty(globalThis,'window',{configurable:true,value:{confirm}});

test('both browser booleans and native promises require an explicit true response',async()=>{
 for(const value of [true,false,undefined,null,'true',1,{}]){
  prompt(()=>value);expect(await confirmAction('change')).toBe(value===true);
  prompt(()=>Promise.resolve(value));expect(await confirmAction('change')).toBe(value===true);
 }
});

test('pending native confirmation blocks concurrent prompts and resolves only after the reply',async()=>{
 let reply!:(value:boolean)=>void,calls=0,settled=false;
 prompt(()=>{calls++;return new Promise<boolean>(resolve=>{reply=resolve;});});
 const first=confirmAction('restart').then(value=>{settled=true;return value;});
 await Promise.resolve();expect(settled).toBe(false);
 expect(await confirmAction('delete')).toBe(false);expect(calls).toBe(1);
 reply(false);expect(await first).toBe(false);
 prompt(()=>true);expect(await confirmAction('next action')).toBe(true);
});

test('missing or failing dialog never authorizes a change and does not leave the prompt locked',async()=>{
 Reflect.deleteProperty(globalThis,'window');expect(await confirmAction('missing')).toBe(false);
 prompt(()=>{throw Error('native bridge unavailable');});expect(await confirmAction('throw')).toBe(false);
 prompt(()=>Promise.reject(Error('native dialog failed')));expect(await confirmAction('reject')).toBe(false);
 prompt(()=>true);expect(await confirmAction('retry')).toBe(true);
});

// Q2 (2026-12-12): in the app the dialog plugin's own command carries button words; a window without the confirm
// permission falls back to window.confirm. `__TAURI_INTERNALS__` stands in for the native bridge.
const nativeWindow=(invoke:(cmd:string,args:Record<string,unknown>)=>unknown,confirm:()=>unknown=()=>{throw Error('window.confirm must not run');})=>
 Object.defineProperty(globalThis,'window',{configurable:true,value:{confirm,__TAURI_INTERNALS__:{invoke:(cmd:string,args:Record<string,unknown>)=>Promise.resolve().then(()=>invoke(cmd,args))}}});
const originalStorage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
afterEach(()=>{if(originalStorage)Object.defineProperty(globalThis,'localStorage',originalStorage);else Reflect.deleteProperty(globalThis,'localStorage');});

test('the app dialog gets a verb on the confirming button and Korean defaults, never English OK / Cancel',async()=>{
 const seen:Record<string,unknown>[]=[];
 nativeWindow((cmd,args)=>{expect(cmd).toBe('plugin:dialog|confirm');seen.push(args);return true;});
 expect(await confirmAction('「프로젝트 · Claude」 세션을 끝내고 다시 엽니다.',{ok:'다시 시작'})).toBe(true);
 expect(await confirmAction('지울까요?',{ok:'지우기',danger:true})).toBe(true);
 expect(await confirmAction('계속할까요?')).toBe(true);
 expect(seen.map(a=>[a.okButtonLabel,a.cancelButtonLabel,a.kind])).toEqual([['다시 시작','취소',undefined],['지우기','취소','warning'],['확인','취소',undefined]]);
 expect(seen[0]!.message).toBe('「프로젝트 · Claude」 세션을 끝내고 다시 엽니다.');
});

test('default button words follow the app language in all seven languages',async()=>{
 const {CONFIRM_ACTION_DEFAULT_LABELS}=await import('../src/confirmAction');
 const {APP_LANGUAGES}=await import('../src/i18n');
 expect(Object.keys(CONFIRM_ACTION_DEFAULT_LABELS).sort()).toEqual(APP_LANGUAGES.map(l=>l.id).sort());
 for(const {id} of APP_LANGUAGES){
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>id}});
  let args:Record<string,unknown>={};nativeWindow((_cmd,a)=>{args=a;return false;});
  expect(await confirmAction('?')).toBe(false);
  expect([args.okButtonLabel,args.cancelButtonLabel]).toEqual([CONFIRM_ACTION_DEFAULT_LABELS[id].ok,CONFIRM_ACTION_DEFAULT_LABELS[id].cancel]);
 }
});

test('a window without the confirm permission falls back to window.confirm; any other native failure authorizes nothing',async()=>{
 let fallback=0;
 nativeWindow(()=>{throw Error('dialog.confirm not allowed. Permissions associated with this command: dialog:allow-confirm');},()=>{fallback++;return true;});
 expect(await confirmAction('bots window')).toBe(true);expect(fallback).toBe(1);
 nativeWindow(()=>{throw Error('plugin dialog not found');},()=>{fallback++;return false;});
 expect(await confirmAction('no plugin')).toBe(false);expect(fallback).toBe(2);
 nativeWindow(()=>{throw Error('command not allowed on any window/webview/URL context');},()=>{fallback++;return true;});
 expect(await confirmAction('release ACL denial')).toBe(true);expect(fallback).toBe(3);
 for(const detail of ['dialog closed unexpectedly','dialog result not found after opening','response not allowed']){
  nativeWindow(()=>{throw Error(detail);},()=>{fallback++;return true;});
  expect(await confirmAction('other failure')).toBe(false);expect(fallback).toBe(3);
 }
 for(const value of [false,undefined,null,'true',1]){nativeWindow(()=>value);expect(await confirmAction('explicit')).toBe(false);}
});

test('Workroom restart confirmations name the session without 을(를)',async()=>{
 const {workroomRestartConfirm,workroomAccountSwitchConfirm}=await import('../src/workroomRestart');
 expect(workroomRestartConfirm('AgentsToZ_byCS · claude #2')).toStartWith('「AgentsToZ_byCS · claude #2」 세션을 끝내고 ');
 expect(workroomRestartConfirm(undefined)).toStartWith('이 세션을 끝내고 ');
 expect(workroomAccountSwitchConfirm('bench-r2-B','work',false)).toStartWith('「bench-r2-B」 세션을 「work」 계정으로 다시 엽니다.');
 expect(workroomAccountSwitchConfirm('  ','work',true)).toStartWith('이 세션을 「work」 계정으로');
 for(const text of [workroomRestartConfirm('x'),workroomAccountSwitchConfirm('x','y',true)])expect(text).not.toContain('을(를)');
});

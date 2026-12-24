import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {APP_LANGUAGES,windowsScreenHostCopy} from '../src/i18n';
import {windowsScreenHostLine} from '../src/WindowsScreenHostEntry';
import type {WindowsScreenHostStatus} from '../src/useWindowsScreenHost';

const base:WindowsScreenHostStatus={supported:true,configured:true,registered:true,sharing:false,phase:'off',code:null,watchers:0,inputHeld:false,session:null,
  pushConfigured:true,phoneWatching:false,notice:null,qr:null,phones:[],phonesError:null};
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');

test('every language names this PC, and Korean never calls it 이 Mac',()=>{
  for(const language of APP_LANGUAGES){
    const copy=windowsScreenHostCopy(language.id);
    expect(Object.values(copy).every(value=>value.length>0)).toBe(true);
    expect(copy.inSession).toContain('{name}');expect(copy.unavailable).toContain('{code}');
  }
  const ko=windowsScreenHostCopy('ko');
  expect(Object.values(ko).some(value=>value.includes('이 Mac'))).toBe(false);
  expect(ko.turnOn).toBe('원격 허용 켜기');expect(ko.off).toContain('이 PC');
});

test('the status line says only what the native status proves',()=>{
  const ko=windowsScreenHostCopy('ko');
  expect(windowsScreenHostLine({...base,configured:false},ko)).toBe(ko.notConfigured);
  expect(windowsScreenHostLine({...base,registered:false},ko)).toBe(ko.notRegistered);
  expect(windowsScreenHostLine({...base,sharing:true,phase:'no-watcher'},ko)).toBe(ko.noWatcher);
  expect(windowsScreenHostLine({...base,sharing:true,phase:'unavailable',code:'SAFETY_WATCHER_CHANGED'},ko)).toContain('SAFETY_WATCHER_CHANGED');
  const session={controllerName:'관리자 휴대폰',canControl:false,mobile:true,since:1};
  expect(windowsScreenHostLine({...base,sharing:true,phase:'ready',session},ko)).toBe('관리자 휴대폰에서 이 PC를 보는 중 · 보기만');
});

test('the QR copy fills its placeholders in every language',()=>{
  for(const language of APP_LANGUAGES){
    const copy=windowsScreenHostCopy(language.id);
    expect(copy.qrExpires).toContain('{s}');expect(copy.phoneExpires).toContain('{date}');
    expect(copy.qrCompare).toContain('{name}');expect(copy.qrCompare).toContain('{model}');
  }
});

test('the Windows panel invokes only the receiver and QR phone commands and the Mac panel is unchanged',()=>{
  const hook=read('../src/useWindowsScreenHost.ts');
  const invoked=[...hook.matchAll(/'((?:get|set|pause|resume|end|start|approve|cancel|revoke)_windows_screen_[a-z_]*)'/g)].map(m=>m[1]);
  expect(new Set(invoked)).toEqual(new Set(['get_windows_screen_host','set_windows_screen_host_sharing','pause_windows_screen_host_input','resume_windows_screen_host_input','end_windows_screen_host_session',
    'start_windows_screen_phone_qr','approve_windows_screen_phone_qr','cancel_windows_screen_phone_qr','revoke_windows_screen_phone']));
  const rust=read('../src-tauri/src/lib.rs');
  for(const command of invoked)expect(rust).toContain(`windows_screen_host::${command},`);
  const entry=read('../src/WindowsScreenHostEntry.tsx');
  expect(entry).not.toMatch(/\binvoke\s*[<(]/);
  const file=ts.createSourceFile('WindowsScreenHostEntry.tsx',entry,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const buttons:string[]=[];
  (function visit(node:ts.Node){if(ts.isJsxOpeningElement(node)&&node.tagName.getText(file)==='button')buttons.push(node.getText(file));ts.forEachChild(node,visit);})(file);
  // On or off, take over or hand back, end; QR open, close, approve, refuse, revoke — every one a person's click.
  expect(buttons).toHaveLength(10);
  expect(buttons.every(b=>b.includes('onClick'))).toBe(true);
  const screen=read('../src/WorkspaceScreenEntries.tsx');
  expect(screen).toContain('isWindowsClient()?<WindowsScreenHostEntry');
  expect(screen).toContain(':<MountedScreenEntries');
});

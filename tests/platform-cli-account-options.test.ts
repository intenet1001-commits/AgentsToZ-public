import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {platformCliAccountOptions,platformCliGwsScopeNote,platformCliMacChoiceNote} from '../src/platformCliAccountOptions';
import type {PlatformCliAccount} from '../src/platformCliProtocol';

const account=(id:string,source:PlatformCliAccount['source'],identity:string|null,state:PlatformCliAccount['state']='ready'):PlatformCliAccount=>({id,provider:'github',label:id,source,identity,state,revision:''});
const fallback=account('pcli_default','default','owner');
const connected=account('connected','managed','Owner');
const existing=account('native-owner','native','owner');

test('one connected GitHub account gives two options without its existing-login duplicate',()=>{
  const accounts=[fallback,connected,existing];
  expect(platformCliAccountOptions(accounts,'github','pcli_default').map(a=>a.id)).toEqual(['pcli_default','connected']);
  expect(platformCliAccountOptions(accounts,'github','connected').map(a=>a.id)).toEqual(['pcli_default','connected']);
  expect(accounts).toHaveLength(3); // Displaying the picker never deletes a login or credential.
});

test('a saved native binding remains selectable without silently replacing its credential source',()=>{
  expect(platformCliAccountOptions([fallback,connected,existing],'github','native-owner').map(a=>a.id)).toEqual(['pcli_default','native-owner']);
});

test('distinct native logins stay available and an unchecked managed copy cannot hide a working login',()=>{
  const other=account('native-other','native','other');
  expect(platformCliAccountOptions([fallback,connected,existing,other],'github','pcli_default').map(a=>a.id)).toEqual(['pcli_default','connected','native-other']);
  expect(platformCliAccountOptions([fallback,{...connected,state:'login-required'},existing],'github','pcli_default').map(a=>a.id)).toEqual(['pcli_default','native-owner']);
});

test('missing identities and other providers are never deduplicated by label or email guesses',()=>{
  expect(platformCliAccountOptions([fallback,{...connected,identity:null},existing],'github','pcli_default')).toHaveLength(3);
  const google=[connected,existing].map(a=>({...a,provider:'google-workspace' as const}));
  expect(platformCliAccountOptions(google,'google-workspace','connected')).toEqual(google);
});

test('choosing a gws account in the 「이 Mac」 row does not claim the whole Mac',()=>{
  // gh·supabase·vercel really switch this Mac's login.
  expect(platformCliMacChoiceNote('github','company',true)).toBe('✓ 이 Mac 전체가 company을(를) 씁니다.');
  expect(platformCliMacChoiceNote('supabase',null,false)).toBe('✓ This Mac now uses the selected account.');
  // gws has no Mac-wide login: the choice is the device default, which only AgentsToZ's own gws runs follow. A gws typed
  // in a terminal or Workroom goes through the shim, which uses the project's account or runs gws untouched.
  for(const ko of [true,false]){
    const chosen=platformCliMacChoiceNote('google-workspace','office',ko),scope=platformCliGwsScopeNote(ko);
    expect(chosen).toContain('office');expect(chosen).not.toMatch(/이 Mac 전체|This Mac now uses/);
    expect(scope).toMatch(ko?/직접 친 gws/:/typed/);expect(scope).not.toMatch(/워크룸 실행에만|and Workroom runs/);
  }
  const screen=readFileSync(join(import.meta.dir,'..','src','PlatformAccountSwitcher.tsx'),'utf8');
  expect(screen).toContain('note(provider,platformCliMacChoiceNote(provider,who,ko));');
  expect(screen).toContain('{platformCliGwsScopeNote(ko)}');
  expect(screen).not.toContain('이 Mac 전체가');
  // What the sentence rests on: the shim reads only the folder's project account, never the device default.
  const shim=readFileSync(join(import.meta.dir,'..','src','platformCliCommand.ts'),'utf8');
  const exec=shim.slice(shim.indexOf('export async function runPlatformCliExec'),shim.indexOf('export async function runPlatformGitCredential'));
  expect(exec).toContain('if(!accountId)return runAttached(real,command,process.env,cwd);');
  expect(exec).not.toMatch(/deviceDefault|defaultAccountId/);
});

import {expect,test} from 'bun:test';
import {browserHubRunningSession,BROWSER_HUB_TARGET} from '../src/browserHub';
import {
  browserHubSpaceForProfile,browserHubSpaceSession,legacyBrowserSpace,makeBrowserHubSpace,profileForBrowserHubSpace,
  readBrowserHubActiveSession,readBrowserHubLayout,rememberBrowserHubActiveSession,writeBrowserHubLayout,
} from '../src/browserHubSpaces';
import {mobileBrowserContinuationURL} from '../src/browserHubSpaces';

test('personal Spaces keep stable identities and independent profiles',()=>{
  const a=makeBrowserHubSpace('chrome-linked-1','Work','Inbox')!;
  const b=makeBrowserHubSpace('chrome-linked-1','Work','Calendar')!;
  const c=makeBrowserHubSpace('chrome-linked-2','Personal','Travel')!;
  expect(a.id).not.toBe(b.id);
  expect(profileForBrowserHubSpace(a.id)).toBe(profileForBrowserHubSpace(b.id)!);
  expect(profileForBrowserHubSpace(c.id)).not.toBe(profileForBrowserHubSpace(b.id)!);
  expect(browserHubRunningSession(c.id,()=>null)).toEqual({targetId:BROWSER_HUB_TARGET});
  expect(browserHubSpaceSession('chrome-linked-../bad','a'.repeat(32))).toBeNull();
  expect(profileForBrowserHubSpace(a.id+'--extra')).toBeNull();
});

test('reopening the saved Space list keeps the original browser and ignores altered profile bindings',()=>{
  const space=makeBrowserHubSpace('chrome-linked-1','Work','Inbox')!;
  const values=new Map([['agentstoz:browser-spaces:v1',JSON.stringify([space])]]);
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  const old=readBrowserHubLayout(storage);
  expect(old.spaces).toEqual([legacyBrowserSpace,space]);
  const profiles=old.profiles.map(profile=>profile.profileKey===space.profileKey?{...profile,profileName:'Work renamed'}:profile);
  writeBrowserHubLayout(storage,{...old,profiles});
  expect(readBrowserHubLayout(storage).spaces).toEqual([legacyBrowserSpace,{...space,profileName:'Work renamed'}]);
  const forged={...space,profileKey:'chrome-linked-2'};
  writeBrowserHubLayout(storage,{profiles,spaces:[legacyBrowserSpace,forged]});
  expect(readBrowserHubLayout(storage).spaces).toEqual([legacyBrowserSpace]);
  expect(readBrowserHubLayout(storage).profiles.map(profile=>profile.profileKey)).toEqual([legacyBrowserSpace.profileKey]);
});

test('profile switches retain the last Space per profile and migrate the old active Space',()=>{
  const work=makeBrowserHubSpace(legacyBrowserSpace.profileKey,'Work','Invoices')!;
  const personalFirst=makeBrowserHubSpace('chrome-linked-1','Personal','Home')!;
  const personalLast=makeBrowserHubSpace('chrome-linked-1','Personal','Travel')!;
  const values=new Map<string,string>([['agentstoz:browser-active-space',work.id],['agentstoz:browser-spaces:v1',JSON.stringify([work,personalFirst,personalLast])]]);
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
  expect(readBrowserHubActiveSession(storage)).toBe(work.id);
  const {spaces}=readBrowserHubLayout(storage);
  expect(browserHubSpaceForProfile(storage,spaces,personalFirst.profileKey)).toEqual(personalFirst);
  rememberBrowserHubActiveSession(storage,personalLast.id);
  expect(browserHubSpaceForProfile(storage,spaces,work.profileKey)).toEqual(work);
  rememberBrowserHubActiveSession(storage,work.id);
  expect(browserHubSpaceForProfile(storage,spaces,personalLast.profileKey)).toEqual(personalLast);
  expect(readBrowserHubActiveSession(storage)).toBe(work.id);
  rememberBrowserHubActiveSession(storage,legacyBrowserSpace.id);
  expect(browserHubSpaceForProfile(storage,spaces,work.profileKey)).toEqual(legacyBrowserSpace);
});

test('a missing or cross-profile saved Space uses the first Space of the requested profile',()=>{
  const first=makeBrowserHubSpace('chrome-linked-1','Work','Inbox')!;
  const removed=makeBrowserHubSpace('chrome-linked-1','Work','Calendar')!;
  const other=makeBrowserHubSpace('chrome-linked-2','Personal','Travel')!;
  for (const id of [removed.id,other.id]){
    const values=new Map([[`agentstoz:browser-active-space:${first.profileKey}`,id]]);
    const storage={getItem:(key:string)=>values.get(key)??null};
    expect(browserHubSpaceForProfile(storage,[legacyBrowserSpace,first,other],first.profileKey)).toEqual(first);
  }
  const blocked={getItem:()=>{throw Error('Storage unavailable');}};
  expect(browserHubSpaceForProfile(blocked,[legacyBrowserSpace,first],first.profileKey)).toEqual(first);
  expect(browserHubSpaceForProfile(blocked,[legacyBrowserSpace,first],other.profileKey)).toBeUndefined();
});

test('phone continuation keeps the HTTPS location and discards sign-in parameters',()=>{
  expect(mobileBrowserContinuationURL('https://example.com/projects/thread?code=one-use#token')).toBe('https://example.com/projects/thread');
  expect(mobileBrowserContinuationURL('https://user:secret@example.com/private')).toBeNull();
  expect(mobileBrowserContinuationURL('http://127.0.0.1:9000')).toBeNull();
  expect(mobileBrowserContinuationURL('file:///etc/passwd')).toBeNull();
});

// 2026-11-27 persona review: two 「스페이스 1」 cards (one per profile) could not be told apart in 「모든 스페이스」, and the
// first Space read 「브라우저」 — the same word as the panel. Numbering is now across every profile; only the display changes.
test('a new Space name is unique across profiles, and the first Space reads as 「기본 스페이스」 without changing what is stored', async () => {
  const {nextBrowserHubSpaceName,browserHubSpaceLabel,newBrowserHubProfileKey} = await import('../src/browserHubSpaces');
  const work = makeBrowserHubSpace(newBrowserHubProfileKey(),'Work','스페이스 1');
  const spaces = [legacyBrowserSpace, ...(work ? [work] : [])];
  expect(work).not.toBeNull();
  expect(nextBrowserHubSpaceName(spaces, legacyBrowserSpace.profileKey, '스페이스')).toBe('스페이스 2');
  expect(nextBrowserHubSpaceName([legacyBrowserSpace], legacyBrowserSpace.profileKey, '스페이스')).toBe('스페이스 1');
  expect(browserHubSpaceLabel(legacyBrowserSpace)).toBe('기본 스페이스');
  expect(browserHubSpaceLabel(legacyBrowserSpace, 'en')).toBe('Default Space');
  expect(legacyBrowserSpace.name).toBe('브라우저');
  expect(browserHubSpaceLabel({...legacyBrowserSpace, name: '업무'})).toBe('업무');
  expect(browserHubSpaceLabel({id: 'other-space', name: '브라우저'})).toBe('브라우저');
});

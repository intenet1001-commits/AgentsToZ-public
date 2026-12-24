import {describe,expect,test} from 'bun:test';
import {forgetWorkroomComposerDraft,keepWorkroomComposerDraft,readWorkroomComposerDraft,restorableWorkroomComposerDraft,WORKROOM_COMPOSER_DRAFT_MAX_AGE_MS,WORKROOM_COMPOSER_DRAFT_PREFIX} from '../src/workroomComposerDraftStore';
import {readWorkroomPhoneKeysHidden,readWorkroomReadablePreferred,rememberWorkroomPhoneKeysHidden,rememberWorkroomReadablePreferred,workroomPhoneKeysShown} from '../src/workroomPhoneViewPrefs';

const memory=()=>{const map=new Map<string,string>();return {map,getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};};
const throwing={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');},removeItem:()=>{throw Error('blocked');}};

describe('phone Workroom view choices (T5·T10)',()=>{
 test('읽기 보기 is the default; 원본 터미널 is remembered; broken storage falls back to the default',()=>{
  const store=memory();
  expect(readWorkroomReadablePreferred(store)).toBe(true);
  rememberWorkroomReadablePreferred(store,false);expect(readWorkroomReadablePreferred(store)).toBe(false);
  rememberWorkroomReadablePreferred(store,true);expect(readWorkroomReadablePreferred(store)).toBe(true);
  expect(readWorkroomReadablePreferred(throwing)).toBe(true);
  expect(()=>rememberWorkroomReadablePreferred(throwing,false)).not.toThrow();
  expect(readWorkroomReadablePreferred(null)).toBe(true);
 });
 test('the key row folds and is remembered; it comes back while it is the way to answer',()=>{
  const store=memory();
  // uxp-pa: folded by default; 「⌨︎ 키」 opens it and that is remembered.
  expect(readWorkroomPhoneKeysHidden(store)).toBe(true);
  rememberWorkroomPhoneKeysHidden(store,false);expect(readWorkroomPhoneKeysHidden(store)).toBe(false);
  rememberWorkroomPhoneKeysHidden(store,true);expect(readWorkroomPhoneKeysHidden(store)).toBe(true);
  expect(readWorkroomPhoneKeysHidden(throwing)).toBe(true);
  expect(workroomPhoneKeysShown(true,{needsAnswer:false,rawInput:false})).toBe(false);
  expect(workroomPhoneKeysShown(true,{needsAnswer:true,rawInput:false})).toBe(true);
  expect(workroomPhoneKeysShown(true,{needsAnswer:false,rawInput:true})).toBe(true);
  expect(workroomPhoneKeysShown(false,{needsAnswer:false,rawInput:false})).toBe(true);
 });
});

describe('unsent composer text kept per Mac and session (T11)',()=>{
 test('kept, read back for that session only, removed when emptied',()=>{
  const store=memory(),now=1_000_000;
  keepWorkroomComposerDraft(store,'mac-a','s1','보내지 않은 초안',now);
  expect(readWorkroomComposerDraft(store,'mac-a','s1',now+1000)).toBe('보내지 않은 초안');
  expect(readWorkroomComposerDraft(store,'mac-a','s2',now)).toBe('');
  expect(readWorkroomComposerDraft(store,'mac-b','s1',now)).toBe('');
  keepWorkroomComposerDraft(store,'mac-a','s1','   ',now);
  expect(store.map.size).toBe(0);
 });
 test('expires after a day; a damaged or future record is dropped; storage errors keep nothing and never throw',()=>{
  const store=memory(),now=5_000_000;
  keepWorkroomComposerDraft(store,'m','s','old',now);
  expect(readWorkroomComposerDraft(store,'m','s',now+WORKROOM_COMPOSER_DRAFT_MAX_AGE_MS+1)).toBe('');
  expect(store.map.size).toBe(0);
  store.map.set(WORKROOM_COMPOSER_DRAFT_PREFIX+'m:s','{not json');
  expect(readWorkroomComposerDraft(store,'m','s',now)).toBe('');
  keepWorkroomComposerDraft(store,'m','s','future',now+10*60_000);
  expect(readWorkroomComposerDraft(store,'m','s',now)).toBe('');
  expect(()=>keepWorkroomComposerDraft(throwing,'m','s','x')).not.toThrow();
  expect(readWorkroomComposerDraft(throwing,'m','s')).toBe('');
  const big='가'.repeat(25_000);keepWorkroomComposerDraft(store,'m','s',big,now);
  expect(readWorkroomComposerDraft(store,'m','s',now).length).toBe(20_000);
 });
 test('review fix: a reload during an in-flight submission never puts the sent text back (no second send from the composer)',()=>{
  const store=memory(),now=7_000_000;
  keepWorkroomComposerDraft(store,'m','s','이미 보낸 요청',now);
  // A pending submission (or an unreadable record) holds the text back, though it is still kept for later.
  expect(restorableWorkroomComposerDraft(store,'m','s',()=>({id:'sub-12345678',sessionId:'s',receipt:null}),now)).toBe('');
  expect(restorableWorkroomComposerDraft(store,'m','s',()=>{throw Error('unreadable');},now)).toBe('');
  expect(restorableWorkroomComposerDraft(store,'m','s',()=>null,now)).toBe('이미 보낸 요청');
  // Dispatching the submission forgets the kept text, so a reload after the outcome has nothing stale to restore either.
  forgetWorkroomComposerDraft(store,'m','s');
  expect(restorableWorkroomComposerDraft(store,'m','s',()=>null,now)).toBe('');
  expect(()=>forgetWorkroomComposerDraft(throwing,'m','s')).not.toThrow();
 });
});

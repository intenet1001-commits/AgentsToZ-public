import {describe,test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {BROWSER_LEASES_PER_SPACE,BROWSER_LEASE_LIMIT,dropEndsLease,mergeSpaces,mostUrgent,personOf,spaceGroups} from '../src/workroomBrowserLeases';
import {BROWSER_SPACE_LIMIT,type BrowserSpaceSummary,type BrowserWaiting} from '../src/workroomBrowserProtocol';

/** 「탭 빌려주기」 stage 0: the host's pure rules for person bindings and lease bindings of one Space. No lease exists yet in
 * stage 0, so every rule here must leave today's one-binding-per-Workroom behaviour exactly as it was. */
type B={role:'person'|'lease';anchor?:string;state:{sessionId:string;connection:'connected'|'disconnected';targetId:string}};
const binding=(role:B['role'],sessionId='s1',connection:B['state']['connection']='connected',anchor?:string):B=>({role,...(anchor?{anchor}:{}),state:{sessionId,connection,targetId:'project_a'}});
const summary=(o:Partial<BrowserSpaceSummary>={}):BrowserSpaceSummary=>({id:'w1',sessionId:'s1',targetId:'project_a',source:'owned',profileName:'P',owner:'human',connection:'connected',title:'Shop',url:'https://a.test/',tabs:1,waiting:null,...o});
const SUMMARY_KEYS=['connection','id','owner','profileName','sessionId','source','tabs','targetId','title','url','waiting'];

describe('tab ownership in the browser host (stage 0)',()=>{
 test('lease caps: one lease per Space, eight on the host',()=>{
  expect(BROWSER_LEASES_PER_SPACE).toBe(1);expect(BROWSER_LEASE_LIMIT).toBe(8);
 });
 test('personOf finds the connected person binding and never a lease or a disconnected one',()=>{
  const lease=binding('lease','s1','connected','native_1'),gone=binding('person','s1','disconnected'),person=binding('person');
  expect(personOf([lease,gone,person],'s1')).toBe(person);
  expect(personOf([lease,gone],'s1')).toBeUndefined();
  expect(personOf([person],'s2')).toBeUndefined();
  expect(personOf([person],'s1','project_b')).toBeUndefined();
  expect(personOf([person],'s1','project_a')).toBe(person);
 });
 test('spaceGroups keeps every person binding its own row and puts a lease with the connected one',()=>{
  // A lost link leaves a disconnected person binding; the reconnect adds a connected one of the same session after it.
  const stale=binding('person','s1','disconnected'),live=binding('person'),other=binding('person','s2'),lease=binding('lease','s1','connected','native_1');
  const rows=spaceGroups([stale,live,other,lease]);
  expect(rows.map(r=>r.person)).toEqual([stale,live,other]);
  expect(rows[0]!.leases).toEqual([]);expect(rows[1]!.leases).toEqual([lease]);expect(rows[2]!.leases).toEqual([]);
  // No connected person binding: the newest person binding of the session; none at all: the lease is its own row.
  const older=binding('person','s1','disconnected'),newer=binding('person','s1','disconnected');
  expect(spaceGroups([older,newer,lease]).map(r=>r.leases.length)).toEqual([0,1]);
  const orphan=binding('lease','s3','connected','native_3');
  expect(spaceGroups([orphan])).toEqual([{person:orphan,leases:[]}]);
 });
 test('dropEndsLease: only the lent tab itself ends a lease, never another AI tab or a person binding',()=>{
  expect(dropEndsLease({role:'lease',anchor:'native_1'},'native_1')).toBe(true);
  expect(dropEndsLease({role:'lease',anchor:'native_1'},'agent_1')).toBe(false);
  expect(dropEndsLease({role:'person'},'native_1')).toBe(false);
  expect(dropEndsLease({role:'person',anchor:'native_1'},'native_1')).toBe(false);
 });
 test('mostUrgent: confirm, login, captcha, file, open-page, then the earliest',()=>{
  const w=(reason:BrowserWaiting['reason'],at:number):BrowserWaiting=>({reason,at});
  expect(mostUrgent([undefined,w('open-page',1),w('file',2),w('captcha',3),w('login',4),w('confirm',5)])).toEqual(w('confirm',5));
  expect(mostUrgent([w('open-page',1),w('file',9)])).toEqual(w('file',9));
  expect(mostUrgent([w('login',7),w('login',3),w('login',5)])).toEqual(w('login',3));
  expect(mostUrgent([undefined,undefined])).toBeUndefined();
  expect(mostUrgent([])).toBeUndefined();
 });
 test('mergeSpaces keeps today\'s list when there are no leases',()=>{
  const a=summary({id:'w1',sessionId:'s1',preview:{pageId:'native_1',epoch:2}}),b=summary({id:'w2',sessionId:'s2',owner:'agent',waiting:'login'});
  expect(mergeSpaces([{person:a,leases:[]},{person:b,leases:[]}])).toEqual([a,b]);
 });
 test('mergeSpaces shows an AI-held lease as the Space owner and keeps a lease\'s waiting',()=>{
  const [m]=mergeSpaces([{person:summary({tabs:3}),leases:[summary({id:'l1',owner:'observing',tabs:1}),summary({id:'l2',owner:'agent',waiting:'captcha',tabs:2})]}]);
  expect(m!.id).toBe('w1');expect(m!.owner).toBe('agent');expect(m!.waiting).toBe('captcha');expect(m!.tabs).toBe(3);
  const [n]=mergeSpaces([{person:summary({waiting:'file'}),leases:[summary({id:'l1',owner:'taking',waiting:'confirm'})]}]);
  expect(n!.owner).toBe('taking');expect(n!.waiting).toBe('confirm');
  const [o]=mergeSpaces([{person:summary({owner:'human'}),leases:[summary({id:'l1',owner:'human'})]}]);
  expect(o!.owner).toBe('human');expect(o!.waiting).toBeNull();
 });
 test('mergeSpaces answers exactly the BrowserSpaceSummary keys',()=>{
  const [m]=mergeSpaces([{person:summary(),leases:[summary({id:'l1',owner:'agent',preview:{pageId:'agent_1',epoch:4}})]}]);
  expect(Object.keys(m!).sort()).toEqual(SUMMARY_KEYS);
  const [p]=mergeSpaces([{person:summary({preview:{pageId:'native_1',epoch:2}}),leases:[summary({id:'l1',owner:'agent'})]}]);
  expect(Object.keys(p!).sort()).toEqual([...SUMMARY_KEYS,'preview'].sort());expect(p!.preview).toEqual({pageId:'native_1',epoch:2});
 });
 test('mergeSpaces slices after the merge: nine sessions of two bindings give eight Spaces',()=>{
  const groups=Array.from({length:9},(_,i)=>({person:summary({id:`p${i}`,sessionId:`s${i}`}),leases:[summary({id:`l${i}`,sessionId:`s${i}`,owner:'agent'})]}));
  const merged=mergeSpaces(groups);
  expect(merged).toHaveLength(BROWSER_SPACE_LIMIT);
  expect(merged.map(s=>s.id)).toEqual(Array.from({length:8},(_,i)=>`p${i}`));
  expect(merged.every(s=>s.owner==='agent')).toBe(true);
 });
});

describe('the native QA tab-ownership journey (stage 0)',()=>{
 const source=readFileSync(new URL('./fixtures/workroom-browser-native.tsx',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('async function exerciseTabOwnership()'),source.indexOf('\n}\n',source.indexOf('async function exerciseTabOwnership()')));
 test('never navigates a tab while it is lent: native refuses that, which would end the main journey',()=>{
  expect(body.length).toBeGreaterThan(100);
  // Walk the panel's native calls in order: a per-tab lock lends the tab, its per-tab unlock or close gives it back.
  const lent=new Set<string>(),bad:string[]=[];
  for(const m of body.matchAll(/native\('(\w+)',\{([^}]*)\}\)/g)){
   const [,op,args]=m,tab=/tab:'(\w+)'/.exec(args!)?.[1]??'main';
   if(op==='lock'&&/tab:/.test(args!))lent.add(tab);
   else if((op==='unlock'||op==='close')&&/tab:/.test(args!))lent.delete(tab);
   else if(op==='navigate'&&lent.has(tab))bad.push(`navigate ${tab} while lent`);
  }
  expect(bad).toEqual([]);
 });
 test('the held confirm is asked only after the tab is lent (the runner\'s go, not a timer)',()=>{
  const load=body.indexOf("qa-held-dialog"),lock=body.indexOf("native('lock',{tab:'t1'})"),go=body.indexOf("operation:'held-dialog-go'");
  expect(load).toBeGreaterThan(-1);expect(load).toBeLessThan(lock);expect(go).toBeGreaterThan(lock);
  const server=readFileSync(new URL('./workroom-browser-native.mjs',import.meta.url),'utf8');
  const page=/path==='\/qa-held-dialog'\)return new Response\('([^']*)'/.exec(server)?.[1]??'';
  expect(page).toContain('/qa-held-dialog-go');expect(page).not.toMatch(/setTimeout\(\(\)=>\{document\.title="asked"/);
  expect(server).toContain("operation==='held-dialog-go'");
 });
});

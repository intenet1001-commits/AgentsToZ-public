import {afterEach, expect, test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {UserProfileHost} from '../src/userProfileHost';
import {UserProfileStore, USER_PROFILE_FILE} from '../src/userProfileStore';
import {UserProfileConversation,USER_PROFILE_REVIEW_TTL_MS} from '../src/userProfileConversation';
import {normalizeUserProfileConversation} from '../src/userProfileConversationContract';
import {normalizeUserProfileSave,selectUserProfileRecall,type UserProfileEntry,type UserProfileSnapshot} from '../src/userProfileContract';
import {agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const memoryId=randomUUID(),otherMemory=randomUUID(),connection='a'.repeat(64);
const prepare={operation:'prepare' as const,ruleKey:'weekly-stop:codex',title:'Codex 주간 중단 기준',body:'주간 사용률 50%에서 작업을 멈춘다.',scope:'project' as const,lifetime:'persistent' as const};
const entry=(patch:Partial<UserProfileEntry>={}):UserProfileEntry=>({id:randomUUID(),title:'검토한 규칙',body:'내용',scope:'all-projects',projectMemoryId:null,state:'active',origin:'user-confirmed',updatedAt:new Date(0).toISOString(),...patch});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'profile-conversation-'));roots.push(root);let creates=0,registered=true;
 const keys={read:async()=>creates?Buffer.alloc(32,7):null,create:async()=>{creates++;return Buffer.alloc(32,7);}};
 const options={appDataDir:root,keyProvider:keys,registeredProjects:async()=>registered?[{projectId:'a',memoryId,name:'A'}]:[]};
 const host=new UserProfileHost(options);
 return {root,host,options,get creates(){return creates;},retire(){registered=false;},file:join(root,USER_PROFILE_FILE)};
}
async function confirm(f:ReturnType<typeof fixture>,review:any){return f.host.converse(connection,'a',{operation:'confirm',reviewId:review.reviewId,userReply:'네, A 프로젝트의 앞으로 작업에도 이 기준으로 기억해.'});}

test('ambiguous and session-only requests save no candidates or credentials',async()=>{
 const f=fixture();
 expect(await f.host.converse(connection,'a',{...prepare,scope:'unspecified'})).toMatchObject({saved:false,clarificationRequired:true});
 expect(await f.host.converse(connection,'a',{...prepare,lifetime:'session',body:'이번만 97%'})).toMatchObject({saved:false,sessionOnly:true});
 expect(f.creates).toBe(0);expect(existsSync(f.file)).toBe(false);
});
test('prepared before/after is not saved; confirmation survives new host and same rule updates 50 to 70',async()=>{
 const f=fixture(),review:any=await f.host.converse(connection,'a',prepare);
 expect(review).toMatchObject({saved:false,before:null,after:{scope:'project',projectMemoryId:memoryId}});
 expect((await f.host.recallForProject('a')).entries).toEqual([]);expect(f.creates).toBe(0);
 const first:any=await confirm(f,review);expect(first.saved).toBe(true);
 expect(await confirm(f,review)).toEqual(first); // no repeated mutation
 const second:any=await f.host.converse(connection,'a',{...prepare,body:'주간 사용률 70%에서 작업을 멈춘다.'});
 expect(second.before.body).toContain('50%');expect(second.after.id).toBe(first.entry.id);
 await confirm(f,second);
 const reopened=new UserProfileHost(f.options),recalled=await reopened.recallForProject('a');
 expect(recalled.entries).toHaveLength(1);expect(recalled.entries[0]!.body).toContain('70%');
 const ciphertext=readFileSync(f.file,'utf8');expect(ciphertext).not.toContain('70%');expect(JSON.parse(ciphertext).schemaVersion).toBe(2);
 expect(await f.host.converse(connection,'a',{...prepare,lifetime:'session',body:'이번만 97%'})).toMatchObject({sessionOnly:true});
 expect((await reopened.recallForProject('a')).entries[0]!.body).toContain('70%');
});
test('project override suppresses same global rule only in that project; expiry restores default',()=>{
 const global=entry({ruleKey:'weekly-stop:codex',body:'50%'}),specific=entry({ruleKey:global.ruleKey,scope:'project',projectMemoryId:memoryId,body:'70%',expiresAt:'2026-10-27T00:00:00.000Z'});
 const snap={revision:randomUUID(),entries:[global,specific]};
 expect(selectUserProfileRecall(snap,{projectMemoryId:memoryId},Date.parse('2026-10-26')).entries).toEqual([specific]);
 expect(selectUserProfileRecall(snap,{projectMemoryId:otherMemory},Date.parse('2026-10-26')).entries).toEqual([global]);
 expect(selectUserProfileRecall(snap,{projectMemoryId:memoryId},Date.parse('2026-10-27')).entries).toEqual([global]);
});
test('complete context pages deliver every scoped rule within byte bounds and reject changed revisions',()=>{
 const snap={revision:randomUUID(),entries:Array.from({length:16},(_,i)=>entry({title:`규칙 ${i}`,body:'가'.repeat(1250)}))};
 let cursor:string|undefined;const ids:string[]=[];let pages=0;
 do{const page=selectUserProfileRecall(snap,{projectMemoryId:memoryId,...(cursor?{cursor}:{})});
   expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8000);ids.push(...page.entries.map(e=>e.id));cursor=page.nextCursor;pages++;
 }while(cursor);
 expect(ids).toEqual(snap.entries.map(e=>e.id));expect(pages).toBeGreaterThan(1);
 const first=selectUserProfileRecall(snap,{projectMemoryId:memoryId});
 expect(()=>selectUserProfileRecall({...snap,revision:randomUUID()},{projectMemoryId:memoryId,cursor:first.nextCursor!})).toThrow('USER_PROFILE_CONFLICT');
});
test('escaped oversized bodies are delivered as ordered Unicode fragments without loss',()=>{
 const original=entry({body:'\\'.repeat(4000)}),snapshot={revision:randomUUID(),entries:[original,entry()]};
 let cursor:string|undefined,body='',offset=0,seen=0;
 do {const page=selectUserProfileRecall(snapshot,{projectMemoryId:memoryId,...(cursor?{cursor}:{})});
   expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8000);
   if(page.fragment){expect(page.fragment.offset).toBe(offset);expect(page.fragment.entry.id).toBe(original.id);body+=page.fragment.entry.body;offset+=Array.from(page.fragment.entry.body).length;}
   seen+=page.entries.length;cursor=page.nextCursor;
 }while(cursor);
 expect(body).toBe(original.body);expect(seen).toBe(1);expect(offset).toBe(4000);
});
test('confirmation is bound to connection, project, exact revision and current registration',async()=>{
 const f=fixture(),review:any=await f.host.converse(connection,'a',prepare);
 await expect(f.host.converse('b'.repeat(64),'a',{operation:'confirm',reviewId:review.reviewId,userReply:'저장해'})).rejects.toMatchObject({code:'USER_PROFILE_REVIEW_EXPIRED'});
 const other:any=await f.host.converse(connection,'a',{...prepare,ruleKey:'writing',title:'작성법',body:'간결하게'});
 await confirm(f,other);
 await expect(confirm(f,review)).rejects.toMatchObject({code:'USER_PROFILE_CONFLICT'});
 expect((await f.host.recallForProject('a')).entries).toHaveLength(1);
 const next:any=await f.host.converse(connection,'a',prepare);f.retire();
 await expect(confirm(f,next)).rejects.toMatchObject({code:'USER_PROFILE_SCOPE_UNAVAILABLE'});
});
test('dismissal, negative reply and expired reviews cannot commit',async()=>{
 let now=1000;let writes=0;
 const c=new UserProfileConversation({now:()=>now,resolve:async()=>({memoryId,name:'A'}),read:async()=>({revision:'0',entries:[]}),save:async()=>{writes++;throw Error('must not write');}});
 const review:any=await c.perform(connection,'a',prepare);
 expect(()=>normalizeUserProfileConversation({operation:'confirm',reviewId:review.reviewId,userReply:'아니, 저장하지 마'})).toThrow('USER_PROFILE_CONFIRMATION_REQUIRED');
 expect(await c.perform(connection,'a',{operation:'dismiss',reviewId:review.reviewId})).toMatchObject({dismissed:true});
 await expect(c.perform(connection,'a',{operation:'confirm',reviewId:review.reviewId,userReply:'네'})).rejects.toThrow('USER_PROFILE_REVIEW_EXPIRED');
 const next:any=await c.perform(connection,'a',prepare);now+=USER_PROFILE_REVIEW_TTL_MS;
 await expect(c.perform(connection,'a',{operation:'confirm',reviewId:next.reviewId,userReply:'네'})).rejects.toThrow('USER_PROFILE_REVIEW_EXPIRED');expect(writes).toBe(0);
});
test('unknown save outcomes are not replayed with the same review',async()=>{
 let writes=0;
 const c=new UserProfileConversation({resolve:async()=>({memoryId,name:'A'}),read:async()=>({revision:'0',entries:[]}),save:async()=>{writes++;throw Error('connection lost');}});
 const review:any=await c.perform(connection,'a',prepare);
 const confirmation={operation:'confirm',reviewId:review.reviewId,userReply:'네'};
 await expect(c.perform(connection,'a',confirmation)).rejects.toThrow('connection lost');
 await expect(c.perform(connection,'a',confirmation)).rejects.toThrow('USER_PROFILE_RESULT_UNCERTAIN');expect(writes).toBe(1);
});
test('pending reviews have a fixed budget without evicting another conversation',async()=>{
 const c=new UserProfileConversation({resolve:async()=>({memoryId,name:'A'}),read:async()=>({revision:'0',entries:[]}),save:async()=>{throw Error('must not write');}});
 for(let i=0;i<32;i++)await c.perform(connection,'a',prepare);
 await expect(c.perform(connection,'a',prepare)).rejects.toThrow('USER_PROFILE_REVIEW_LIMIT');
});
test('final binding validation after key preparation prevents reassigned-project commit',async()=>{
 const root=mkdtempSync(join(tmpdir(),'profile-binding-'));roots.push(root);let registered=true;
 const host=new UserProfileHost({appDataDir:root,keyProvider:{read:async()=>null,create:async()=>{registered=false;return Buffer.alloc(32,8);}},registeredProjects:async()=>registered?[{projectId:'a',memoryId,name:'A'}]:[]});
 const review:any=await host.converse(connection,'a',{...prepare,scope:'all-projects'});
 await expect(host.converse(connection,'a',{operation:'confirm',reviewId:review.reviewId,userReply:'네'})).rejects.toThrow('USER_PROFILE_SCOPE_UNAVAILABLE');expect(existsSync(join(root,USER_PROFILE_FILE))).toBe(false);
});
test('legacy encrypted profile remains readable when adding structured rules; duplicate scoped keys fail',async()=>{
 const f=fixture(),store=new UserProfileStore(f.options),old=entry();
 const first=await store.save({expectedRevision:'0',entries:[old]});expect(JSON.parse(readFileSync(f.file,'utf8')).schemaVersion).toBe(1);
 const next=entry({ruleKey:'weekly-stop:codex'});await store.save({expectedRevision:first.revision,entries:[old,next]});
 expect((await new UserProfileStore(f.options).read()).entries).toEqual([old,next]);
 expect(()=>normalizeUserProfileSave({expectedRevision:randomUUID(),entries:[next,{...next,id:randomUUID()}]})).toThrow('USER_PROFILE_INVALID_INPUT');
});
test('MCP and host parsers preserve complete-context reads, review operation and refuse extra input',()=>{
 const update=agentsToZUseMcpActionForTool('agentstoz_use_update_user_profile',{portId:'a',update:prepare},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(update)).toMatchObject({action:'update-user-profile',portId:'a',userProfileUpdate:prepare});
 const recall=agentsToZUseMcpActionForTool('agentstoz_use_recall_user_profile',{portId:'a'},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(recall)).toMatchObject({action:'recall-user-profile',portId:'a'});
 expect(()=>normalizeUserProfileConversation({...prepare,confirmed:true})).toThrow();
 expect(()=>normalizeUserProfileConversation({...prepare,lifetime:'persistent',expiresAt:'2026-11-01T00:00:00.000Z'})).toThrow();
});

test('expiry before a paging cursor never shifts past the next valid rule',()=>{
 const now=Date.parse('2026-10-26'),items=Array.from({length:8},(_,i)=>entry({body:String(i),...(i===0?{expiresAt:new Date(now+1000).toISOString()}:{})}));
 const snapshot={revision:randomUUID(),entries:items},first=selectUserProfileRecall(snapshot,{projectMemoryId:memoryId},now);
 expect(first.entries).toHaveLength(5);
 const next=selectUserProfileRecall(snapshot,{projectMemoryId:memoryId,cursor:first.nextCursor!},now+2000);
 expect(next.entries.map(e=>e.id)).toEqual(items.slice(5).map(e=>e.id));
});

test('projectless sessions read and confirm only global rules without guessing a project',async()=>{
 const f=fixture(),request={...prepare,scope:'all-projects'};
 const review:any=await f.host.converse(connection,null,request);
 await f.host.converse(connection,null,{operation:'confirm',reviewId:review.reviewId,userReply:'앞으로 모든 프로젝트에서 기억해'});
 expect((await f.host.recallForProject(null)).entries).toHaveLength(1);
 const project:any=await f.host.converse(connection,'a',prepare);await confirm(f,project);
 expect((await f.host.recallForProject(null)).entries).toHaveLength(1);
 expect((await f.host.recallForProject(null)).entries[0]!.scope).toBe('all-projects');
 expect(await f.host.converse(connection,null,prepare)).toMatchObject({saved:false,clarificationRequired:true});
});


test('personal community sharing stays closed and never writes the CEO backend',async()=>{
 const f=fixture();let communityCalls=0;
 const host=new UserProfileHost({...f.options,community:async()=>{communityCalls++;throw Error('must not reach CEO backend');}});
 await expect(host.converse(connection,'a',{...prepare,sharing:'community'})).rejects.toMatchObject({code:'USER_PROFILE_COMMUNITY_UNAVAILABLE'});
 expect(communityCalls).toBe(0);expect(f.creates).toBe(0);expect(existsSync(f.file)).toBe(false);
});

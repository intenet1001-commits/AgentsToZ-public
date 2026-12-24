import {afterEach,expect,test} from 'bun:test';
import {join} from 'node:path';
import {BeeperStore} from '../src/beeperStore';
import {BeeperWorkroom,beeperWorkroomOptions} from '../src/beeperWorkroom';
import {BEEPER_PROTOCOL} from '../src/beeperProtocol';
import {VIBE,voiceWorld,until,output} from './fixtures/voice-world';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';
const cleanup:(()=>void|Promise<void>)[]=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
async function world(){
 const w=await voiceWorld(cleanup,{trustPrompt:'claude'}),store=new BeeperStore(join(w.folders[VIBE]!,'beeper-test'));cleanup.push(()=>store.close());
 let valid=true;
 const beeper=new BeeperWorkroom(w.terminal,store,async id=>({cwd:w.folders[id]!,label:'테스트 프로젝트',validate:()=>{if(!valid)throw Error('registration changed');}}));
 const session=(await w.terminal.perform({operation:'start',requestId:crypto.randomUUID(),targetId:VIBE,agent:'claude',cols:100,rows:28})).session!;
 await until(async()=>(await output(w.terminal,session.id)).includes('Do you trust'), 'trust screen');
 await until(()=>w.terminal.activitySnapshot().some(a=>a.sessionId===session.id&&a.state==='needs-answer'),'question activity',6000);
 return {...w,store,beeper,session,revoke:()=>valid=false};
}
test('real Workroom question enters the inbox without preparing voice; one bound numeric reply reaches only its PTY',async()=>{
 const w=await world(),{questions:views}=await w.beeper.list();expect(views).toHaveLength(1);const view=views[0]!;
 expect(view.label).toBe('테스트 프로젝트');expect(view.options.map(o=>o.optionId),view.prompt).toEqual(['number_1']);
 const before=w.terminal.inspectSession(w.session.id,VIBE).inputRevision;
 expect(before).toBe(0);expect(w.provider.input).toBeUndefined();
 const request={protocolVersion:BEEPER_PROTOCOL,attentionRequestId:view.id,expectedRevision:view.revision,responseId:crypto.randomUUID(),answer:{kind:'option',optionId:'number_1'}};
 expect((await w.beeper.reply(request)).state).toBe('input-sent');await w.beeper.reply(request);
 expect(w.terminal.inspectSession(w.session.id,VIBE).inputRevision).toBe(before+1);expect(w.provider.input).toBeUndefined();
 // This line-oriented fixture needs Enter separately: input-sent never claims the question/task finished.
 await w.terminal.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:w.session.id,data:'\r'});
 await until(async()=>(await output(w.terminal,w.session.id)).includes('TRUSTED:1'),'original prompt received key');
},15000);
test('a local key or changed registration before a phone reply cannot target a later prompt',async()=>{
 const w=await world(),view=(await w.beeper.list()).questions[0]!;
 await w.terminal.perform({operation:'input',requestId:crypto.randomUUID(),sessionId:w.session.id,data:'2'});
 await expect(w.beeper.reply({protocolVersion:BEEPER_PROTOCOL,attentionRequestId:view.id,expectedRevision:1,responseId:crypto.randomUUID(),answer:{kind:'option',optionId:'number_1'}})).rejects.toThrow('BEEPER_STALE');
 expect(w.terminal.inspectSession(w.session.id,VIBE).inputRevision).toBe(1);
 w.revoke();expect(await w.beeper.list()).toMatchObject({questions:[],unavailable:1});
},15000);
test('freeform and nonexistent choices leave the question pending for its original UI',async()=>{
 const w=await world(),view=(await w.beeper.list()).questions[0]!;
 for(const answer of [{kind:'text',text:'yes'},{kind:'option',optionId:'number_9'}])await expect(w.beeper.reply({protocolVersion:BEEPER_PROTOCOL,attentionRequestId:view.id,expectedRevision:1,responseId:crypto.randomUUID(),answer})).rejects.toThrow('BEEPER_OPEN_ORIGINAL');
 expect(w.store.get(view.id)?.state).toBe('pending');expect(w.terminal.inspectSession(w.session.id,VIBE).inputRevision).toBe(0);
},15000);
test('numbered shortcuts omit exits and secret input and reject duplicate numbers',()=>{
 expect(beeperWorkroomOptions(['1. Allow once','2. No, exit','3. Enter password']).map(o=>o.optionId)).toEqual(['number_1']);
 expect(beeperWorkroomOptions(['1. One','1. Two'])).toEqual([]);
});

function questionScreen(rows:string[]){
 const dir=mkdtempSync(join(tmpdir(),'beeper-question-context-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 const store=new BeeperStore(dir);cleanup.push(()=>store.close());let writes=0;
 const terminal:any={inspectSession:()=>({id:'session_01',targetId:'project_01',agent:'codex',state:'running',createdAt:new Date(1000).toISOString(),cwd:dir,inputRevision:0,outputCursor:1}),screenText:async()=>({rows,nextCursor:1}),activitySnapshot:()=>[{sessionId:'session_01',targetId:'project_01',agent:'codex',state:'needs-answer',since:1000,turn:0,source:'screen',exact:false,lastOutputAt:1000}],activityEvents:()=>({bootId:'boot_0001'}),perform:async()=>{writes++;throw Error('must not input an incomplete question');}};
 return {store,writes:()=>writes,beeper:new BeeperWorkroom(terminal,store,async()=>({cwd:dir,label:'fixture',validate:()=>{}}))};
}
test('a bounded question retains visible command context above its last fourteen lines',async()=>{
 const rows=['Command scope: deploy to the staging project only',...Array.from({length:17},(_,i)=>'Review detail '+i),'Do you want to proceed?','1. Yes, proceed once'];
 const w=questionScreen(rows),q=(await w.beeper.list()).questions[0]!;
 expect(q.prompt).toContain(rows[0]!);expect(q.prompt).toContain(rows.at(-1)!);
 expect(q.options.map(o=>o.optionId)).toEqual(['number_1']);expect(w.writes()).toBe(0);
});
test('a question beyond the display budget opens its original workroom and rejects a forged shortcut before claiming',async()=>{
 const rows=['Command scope: requires reviewing all details',...Array.from({length:28},(_,i)=>'Review '+i+': '+'x'.repeat(150)),'Do you want to proceed?','1. Yes, proceed once'];
 const w=questionScreen(rows),q=(await w.beeper.list()).questions[0]!;
 expect(q.options).toEqual([]);expect(q.prompt).toContain('원래 워크룸');expect(q.prompt.length).toBeLessThanOrEqual(4000);
 await expect(w.beeper.reply({protocolVersion:BEEPER_PROTOCOL,attentionRequestId:q.id,expectedRevision:q.revision,responseId:'response_long_01',answer:{kind:'option',optionId:'number_1'}})).rejects.toThrow('BEEPER_OPEN_ORIGINAL');
 expect(w.writes()).toBe(0);expect(w.store.get(q.id)?.state).toBe('pending');expect(w.store.reply('response_long_01')).toBeNull();
});
test('a PTY accepting zero bytes must never produce input-sent',async()=>{
 const root=mkdtempSync(join(tmpdir(),'beeper-zero-write-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const store=new BeeperStore(root);cleanup.push(()=>store.close());let revision=0;
 const summary={id:'session_01',targetId:'project_01',agent:'codex' as const,state:'running' as const,exitCode:null,createdAt:new Date(1000).toISOString(),cols:100,rows:28};
 const rows=['Do you trust the contents of this directory?','1. Yes, I trust this folder'];
 const terminal={inspectSession:()=>({...summary,cwd:root,inputRevision:revision,completedInputRevision:null,replyInputRevision:null,outputCursor:1,recentOutputCursor:0,lastOutputAt:1000}),screenText:async()=>({rows,nextCursor:1,cols:100,cursorRow:1,cursorCol:1,alternate:false}),activitySnapshot:()=>[{sessionId:'session_01',targetId:'project_01',agent:'codex',state:'needs-answer' as const,since:1000,turn:0,source:'screen' as const,exact:false,lastOutputAt:1000}],activityEvents:()=>({bootId:'boot_0001',cursor:1,reset:true,sessions:[],events:[]}),perform:async(_r:unknown,_authority:unknown,options:any)=>{await options.beforeInput();revision++;options.writeEffectGate(()=>0);return {session:summary};}};
 const beeper=new BeeperWorkroom(terminal,store,async()=>({cwd:root,label:'테스트 프로젝트',validate:()=>{}}));
 const q=(await beeper.list()).questions[0]!;
 expect((await beeper.reply({protocolVersion:BEEPER_PROTOCOL,attentionRequestId:q.id,expectedRevision:1,responseId:'response_01',answer:{kind:'option',optionId:'number_1'}})).state).toBe('unknown');
});
test('a stably cleared question releases its pending budget while receipts and unknown replies survive',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'beeper-settle-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 const store=new BeeperStore(dir);cleanup.push(()=>store.close());let answered=false;
 const summary={id:'session_01',targetId:'project_01',agent:'codex' as const,state:'running' as const,createdAt:new Date(1000).toISOString(),cols:100,rows:28};
 const terminal:any={inspectSession:()=>({...summary,cwd:dir,inputRevision:answered?1:0,outputCursor:answered?2:1}),screenText:async()=>({rows:answered?['READY']:['Do you trust the contents of this directory?','1. Yes, I trust this folder'],nextCursor:answered?2:1,cols:100}),activitySnapshot:()=>[{sessionId:summary.id,targetId:summary.targetId,agent:'codex',state:answered?'working':'needs-answer',since:1000,turn:answered?1:0,source:'screen',exact:false,lastOutputAt:1000}],activityEvents:()=>({bootId:'boot_0001',cursor:1,reset:true,sessions:[],events:[]}),perform:async()=>({})};
 const b=new BeeperWorkroom(terminal,store,async()=>({cwd:dir,label:'fixture',validate:()=>{}}));const q=(await b.list()).questions[0]!;
 const uncertain=b.host.publish('occurrence_unknown_02',store.get(q.id)!.binding);
 store.claim(q.id,1,'response_01','local_beeper','digest',Date.now());store.transition(q.id,'dispatching','input-sent');
 store.claim(uncertain.id,1,'response_02','local_beeper','digest',Date.now());store.transition(uncertain.id,'dispatching','unknown');
 answered=true;const result=await b.list();expect(store.get(q.id)?.state).toBe('resolved');expect(store.reply('response_01')?.question_id).toBe(q.id);
 expect(store.get(uncertain.id)?.state).toBe('unknown');expect(result.questions.find(v=>v.id===uncertain.id)?.state).toBe('unknown');
});

test('fresh prompts cannot hide an unknown delivery receipt at the inbox limit',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'beeper-priority-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 const store=new BeeperStore(dir);cleanup.push(()=>store.close());
 const sessions=Array.from({length:24},(_,i)=>({sessionId:'session_'+String(i).padStart(4,'0'),targetId:'project_01',agent:'codex' as const,state:'needs-answer' as const,since:1000,turn:0,source:'screen' as const,exact:false,lastOutputAt:1000}));
 const terminal:any={inspectSession:(id:string)=>({id,targetId:'project_01',agent:'codex',state:'running',createdAt:new Date(1000).toISOString(),cwd:dir,inputRevision:0,outputCursor:1}),screenText:async()=>({rows:['Do you trust the contents of this directory?','1. Yes, I trust this folder'],nextCursor:1}),activitySnapshot:()=>sessions,activityEvents:()=>({bootId:'boot_0001'}),perform:async()=>{throw Error('must not input');}};
 const b=new BeeperWorkroom(terminal,store,async()=>({cwd:dir,label:'fixture',validate:()=>{}}));
 const q=b.host.publish('occurrence_unknown_01',{targetId:'project_01',sessionId:'old_session_01',generation:'generation_01',inputRevision:0,questionHash:'a'.repeat(64)});
 store.claim(q.id,1,'response_unknown_01','local_beeper','digest',Date.now());store.transition(q.id,'dispatching','unknown');
 const result=await b.list();expect(result.questions).toHaveLength(24);expect(result.questions[0]).toMatchObject({id:q.id,state:'unknown',options:[]});
 expect(result.questions.filter(v=>v.state==='pending')).toHaveLength(23);expect(store.reply('response_unknown_01')?.question_id).toBe(q.id);
});

import {afterEach,expect,test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {appendFileSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {LiveDesktopComposer,type LiveDesktopTarget,type LiveDesktopTurn} from '../src/liveDesktopComposer';
import {LiveExternalInputBlocked} from '../src/liveExternalInput';
import {ManagedSessionFollowup} from '../src/managedSessionFollowup';
import type {ManagedSessionFollowupRequest} from '../src/managedSessionFollowupProtocol';
import {bindLiveClaudeTurn,bindLiveCodexTurn} from '../src/liveCodexTurn';
import {bindHermesLinkDelivery,bindHermesLiveTurn,HERMES_DESKTOP_BUNDLE,readHermesLiveConfiguration,readHermesLiveSessions,revealHermesLiveConversation} from '../src/liveHermesDesktop';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {submissionKey} from '../src/workroomSubmissions';
import {LiveReportPushHost} from '../src/liveReportPushHost';
import {livePushBindingMessage} from '../src/liveReportPushProtocol';
import {WorkroomThreadStore,type StoredWorkroomThread} from '../src/workroomThreadStore';
import {createScreenPushHandler,encodeFields,LABELS,hex,base64,type PushTarget} from '../supabase/functions/screen-push/protocol';
import {testKey,u64,nonceOf} from './screenPushTestKit';

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const clean of cleanups.splice(0).reverse())clean();});
function folder(){
 const root=mkdtempSync(join(tmpdir(),'live-delivery-'));
 cleanups.push(()=>rmSync(root,{recursive:true,force:true}));
 return root;
}
const target:LiveDesktopTarget={sessionId:'codex-thread-one',targetId:'project-one',bundleId:'com.openai.codex',title:'등록 프로젝트 패치',cwd:'/project'};
test('Hermes routes the exact project conversation and reads its newly completed reply',async()=>{
 const root=folder(),path=join(root,'state.db'),db=new Database(path);cleanups.push(()=>db.close());
 db.exec(`CREATE TABLE sessions (id TEXT,source TEXT,profile_name TEXT,archived INTEGER,hidden INTEGER,parent_session_id TEXT,title TEXT,cwd TEXT,model TEXT,last_activity_at REAL,started_at REAL,model_config TEXT);
   CREATE TABLE messages (id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,finish_reason TEXT,display_kind TEXT,active INTEGER);`);
 const id='hermes-session-one',title='원래 Hermes 대화',now=Date.now();
 const session=db.query("INSERT INTO sessions VALUES (?, 'desktop', ?, 0, 0, NULL, ?, ?, 'fixture-model', ?, ?, NULL)");
 session.run(id,'default',title,root,(now-1000)/1000,(now-1000)/1000);
 session.run('other-profile','private','다른 프로필 대화',root,(now-2000)/1000,(now-2000)/1000);
 const message=db.query('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, NULL, 1)');
 message.run(id,'assistant','기존 답변','stop');
 expect(readHermesLiveSessions(path,now).map(row=>[row.sessionId,row.threadTitle])).toEqual([[id,title]]);
 const chosen:LiveDesktopTarget={...target,bundleId:HERMES_DESKTOP_BUNDLE,sessionId:id,title,cwd:root,projectCwd:root};
 const userData=join(root,'hermes-window');
 const executable='/Applications/Hermes.app/Contents/MacOS/Hermes';
 let processId:number|null=87,active=true;
 const routes:string[][]=[];
 const reveal=(row=chosen,deliver:Parameters<typeof revealHermesLiveConversation>[4]=async(received,url)=>{
   routes.push([received.executable,`--user-data-dir=${received.projectUserData}`,url]);return 0;
 })=>revealHermesLiveConversation(path,row,()=>active,()=>processId===null?null:{pid:processId,executable,projectUserData:userData},deliver);
 expect(await reveal({...chosen,cwd:dirname(root)})).toBe(false);
 expect(await reveal({...chosen,sessionId:'other-profile',title:'다른 프로필 대화'})).toBe(false);
 expect(await reveal({...chosen,title:'이전 제목'})).toBe(false);
 processId=null;
 expect(await reveal()).toBe(false);
 expect(routes).toEqual([]);
 processId=87;
 expect(await reveal()).toBe(true);
 expect(routes).toEqual([[executable,`--user-data-dir=${userData}`,`hermes://open/${id}`]]);
 expect(await reveal(chosen,async()=>{processId=93;return 0;})).toBe(false);
 expect(await reveal(chosen,async()=>{active=false;return 0;})).toBe(false);
 expect(await reveal()).toBe(false);
 const log=join(root,'desktop.log');
 const row=(name:string)=>`[2026-11-26T16:49:20.221Z] [hermes] [deeplink] delivered open/${name}\n`;
 writeFileSync(log,row(id));
 let sent=0;
 const defaultWindow=()=>({pid:87,executable});
 const defaultReveal=(deliver:Parameters<typeof revealHermesLiveConversation>[4],logPath=log)=>
   revealHermesLiveConversation(path,chosen,()=>true,defaultWindow,deliver,
    sessionId=>bindHermesLinkDelivery(logPath,sessionId),async()=>{});
 expect(await defaultReveal(async()=>{sent++;return 0;},join(root,'missing.log'))).toBe(false);
 expect(sent).toBe(0);
 expect(await defaultReveal(async()=>{sent++;return 0;})).toBe(false); // The old delivery is outside the cursor.
 expect(await defaultReveal(async()=>{appendFileSync(log,row('other-profile'));return 0;})).toBe(false);
 expect(await defaultReveal(async()=>{appendFileSync(log,row(id).trimEnd());return 0;})).toBe(false);
 appendFileSync(log,'\n');
 expect(await defaultReveal(async(received,url)=>{
   expect(received.projectUserData).toBeUndefined();
   expect(url).toBe(`hermes://open/${id}`);
   appendFileSync(log,row(id));return 0;
 })).toBe(true);
 expect(await defaultReveal(async()=>{
   renameSync(log,log+'.old');writeFileSync(log,row(id).repeat(8));return 0;
 })).toBe(false);
 const settings=db.query('UPDATE sessions SET model_config=? WHERE id=?');
 const config=JSON.stringify({model:'fixture-model',reasoning_config:{enabled:true,effort:'ultra'},api_key:'private-fixture'});
 settings.run(config,id);settings.run(config,'other-profile');
 expect(readHermesLiveConfiguration(path,id,root)).toEqual({model:'fixture-model',effort:'ultra'});
 expect(readHermesLiveConfiguration(path,'other-profile',root)).toBeNull();
 expect(readHermesLiveConfiguration(path,id,dirname(root))).toBeNull();
 settings.run(config.replace('fixture-model','other-model'),id);
 expect(readHermesLiveConfiguration(path,id,root)).toBeNull();
 settings.run('{invalid',id);
 expect(readHermesLiveConfiguration(path,id,root)).toBeNull();
 expect(bindHermesLiveTurn(path,id,root,'다른 제목','후속 지시')).toBeNull();
 db.query('UPDATE sessions SET title=? WHERE id=?').run(title,'other-profile');
 expect(bindHermesLiveTurn(path,id,root,title,'후속 지시')).toBeNull();
 db.query('UPDATE sessions SET title=? WHERE id=?').run('다른 프로필 대화','other-profile');
 const turn=bindHermesLiveTurn(path,id,root,title,'후속 지시')!;
 expect(turn.read()).toMatchObject({accepted:false,completed:false});
 message.run('other-profile','assistant','다른 대화의 진행','stop');
 turn.beginSubmission?.();
 message.run(id,'user','후속 지시',null);
 message.run('other-profile','assistant','다른 답변','stop');
 expect(turn.read()).toMatchObject({accepted:true,completed:false});
 expect(bindHermesLiveTurn(path,id,root,title,'별도 지시')).toBeNull();
 message.run(id,'assistant','정확한 대화의 결과','stop');
 expect(turn.read()).toEqual({accepted:true,completed:true,output:'정확한 대화의 결과'});
 const stale=bindHermesLiveTurn(path,id,root,title,'같은 문구')!;
 message.run(id,'user','같은 문구',null);
 expect(()=>stale.beginSubmission?.()).toThrow();
 expect(stale.read().accepted).toBe(false);
});
test('Hermes local gateway retains desktop creation provenance without routing a CLI conversation',()=>{
 const root=folder(),path=join(root,'state.db'),db=new Database(path);cleanups.push(()=>db.close());
 db.exec(`CREATE TABLE sessions (id TEXT,source TEXT,created_source TEXT,profile_name TEXT,archived INTEGER,hidden INTEGER,parent_session_id TEXT,title TEXT,cwd TEXT,model TEXT,last_activity_at REAL,started_at REAL,model_config TEXT);
   CREATE TABLE messages (id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,finish_reason TEXT,display_kind TEXT,active INTEGER);`);
 const id='hermes-desktop-local',cliId='hermes-cli-local',duplicateId='hermes-desktop-duplicate',title='등록 프로젝트 Hermes';
 const now=Date.now(),at=(now-1000)/1000;
 const session=db.query("INSERT INTO sessions VALUES (?, 'local', ?, 'default', 0, 0, NULL, ?, ?, 'fixture-model', ?, ?, NULL)");
 session.run(id,'desktop',title,root,at,at);
 session.run(cliId,'cli',title,root,at,at);
 expect(readHermesLiveSessions(path,now).map(row=>row.sessionId)).toEqual([id]);
 expect(bindHermesLiveTurn(path,cliId,root,title,'후속 지시')).toBeNull();
 expect(readHermesLiveConfiguration(path,id,root)).toBeNull();
 session.run(duplicateId,'desktop',title,root,at,at);
 expect(bindHermesLiveTurn(path,id,root,title,'후속 지시')).toBeNull();
 db.query('UPDATE sessions SET title=? WHERE id=?').run('다른 데스크톱 대화',duplicateId);

 const turn=bindHermesLiveTurn(path,id,root,title,'후속 지시')!;
 turn.beginSubmission?.();
 const message=db.query('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, NULL, 1)');
 message.run(cliId,'user','후속 지시',null);
 message.run(cliId,'assistant','다른 대화의 답','stop');
 expect(turn.read()).toMatchObject({accepted:false,completed:false});
 message.run(id,'user','후속 지시',null);
 message.run(id,'assistant','원래 대화의 답','stop');
 expect(turn.read()).toEqual({accepted:true,completed:true,output:'원래 대화의 답'});
});
function desktop(chosen=target,checkBeforeReveal=false,turn?:LiveDesktopTurn){
 const journal=new WorkroomConversationJournal(folder());cleanups.push(()=>journal.close());
 const s={value:'',heading:chosen.title,conversationKey:chosen.nativeConversationKey,sendDigestOverride:undefined as string|undefined,witness:true,typed:0,pressed:0,released:0,reveals:0,keepVisible:true,active:true,takeOver:false,protectedForeground:false,accepted:true,resultUnavailable:false,wrongWindowAfterTyping:false,now:0,
  focused:true,focuses:0,paseoAgent:chosen.paseo?.paseo.agentId,paseoServer:chosen.paseo?.paseo.serverId,
  paseoDraftWitness:false,
  paseoServerAfterTyping:undefined as string|undefined,verifyBinding:undefined as (()=>Promise<boolean>)|undefined,
  afterType:undefined as (()=>void)|undefined,afterPress:undefined as ((draft:string)=>void)|undefined,hermesButton:undefined as string|undefined,inspectHermes:undefined as (()=>void)|undefined,
  nativeHermesControls:[] as {role:'button';name:string;ref:string;conversationKey?:string}[], nativeHermesPress:undefined as ((ref:string)=>void)|undefined};
 const host=new LiveDesktopComposer({
  journal:()=>journal, ...(checkBeforeReveal?{checkBeforeReveal:true as const,keepVisibleConversation:()=>s.keepVisible}:{}),
  reveal:async()=>{s.reveals++;if(checkBeforeReveal)s.heading=chosen.title;return true;},
  wait:async()=>{}, now:()=>s.now, turn:async()=>turn??{verifyBinding:s.verifyBinding,read:()=>({accepted:s.accepted,completed:false,output:'',...(s.resultUnavailable?{unavailable:true as const}:{})})},
  control:async()=>({
   observe:async()=>{if(s.protectedForeground)throw new LiveExternalInputBlocked('protected-foreground');
    const digest=s.conversationKey&&s.witness?createHash('sha256').update(s.value).digest('hex'):undefined;
    const value=s.conversationKey||s.paseoDraftWitness?s.value.trim().slice(0,160):s.value;
    return {success:true,observationId:crypto.randomUUID(),observation:{application:{id:crypto.randomUUID(),bundleId:chosen.bundleId},
    scope:{kind:'application',application:{bundleId:chosen.bundleId,pid:87,processStart:'12345'}},paseoAgentId:s.paseoAgent,paseoServerId:s.paseoServer,
    ...(s.paseoDraftWitness?{paseoDraftDigest:createHash('sha256').update(s.value).digest('hex')}:{}),
    elements:[{role:'window',name:'Agent'},{role:'heading',name:s.heading},
      {role:'textarea',...(s.conversationKey?{name:'프롬프트'}:{}),focused:s.focused,ref:'e1',value,conversationKey:s.conversationKey,draftDigest:digest},
      ...(s.paseoAgent?[{role:'button',name:`AgentsToZ composer ${s.paseoServer} ${s.paseoAgent}`,ref:'e3'}]:[]),
      ...(s.hermesButton?[{role:'button',name:s.hermesButton,ref:'e4'}]:[]),
      ...s.nativeHermesControls,
      {role:'button',name:s.conversationKey?'보내기':'Send',ref:'e2',conversationKey:s.conversationKey,draftDigest:s.sendDigestOverride??digest}]}};},
   type:async(_snapshot,_ref,id,text)=>{
    s.typed++;s.value=text;s.afterType?.();
    if(s.wrongWindowAfterTyping)s.heading='다른 대화';
    if(s.paseoServerAfterTyping)s.paseoServer=s.paseoServerAfterTyping;
    return {receipt:{requestId:id,state:'confirmed'}};
   },
   press:async(_snapshot,ref,id)=>{if(ref==='e3'){s.focuses++;s.focused=true;}else if(ref==='e4'){s.inspectHermes?.();}else if(s.nativeHermesControls.some(button=>button.ref===ref)){s.nativeHermesPress?.(ref);}else{s.pressed++;if(!s.takeOver)s.afterPress?.(s.value);}return {receipt:{requestId:id,state:s.takeOver?'refused':'confirmed'}};},
   release:()=>{s.released++;},
  }),
 });
 const send=(id='request-one',text='테스트 이어서 실행')=>host.send('one-phone',chosen,id,text,()=>s.active);
 const receipt=(id='request-one')=>journal.submission(submissionKey({owner:'live-external-desktop:one-phone',sessionId:chosen.sessionId},id));
 return {s,send,host,receipt};
}

test('managed follow-up sends once through the Codex composer and reads its original rollout, without model changes',async()=>{
 const local=folder(),path=join(local,'known-codex-rollout.jsonl'),chosen={...target,cwd:local};
 const text='Check only this existing conversation.';
 const event=(type:string,payload:object)=>JSON.stringify({type,payload})+'\n';
 writeFileSync(path,event('session_meta',{id:chosen.sessionId,cwd:local,originator:'Codex Desktop',model_provider:'openai'})+
   event('event_msg',{type:'agent_message',message:'old assistant answer'}));
 const reader=bindLiveCodexTurn(path,chosen.sessionId,local,text)!;
 let configurationAttempts=0;
 const desktopFixture=desktop(chosen,false,{...reader,configure:async()=>{configurationAttempts++;return null;}});
 desktopFixture.s.afterPress=draft=>{
  appendFileSync(path,event('event_msg',{type:'task_started',turn_id:'grok-turn'})+
    event('event_msg',{type:'user_message',message:draft}));
 };
 const journal=new WorkroomConversationJournal(local);
 cleanups.push(()=>journal.close());
 const followup=new ManagedSessionFollowup(()=>journal);
 cleanups.push(()=>followup.dispose());
 const address={sessionNumber:'atzs_'+'b'.repeat(32),requestId:'original-grok-request'};
 const send=(active:()=>boolean)=>desktopFixture.host.send('grok',chosen,address.requestId,text,active,{configure:false});
 const perform=(input:ManagedSessionFollowupRequest)=>followup.perform('grok','registered-project','project-root',input,()=>true,send);
 const prompt={operation:'send',...address,text} as const;
 const result={operation:'result',...address} as const;
 expect(perform(prompt).state).toBe('submitting');
 expect(perform(prompt).state).toBe('submitting');
 for(let step=0;step<10&&!perform(result).accepted;step++)await Bun.sleep(0);
 expect(perform(result)).toMatchObject({accepted:true,state:'observing'});
 expect(perform(result)).not.toHaveProperty('output');
 appendFileSync(path,event('event_msg',{type:'agent_message',message:'answer from this rollout'})+
   event('event_msg',{type:'task_complete',turn_id:'grok-turn',last_agent_message:'answer from this rollout'}));
 expect(perform(result)).toMatchObject({accepted:true,state:'completed',output:'answer from this rollout'});
 expect(perform(prompt).state).toBe('completed');
 expect(desktopFixture.s.typed).toBe(1);
 expect(desktopFixture.s.pressed).toBe(1);
 expect(configurationAttempts).toBe(0);
});

test('a desktop interruption presses only the original conversation’s single native Stop control',async()=>{
 const chosen:LiveDesktopTarget={...target,bundleId:'com.anthropic.claudefordesktop',nativeConversationKey:'target-conversation'};
 const {host,s}=desktop(chosen);
 const pressed:string[]=[];
 s.nativeHermesPress=ref=>{pressed.push(ref);};
 s.nativeHermesControls=[{role:'button',name:'Stop generating',ref:'wrong',conversationKey:'wrong-conversation'}];
 const interrupt=()=>host.interrupt('project-operator',chosen,crypto.randomUUID(),()=>s.active);
 expect(await interrupt()).toBe('not-sent');
 s.nativeHermesControls.push({role:'button',name:'Stop generating',ref:'exact',conversationKey:chosen.nativeConversationKey});
 expect(await interrupt()).toBe('interrupt-requested');
 s.nativeHermesControls.push({role:'button',name:'Stop response',ref:'also-matches',conversationKey:chosen.nativeConversationKey});
 expect(await interrupt()).toBe('not-sent');
 expect(pressed).toEqual(['exact']);
 expect(s.typed).toBe(0);
 expect(s.released).toBe(3);
});

test.each(['applied','missing-readback','other-conversation','changed-before-send','auto-off','stale-catalog','duplicate-title','unrecorded','unrecorded-without-witness','remote-witness','expired-witness','replaced-witness','model-auto-off'] as const)(
 'Hermes Live fences configuration and the reviewed request together (%s)',async scenario=>{
  const root=folder(),path=join(root,'state.db'),db=new Database(path);cleanups.push(()=>db.close());
  db.exec(`CREATE TABLE sessions (id TEXT,source TEXT,profile_name TEXT,archived INTEGER,hidden INTEGER,parent_session_id TEXT,title TEXT,cwd TEXT,model TEXT,model_config TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,finish_reason TEXT,display_kind TEXT,active INTEGER);`);
  const sessionId='hermes-pair-session',other='hermes-other-session',title='원래 Hermes 대화',now=Date.now();
  const before='claude-opus-5-5',after='claude-sonnet-5-5',provider='anthropic';
  const config=(model:string,effort:string)=>JSON.stringify({model,provider,reasoning_config:{enabled:true,effort}});
  const insert=db.query("INSERT INTO sessions VALUES (?, 'desktop', 'default', 0, 0, NULL, ?, ?, ?, ?)");
  const needsWitness=['unrecorded','unrecorded-without-witness','remote-witness','expired-witness','replaced-witness'].includes(scenario);
  const initialConfig=needsWitness?JSON.stringify({reasoning_config:{enabled:true,effort:'high'}}):config(before,'high');
  insert.run(sessionId,title,root,before,initialConfig);
  insert.run(other,scenario==='duplicate-title'?title:'다른 Hermes 대화',root,before,config(before,'high'));
  const settings=db.query('UPDATE sessions SET model=?,model_config=? WHERE id=?');
  const message=db.query('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, NULL, 1)');
  message.run(sessionId,'assistant','기존 답변','stop');
  writeFileSync(join(root,'provider_models_cache.json'),JSON.stringify({[provider]:{
    at:now/1000-(scenario==='stale-catalog'?3_601:0),fp:'a123467890abcdef',models:[before,after],
  }}));
  const text='Fix the typo',name='hermes-live-pair-one';
  const chosen={...target,bundleId:HERMES_DESKTOP_BUNDLE,sessionId,title,cwd:root};
  const turn=bindHermesLiveTurn(path,sessionId,root,title,text,{home:root,automatic:()=>scenario!=='auto-off',modelAuto:()=>scenario!=='model-auto-off',wait:async()=>{},now:()=>now});
  if(scenario==='duplicate-title'){expect(turn).toBeNull();return;}
  const f=desktop(chosen,true,turn!);
  const sent:string[]=[];
  let inspected=0;
  if(needsWitness&&scenario!=='unrecorded-without-witness'){
    const address=`AgentsToZ Hermes ${sessionId} ${scenario==='remote-witness'?'other':'local'}`;
    f.s.hermesButton=`${address} refresh`;
    if(scenario==='unrecorded')f.s.heading='HERMES DESKTOP';
    f.s.inspectHermes=()=>{
      inspected++;
      expect(f.receipt(name)?.state).toBe('write_started');
      f.s.hermesButton=`${address} ${before} ${provider} aabbccddeeff ${Date.now()+(scenario==='expired-witness'?-1:6000)}`;
    };
  }
  f.s.afterPress=draft=>{
    sent.push(draft);f.s.value='';
    expect(f.receipt(name)?.state).toBe('write_started');
    if(draft.startsWith('/model ')){
      // 「모델 자동」 off: the same command keeps the running model and changes only the reasoning level.
      if(scenario==='model-auto-off')settings.run(before,config(before,'low'),sessionId);
      else if(scenario!=='missing-readback')settings.run(after,config(after,'low'),scenario==='other-conversation'?other:sessionId);
    }else message.run(sessionId,'user',draft,null);
  };
  if(scenario==='changed-before-send')f.s.afterType=()=>{
    if(f.s.value===text)settings.run(after,config(after,'medium'),sessionId);
  };
  if(scenario==='replaced-witness')f.s.afterType=()=>{f.s.hermesButton=f.s.hermesButton?.replace('aabbccddeeff','112233445566');};
  const run=()=>f.send(name,text);
  if(scenario==='missing-readback'||scenario==='other-conversation'||scenario==='changed-before-send'||scenario==='replaced-witness'){
    await expect(run()).rejects.toThrow(scenario==='changed-before-send'?'대화 설정이 바뀌었습니다':scenario==='replaced-witness'?'설정을 보낼 같은 대화':'요청한 모델과 에포트');
    expect(f.receipt(name)?.state).toBe(scenario==='changed-before-send'?'rejected':'unknown');
    await expect(run()).rejects.toThrow('이미 처리됐거나 결과가 미확정');
  }else{
    const result=await run();
    expect(result?.read().accepted).toBe(true);
    expect(result?.configurationSelection).toEqual(scenario==='applied'||scenario==='unrecorded'?{model:after,effort:'low',previousModel:before,previousEffort:'high'}
      :scenario==='model-auto-off'?{model:before,effort:'low',previousModel:before,previousEffort:'high'}:undefined);
    expect(await run()).toBeUndefined();
  }
  const command=`/model ${after} --provider ${provider} --session --reasoning low`;
  expect(inspected).toBe(['unrecorded','expired-witness','replaced-witness'].includes(scenario)?1:0);
  if(scenario==='unrecorded')expect(f.s.reveals).toBe(0);
  expect(sent).toEqual(scenario==='model-auto-off'?[`/model ${before} --provider ${provider} --session --reasoning low`,text]:
    scenario==='applied'||scenario==='unrecorded'?[command,text]:
    ['auto-off','stale-catalog','unrecorded-without-witness','remote-witness','expired-witness'].includes(scenario)?[text]:
    scenario==='replaced-witness'?[]:[command]);
  expect(await f.send('policy-blocks-user-slash',command).catch(error=>error)).toBeInstanceOf(LiveExternalInputBlocked);
 });

test.each(['verified','refresh-after-write','changed-after-draft'] as const)('Hermes native effort keeps the original model and checks the receipt before sending (%s)',async scenario=>{
 const root=folder(),path=join(root,'state.db'),db=new Database(path);cleanups.push(()=>db.close());
 db.exec(`CREATE TABLE sessions (id TEXT,source TEXT,created_source TEXT,profile_name TEXT,archived INTEGER,hidden INTEGER,parent_session_id TEXT,title TEXT,cwd TEXT,model TEXT,model_config TEXT);
   CREATE TABLE messages (id INTEGER PRIMARY KEY,session_id TEXT,role TEXT,content TEXT,finish_reason TEXT,display_kind TEXT,active INTEGER);`);
 const sessionId=`local-${'a'.repeat(64)}`,title='원래 Hermes 대화',model='claude-sonnet-5-5',text='Fix the typo';
 db.query("INSERT INTO sessions VALUES (?, 'local', 'desktop', 'default', 0, 0, NULL, ?, ?, ?, NULL)").run(sessionId,title,root,model);
 const message=db.query('INSERT INTO messages VALUES (NULL, ?, ?, ?, ?, NULL, 1)');
 message.run(sessionId,'assistant','이전 답변','stop');
 const turn=bindHermesLiveTurn(path,sessionId,root,title,text,{home:root,automatic:()=>true})!;
 const f=desktop({...target,bundleId:HERMES_DESKTOP_BUNDLE,sessionId,title,cwd:root},true,turn);
 const address=`AgentsToZ Hermes ${sessionId} local`;
 const button=(ref:string,name:string)=>({role:'button' as const,ref,name:`${address} ${name}`});
 const reader=button('native-read','inspect-effort');
 const afterRead=(effort:string,nonce:string)=>[
  reader,button('native-status',`effort ${model} anthropic ${effort} ${nonce} ${Date.now()+6000}`),
  button('native-low',`set-effort low ${nonce}`),
 ];
 f.s.nativeHermesControls=[reader];
 let reads=0,writes=0;
 f.s.nativeHermesPress=ref=>{
  if(ref==='native-read'){
   reads++;
   f.s.nativeHermesControls=writes?afterRead('low','112233445566'):afterRead('high','aabbccddeeff');
  }
  if(ref==='native-low'){
   writes++;
   f.s.nativeHermesControls=scenario==='refresh-after-write'?[reader]:afterRead('low','112233445566');
  }
 };
 f.s.afterType=()=>{if(scenario==='changed-after-draft')f.s.nativeHermesControls=afterRead('high','223344556677');};
 f.s.afterPress=draft=>message.run(sessionId,'user',draft,null);

 if(scenario==='changed-after-draft'){
  await expect(f.send('native-effort',text)).rejects.toThrow('에포트 확인이 만료되거나 바뀌었습니다');
  expect(f.s.pressed).toBe(0);
 }else{
  const result=await f.send('native-effort',text);
  expect(result?.configurationSelection).toEqual({model,effort:'low',previousModel:model,previousEffort:'high'});
  expect(result?.read().accepted).toBe(true);
  expect(f.s.pressed).toBe(1);
 }
 expect(writes).toBe(1);
 expect(reads).toBe(scenario==='refresh-after-write'?2:1);
 expect(f.s.typed).toBe(1);
});

test('Paseo focuses only the verified empty original composer before typing',async()=>{
 const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92';
 const serverId='srv_original';
 const f=desktop({...target,bundleId:'sh.paseo.desktop',paseo:{paseo:{agentId,serverId}} as NonNullable<LiveDesktopTarget['paseo']>});
 f.s.focused=false;f.s.paseoAgent='different-agent';
 await expect(f.send('missing')).rejects.toBeInstanceOf(LiveExternalInputBlocked);
 f.s.paseoAgent=agentId;f.s.paseoServer='srv_otherhost';
 await expect(f.send('wrong-host')).rejects.toBeInstanceOf(LiveExternalInputBlocked);
 f.s.paseoServer=serverId;f.s.value='기존 초안';
 await expect(f.send('has-draft')).rejects.toBeInstanceOf(LiveExternalInputBlocked);
 expect([f.s.focuses,f.s.typed,f.s.pressed]).toEqual([0,0,0]);
 f.s.value='';
 expect(await f.send()).toBeDefined();
 expect([f.s.focuses,f.s.typed,f.s.pressed]).toEqual([1,1,1]);
});

test('Paseo never sends a drafted message after the same conversation ID switches hosts',async()=>{
 const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92';
 const serverId='srv_original';
 const f=desktop({...target,bundleId:'sh.paseo.desktop',paseo:{paseo:{agentId,serverId}} as NonNullable<LiveDesktopTarget['paseo']>});
 f.s.paseoServerAfterTyping='srv_otherhost';
 await expect(f.send()).rejects.toThrow('초안 또는 보낼 대화가 바뀌었습니다.');
 expect([f.s.typed,f.s.pressed]).toEqual([1,0]);
 expect(f.receipt()?.state).toBe('unknown');
});

test.each(['exact','changed-tail','missing-after-type','old-Control'] as const)(
 'Paseo sends a multiline instruction only with the full original draft witness (%s)',async scenario=>{
  const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92',serverId='srv_original';
  const f=desktop({...target,bundleId:'sh.paseo.desktop',paseo:{paseo:{agentId,serverId}} as NonNullable<LiveDesktopTarget['paseo']>});
  const instruction=`이 작업의 결과를 확인해 주세요. ${'추가 검증 항목 '.repeat(25)}\n그리고 마지막에 A를 적으세요.`;
  const sent:string[]=[];
  f.s.paseoDraftWitness=scenario!=='old-Control';
  f.s.afterPress=draft=>sent.push(draft);
  f.s.afterType=()=>{
   if(scenario==='changed-tail')f.s.value=f.s.value.replace('A를','B를');
   if(scenario==='missing-after-type')f.s.paseoDraftWitness=false;
  };
  if(scenario==='exact'){
   await expect(f.send('long',instruction)).resolves.toBeDefined();
   expect(sent).toEqual([instruction]);
  }else{
   await expect(f.send('long',instruction)).rejects.toThrow(scenario==='old-Control'?'Control을 업데이트':'초안 또는 보낼 대화');
   expect(sent).toEqual([]);
   expect(f.s.typed).toBe(scenario==='old-Control'?0:1);
  }
 });

test('Paseo stops a linked workspace request if its registration changes before typing or sending',async()=>{
 const agentId='3ee8b689-1893-43e3-bdcb-d2b43494ca92';
 const serverId='srv_original';
 const f=desktop({...target,bundleId:'sh.paseo.desktop',paseo:{paseo:{agentId,serverId}} as NonNullable<LiveDesktopTarget['paseo']>});
 f.s.verifyBinding=async()=>false;
 await expect(f.send('before-typing')).rejects.toThrow('작업공간 연결이 변경되었습니다.');
 expect([f.s.typed,f.s.pressed]).toEqual([0,0]);
 expect(f.receipt('before-typing')).toBeFalsy();

 f.s.verifyBinding=async()=>f.s.typed===0;
 const prompt='등록이 해제되면 이 초안을 보냅니다?';
 await expect(f.send('before-send',prompt)).rejects.toThrow('원래 작성창에 남은 초안을 확인하세요.');
 expect(f.s.value).toBe(prompt);
 expect([f.s.typed,f.s.pressed]).toEqual([1,0]);
 expect(f.receipt('before-send')?.state).toBe('rejected');
});

test('Hermes leaves an existing draft open and skips navigation when already in the original conversation',async()=>{
 const f=desktop({...target,bundleId:HERMES_DESKTOP_BUNDLE},true);
 f.s.heading='다른 대화';
 f.s.value='사람이 쓰는 중';
 await expect(f.send()).rejects.toThrow('빈 입력창');
 expect([f.s.reveals,f.s.typed,f.s.pressed]).toEqual([0,0,0]);
 f.s.value='';
 await f.send('request-two');
 expect([f.s.reveals,f.s.typed,f.s.pressed]).toEqual([1,1,1]);
 f.s.value='';
 await f.send('request-three');
 expect([f.s.reveals,f.s.typed,f.s.pressed]).toEqual([1,2,2]);
 f.s.value='';
 f.s.keepVisible=false;
 await f.send('request-four');
 expect([f.s.reveals,f.s.typed,f.s.pressed]).toEqual([2,3,3]);
});

test('a matching Claude title alone cannot type into a different local conversation',async()=>{
 const key='a'.repeat(64);
 const f=desktop({...target,bundleId:'com.anthropic.claudefordesktop',nativeConversationKey:key});
 f.s.conversationKey='b'.repeat(64);
 await expect(f.send()).rejects.toBeInstanceOf(LiveExternalInputBlocked);
 expect([f.s.typed,f.s.pressed]).toEqual([0,0]);
 f.s.conversationKey=key;
 await f.send('request-two');
 expect([f.s.typed,f.s.pressed]).toEqual([1,1]);
});

test('Claude Desktop reads back the full localized draft before pressing Send',async()=>{
 const f=desktop({...target,bundleId:'com.anthropic.claudefordesktop',nativeConversationKey:'a'.repeat(64)});
 const text='첫 번째 작업을 정리해 주세요.\n'+'다음 요청을 검토하세요. '.repeat(40).trim();
 await f.send('request-long',text);
 expect(f.s.value).toBe(text);
 expect([f.s.typed,f.s.pressed]).toEqual([1,1]);
});

test('Claude Desktop requires the native draft witness and treats whitespace as an existing draft',async()=>{
 const f=desktop({...target,bundleId:'com.anthropic.claudefordesktop',nativeConversationKey:'a'.repeat(64)});
 f.s.witness=false;
 await expect(f.send('request-unproven')).rejects.toThrow('빈 입력창');
 f.s.witness=true;f.s.value=' ';
 await expect(f.send('request-whitespace')).rejects.toThrow('빈 입력창');
 expect([f.s.typed,f.s.pressed]).toEqual([0,0]);
 f.s.value='';f.s.sendDigestOverride='b'.repeat(64);
 await expect(f.send('request-mismatched')).rejects.toThrow('초안 또는');
 expect([f.s.typed,f.s.pressed]).toEqual([1,0]);
});

test('the scoped composer types and presses once on the original conversation, keeping a lost reply idempotent',async()=>{
 const f=desktop();
 expect(await f.send()).toBeDefined();
 expect(await f.send()).toBeUndefined();
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([1,1,1]);
});

test('a late desktop receipt releases Control immediately and settles the original request once',async()=>{
 const f=desktop();f.s.accepted=false;
 const turn=(await f.send())!;
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([1,1,1]);
 expect(turn.read()).toMatchObject({accepted:false,completed:false});
 expect(f.receipt()?.state).toBe('write_started');
 await expect(f.send()).rejects.toThrow('미확정');
 await expect(f.send('other-request')).rejects.toThrow('이전 입력이 미확정');
 // More than the old synchronous observation window, while the native receipt is still eligible.
 f.s.now=10_000;f.s.accepted=true;
 expect(turn.read()).toMatchObject({accepted:true,completed:false});
 expect(f.receipt()?.state).toBe('written');
 expect(await f.send()).toBeUndefined();
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([1,1,1]);
});

test('a late native receipt stays accepted if a newer message ends observation of the reply',async()=>{
 const f=desktop();f.s.accepted=false;
 const turn=(await f.send())!;
 f.s.accepted=true;
 f.s.resultUnavailable=true;
 expect(turn.read()).toEqual({accepted:true,completed:false,output:'',unavailable:true});
 expect(f.receipt()?.state).toBe('written');
 expect(await f.send()).toBeUndefined();
 expect([f.s.typed,f.s.pressed]).toEqual([1,1]);
});

test.each(['timeout','ended'] as const)('an unconfirmed desktop request stays fenced after %s',async(reason)=>{
 const f=desktop();f.s.accepted=false;
 const turn=(await f.send())!;
 if(reason==='ended')turn.abandonConfirmation?.();
 else f.s.now=20_000;
 f.s.accepted=true;
 expect(turn.read()).toMatchObject({accepted:false,unavailable:true});
 expect(f.receipt()?.state).toBe('unknown');
 await expect(f.send()).rejects.toThrow('미확정');
 await expect(f.send('other-request')).rejects.toThrow('이전 입력이 미확정');
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([1,1,1]);
});

test('a Control refusal before typing performs no input and permits a new human confirmation',async()=>{
 const f=desktop();f.s.protectedForeground=true;
 await expect(f.send()).rejects.toThrow('protected-foreground');
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([0,0,1]);
 f.s.protectedForeground=false;
 expect(await f.send()).toBeDefined();
 expect([f.s.typed,f.s.pressed]).toEqual([1,1]);
});

test('Control takeover after drafting leaves the unsent text with the person',async()=>{
 const f=desktop();f.s.takeOver=true;
 await expect(f.send()).rejects.toThrow('남은 초안');
 expect(f.s.value).toBe('테스트 이어서 실행');
 f.s.takeOver=false;
 await expect(f.send('review-again')).rejects.toThrow('빈 입력창');
 expect([f.s.typed,f.s.pressed,f.s.released]).toEqual([1,1,2]);
});

test('a human draft or a different conversation is preserved and never sent',async()=>{
 const f=desktop();f.s.value='내 초안';
 await expect(f.send()).rejects.toThrow('빈 입력창');
 expect([f.s.value,f.s.typed,f.s.pressed]).toEqual(['내 초안',0,0]);
 f.s.value='';f.s.wrongWindowAfterTyping=true;
 await expect(f.send()).rejects.toThrow('원래 대화');
 await expect(f.send('second-request')).rejects.toThrow('미확정');
 expect([f.s.typed,f.s.pressed]).toEqual([1,0]);
});

test('Codex reports submission and completion for only the matching new user turn',()=>{
 const path=join(folder(),'rollout.jsonl'), write=(row:unknown)=>appendFileSync(path,JSON.stringify(row)+'\n');
 writeFileSync(path,'');
 write({type:'session_meta',payload:{id:'session-one',cwd:'/project',originator:'Codex Desktop',model_provider:'openai'}});
 const turn=bindLiveCodexTurn(path,'session-one','/project','해당 검사만 실행')!;
 expect(turn.read().accepted).toBe(false);
 turn.beginSubmission?.();
 write({type:'event_msg',payload:{type:'task_started',turn_id:'turn-one'}});
 write({type:'event_msg',payload:{type:'user_message',message:'해당 검사만 실행'}});
 expect(turn.read()).toMatchObject({accepted:true,completed:false});
 write({type:'event_msg',payload:{type:'task_complete',turn_id:'other-turn',last_agent_message:'다른 결과'}});
 expect(turn.read().completed).toBe(false);
 write({type:'event_msg',payload:{type:'task_complete',turn_id:'turn-one',last_agent_message:'검사 통과'}});
 expect(turn.read()).toEqual({accepted:true,completed:true,output:'검사 통과'});
 const stale=bindLiveCodexTurn(path,'session-one','/project','같은 문구')!;
 write({type:'event_msg',payload:{type:'task_started',turn_id:'other-person'}});
 write({type:'event_msg',payload:{type:'user_message',message:'같은 문구'}});
 expect(()=>stale.beginSubmission?.()).toThrow();
 expect(stale.read().accepted).toBe(false);
});

test('a provider turn that starts while the draft is filled leaves the draft without pressing Send',async()=>{
 const path=join(folder(),'rollout.jsonl'),text='테스트 이어서 실행';
 const write=(row:unknown)=>appendFileSync(path,JSON.stringify(row)+'\n');
 write({type:'session_meta',payload:{id:target.sessionId,cwd:target.cwd,originator:'Codex Desktop',model_provider:'openai'}});
 const turn=bindLiveCodexTurn(path,target.sessionId,target.cwd,text)!;
 const f=desktop(target,false,turn);
 f.s.afterType=()=>{
  write({type:'event_msg',payload:{type:'task_started',turn_id:'elsewhere'}});
  write({type:'event_msg',payload:{type:'user_message',message:text}});
 };
 await expect(f.send()).rejects.toBeInstanceOf(LiveExternalInputBlocked);
 expect([f.s.typed,f.s.pressed,f.s.released,f.s.value]).toEqual([1,0,1,text]);
 expect(f.receipt()?.state).toBe('rejected');
 expect(turn.read().accepted).toBe(false);
});

test('an Orca Claude result must belong to the newly submitted prompt and its transcript chain',()=>{
 const path=join(folder(),'claude.jsonl'),write=(row:object)=>appendFileSync(path,JSON.stringify({sessionId:'one-session',cwd:'/project',...row})+'\n');
 write({type:'user',uuid:'old',message:{content:'지난 지시'}});
 const turn=bindLiveClaudeTurn(path,'one-session','/project','새 지시')!;
 turn.beginSubmission();
 write({type:'user',uuid:'input',message:{content:'새 지시'}});
 write({type:'assistant',uuid:'other',parentUuid:'old',perTurnEffort:'low',message:{model:'claude-sonnet-5-5',stop_reason:'end_turn',content:[{type:'text',text:'지난 지시 결과'}]}});
 expect(turn.read()).toEqual({accepted:true,completed:false,output:''});
 write({type:'assistant',uuid:'tools',parentUuid:'input',perTurnEffort:'high',message:{model:'claude-opus-5-5',stop_reason:'tool_use',content:[]}});
 write({type:'assistant',uuid:'answer',parentUuid:'tools',message:{model:'claude-opus-5-5',stop_reason:'end_turn',content:[{type:'text',text:'새 지시 결과'}]}});
 expect(turn.read()).toEqual({accepted:true,completed:true,output:'새 지시 결과',configurationRuntime:{model:'claude-opus-5-5',effort:'high'}});
});

test('Orca follow-up cannot claim the same prompt written while it was waiting to send',()=>{
 const path=join(folder(),'claude.jsonl');
 const write=(row:object)=>appendFileSync(path,JSON.stringify({sessionId:'one-session',cwd:'/project',...row})+'\n');
 write({type:'user',uuid:'old',message:{content:'지난 지시'}});
 const turn=bindLiveClaudeTurn(path,'one-session','/project','새 지시')!;
 write({type:'user',uuid:'manual',message:{content:'새 지시'}});
 write({type:'assistant',uuid:'answer',parentUuid:'manual',message:{stop_reason:'end_turn',content:'사람이 실행한 결과'}});
 expect(turn.read().accepted).toBe(false);
 expect(()=>turn.beginSubmission()).toThrow('대화 기록이 변경되었습니다');
 expect(turn.read().completed).toBe(false);
});

test('the signed phone binding is one use, scoped to its pairing and revoked before a report leaves',async()=>{
 const root=folder(),outbox=join(root,'push'),now=Date.now();
 const store=new WorkroomThreadStore(root,{read:async()=>Buffer.alloc(32,6),create:async()=>Buffer.alloc(32,6)});
 const mac='a'.repeat(64),first='device:host-one:internet:first-phone',second='device:host-one:internet:other-phone';
 let allowed=true,nowMs=now,grants=[first,second].map(owner=>({owner,targets:['target-one'],expiresAt:new Date(now+120000).toISOString()}));
 const host=new LiveReportPushHost({store,root:outbox,fingerprint:async()=>mac,grants:()=>grants,now:()=>nowMs});
 const device=await testKey('Live push phone'),request=await host.request(first,{operation:'prepare'},()=>allowed);
 if(request.state!=='challenge')throw Error('expected challenge');
 const signature=await device.sign(new TextEncoder().encode(livePushBindingMessage(mac,request.nonce)));
 const enable={operation:'enable' as const,nonce:request.nonce,deviceKey:hex(device.publicKey),signature:hex(signature)};
 await expect(host.request(second,enable,()=>true)).rejects.toThrow('다시 시작');
 expect(await host.request(first,enable,()=>allowed)).toEqual({state:'enabled',mac});
 await expect(host.request(first,enable,()=>allowed)).rejects.toThrow('다시 시작');
 nowMs+=10;
 const time=new Date(nowMs).toISOString();
 const record:StoredWorkroomThread={id:'report-one',owner:first,targetId:'target-one',fingerprint:'fixture',bootId:'fixture',intentHash:'fixture',messages:[],
  title:'비공개 프로젝트',agent:'codex',sessionId:'session-one',state:'completed',revision:1,createdAt:time,updatedAt:time,
  reportMode:'live',completionReport:{at:time,sessionId:'session-one',messageIds:['test-message']}};
 await store.mutate(record.id,()=>true,()=>({record,value:null}));
 await store.mutate('report-foreign',()=>true,()=>({record:{...record,id:'report-foreign',owner:second},value:null}));
 await store.mutate('report-revoked',()=>true,()=>({record:{...record,id:'report-revoked',targetId:'revoked-project'},value:null}));
 await host.tick();await host.tick();
 const files=readdirSync(outbox);
 expect(files).toHaveLength(1);
 const body=JSON.parse(readFileSync(join(outbox,files[0]!),'utf8'));
 expect(body).toEqual({mac,device:hex(device.fingerprint),report:'report-one',at:nowMs,nonce:files[0]!.slice(0,-5)});
 await store.mutate('report-later',()=>true,()=>({record:{...record,id:'report-later'},value:null}));
 grants=[];allowed=false;
 await host.tick();
 expect(readdirSync(outbox)).toEqual(files);
});

test('APNs receives a signed, opaque wake notice addressed only to the bound phone and never twice',async()=>{
 const mac=await testKey('Live push Mac'),phone=await testKey('bind phone'),other=await testKey('other phone'),now=Date.now();
 const utf=(s:string)=>new TextEncoder().encode(s);
 const message=encodeFields([utf(LABELS.live),mac.publicKey,phone.fingerprint,utf('report-one'),u64(now-200),u64(now),nonceOf(1)]);
 const sent:{token:string;body:string;collapse:string}[]=[];
 const topic='com.intenet.agentstoz.mobile';
 const row=(who:string,token:string):PushTarget=>({deviceID:who,token,environment:'production',topic});
 let replay=false;
 const handler=createScreenPushHandler({now:()=>now,allowedTopics:[topic],
  rpc:async(name,args)=>{
   if(name==='portmgr_screen_push_admit'){if(replay)return 'replayed';replay=true;return 'ok';}
   expect(args.p_devices).toEqual([hex(phone.fingerprint)]);
   return [row(hex(phone.fingerprint),'ab'.repeat(32)),row(hex(other.fingerprint),'cd'.repeat(32))];
  },
  apns:{send:async(target,payload,_expiry,collapseId)=>{sent.push({token:target.token,body:payload,collapse:collapseId});return {status:200};}},
 });
 const signature=await mac.sign(message);
 const post=()=>handler(new Request('http://local.test',{method:'POST',body:JSON.stringify({type:'live-report',message:base64(message),signature:base64(signature)})}));
 expect((await post()).status).toBe(200);expect((await post()).status).toBe(409);
 expect(sent).toHaveLength(1);
 expect(sent[0]?.token).toBe('ab'.repeat(32));
 expect(JSON.parse(sent[0]!.body)).toMatchObject({agentstozLive:{m:base64(message),s:base64(signature)}});
});

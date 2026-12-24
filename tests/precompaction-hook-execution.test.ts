import {test,expect} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {recoveryHookCommand,recoveryHookScript} from '../src/projectMemoryRecoveryHook';
import {readPreCompactionHookRequest} from '../src/preCompactionBridge';

const mockHttp=`
import urllib.request, json
sent=[]
class Response:
 def __enter__(self): return self
 def __exit__(self,*args): pass
 def read(self,n): return b'{"localCheckpointSaved":true}'
class Opener:
 def open(self,request,timeout):
  sent.append(dict(url=request.full_url,payload=json.loads(request.data),timeout=timeout)); return Response()
urllib.request.build_opener=lambda *args: Opener()
`;
function python(code:string){
 const result=Bun.spawnSync(['python3','-c',code],{stdout:'pipe',stderr:'pipe',timeout:10_000});
 expect(result.exitCode).toBe(0);return JSON.parse(result.stdout.toString());
}
test('generated native hooks execute while sending metadata only, without provider text or client paths',()=>{
 for(const agent of ['codex','claude','agy']){
  const data={session_id:'fixture-session',cwd:'/fixture',conversationId:'fixture-session',workspacePaths:['/fixture'],transcript_path:'/private/should-not-send',prompt:'private text'};
  const result=python(mockHttp+`\nimport io,sys\nsys.stdin=io.TextIOWrapper(io.BytesIO(${JSON.stringify(JSON.stringify(data))}.encode()))\nsys.argv=['recovery-hook.py',${JSON.stringify(agent)},'pre-compaction']\nexec(${JSON.stringify(recoveryHookScript())})\nprint(json.dumps(sent))`);
  expect(result).toHaveLength(1);expect(result[0].url).toBe('http://127.0.0.1:3001/api/project-memory/pre-compaction');
  expect(result[0].payload).toEqual({agent,sessionId:'fixture-session',cwd:'/fixture',event:agent==='agy'?'periodic':'pre-compaction',...(agent==='agy'?{workspacePaths:['/fixture']}:{})});
  expect(JSON.stringify(result)).not.toContain('private');
 }
});
test('Antigravity Stop checkpoints only a successful idle turn and always returns an explicit stop decision',()=>{
 const directory='/fixture/private-brain/fixture-session/.system_generated/logs';
 const result=python(mockHttp+`
import contextlib, io, os, sys
os.getcwd=lambda: '/fixture'
base=dict(conversationId='fixture-session',workspacePaths=['/fixture'],transcriptPath=${JSON.stringify(directory+'/transcript_full.jsonl')},lastUserInput='private')
outcomes=[]
for fields in [
 {},
 dict(fullyIdle=False,terminationReason='NO_TOOL_CALL'),
 dict(fullyIdle=True,terminationReason='error',error='private'),
 dict(fullyIdle=True,terminationReason='model_stop',error='private'),
 dict(fullyIdle=True,terminationReason='NO_TOOL_CALL',transcriptPath='/fixture/another-session/.system_generated/logs/transcript_full.jsonl'),
 dict(fullyIdle=True,terminationReason='NO_TOOL_CALL'),
 dict(fullyIdle=True,terminationReason='model_stop',error='',transcriptPath=${JSON.stringify(directory+'/transcript.jsonl')}),
]:
 sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(dict(base,**fields)).encode()))
 sys.argv=['recovery-hook.py','agy','stop']
 with contextlib.redirect_stdout(io.StringIO()) as stdout:
  exec(${JSON.stringify(recoveryHookScript())})
 outcomes.append(json.loads(stdout.getvalue()))
print(json.dumps(dict(sent=sent,outcomes=outcomes)))
`);
 expect(result.outcomes).toEqual(Array(7).fill({decision:'stop'}));
 expect(result.sent.map((call:any)=>call.payload)).toEqual(Array(2).fill({
  agent:'agy',sessionId:'fixture-session',cwd:'/fixture',event:'periodic',workspacePaths:['/fixture'],
  agyTranscriptDirDigest:createHash('sha256').update(directory).digest('hex'),
  agyPromptDigest:createHash('sha256').update('private').digest('hex'),
 }));
 expect(JSON.stringify(result)).not.toContain('private');
});

test('the generated Antigravity command runs from its native .agents directory, including outside Git',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'agy-hook-command-')));
 try{
  const customization=join(root,'.agents'),memory=join(root,'.agent-memory');
  mkdirSync(customization);mkdirSync(memory);
  writeFileSync(join(customization,'hooks.json'),'{}');writeFileSync(join(memory,'config.json'),'{}');
  writeFileSync(join(memory,'recovery-hook.py'),'print("reached project memory")');
  const result=Bun.spawnSync(['/bin/sh','-c',recoveryHookCommand('agy','','stop')],{cwd:customization,stdin:'ignore',stdout:'pipe',stderr:'pipe'});
  expect(result.exitCode).toBe(0);expect(result.stdout.toString().trim()).toBe('reached project memory');
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('Antigravity sends Workroom proof from its native hook directory and keeps the capability out of the body',()=>{
 const result=python(mockHttp+`
import contextlib, io, os, sys
os.getcwd=lambda:'/fixture/.agents'
os.environ['AGENTSTOZ_WORKROOM_SESSION_ID']='workroom-fixture'
os.environ['AGENTSTOZ_AGY_OBSERVATION_CAPABILITY']='capability-fixture'
def collect(self, request, timeout):
 sent.append(dict(payload=json.loads(request.data),capability=request.get_header('X-agentstoz-agy-observation')))
 return Response()
Opener.open=collect
base=dict(conversationId='fixture-session',workspacePaths=['/fixture'],transcriptPath='/fixture/fixture-session/.system_generated/logs/transcript_full.jsonl',lastUserInput='private',fullyIdle=True,terminationReason='NO_TOOL_CALL')
sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(base).encode()))
sys.argv=['recovery-hook.py','agy','stop']
with contextlib.redirect_stdout(io.StringIO()): exec(${JSON.stringify(recoveryHookScript())})
os.environ.pop('AGENTSTOZ_AGY_OBSERVATION_CAPABILITY')
sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(base).encode()))
with contextlib.redirect_stdout(io.StringIO()) as restricted:
 exec(${JSON.stringify(recoveryHookScript())})
assert json.loads(restricted.getvalue()) == {'decision': 'stop'}
print(json.dumps(sent))
`);
 expect(result).toHaveLength(1);
 expect(result[0].capability).toBe('capability-fixture');
 expect(result[0].payload.agyWorkroom).toMatchObject({id:'workroom-fixture',processId:expect.any(Number),capturedAt:expect.any(Number)});
 expect(result[0].payload.agyPromptDigest).toBe(createHash('sha256').update('private').digest('hex'));
 expect(JSON.stringify(result[0].payload)).not.toContain('capability-fixture');
});

test('external Antigravity Stop binds the wrapper without putting the launch capability in its payload',async()=>{
 const result=python(mockHttp+`
import contextlib, io, os, sys
os.getcwd=lambda:'/fixture/.agents'
os.environ['AGENTSTOZ_AGY_EXTERNAL_PID']='531'
os.environ['AGENTSTOZ_AGY_EXTERNAL_CAPABILITY']='fixture-external-capability'
def collect(self, request, timeout):
 sent.append(dict(payload=json.loads(request.data),capability=request.get_header('X-agentstoz-agy-observation')))
 return Response()
Opener.open=collect
base=dict(conversationId='fixture-session',workspacePaths=['/fixture'],transcriptPath='/fixture/fixture-session/.system_generated/logs/transcript.jsonl',lastUserInput='private',fullyIdle=True,terminationReason='NO_TOOL_CALL')
sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(base).encode()))
sys.argv=['recovery-hook.py','agy','stop']
with contextlib.redirect_stdout(io.StringIO()): exec(${JSON.stringify(recoveryHookScript())})
print(json.dumps(sent))
`);
 expect(result).toHaveLength(1);
 expect(result[0].capability).toBe('fixture-external-capability');
 expect(JSON.stringify(result[0].payload)).not.toContain('fixture-external-capability');
 expect(JSON.stringify(result[0].payload)).not.toContain('private');
 expect(result[0].payload.agyWorkroom).toBeUndefined();
 const parse=(body:object)=>readPreCompactionHookRequest(new Request('http://localhost',{method:'POST',body:JSON.stringify(body)}));
 expect((await parse(result[0].payload)).agyExternal).toEqual({pid:531,capturedAt:expect.any(Number)});
 await expect(parse({...result[0].payload,agyExternal:{...result[0].payload.agyExternal,pid:1}})).rejects.toThrow();
 await expect(parse({...result[0].payload,agyWorkroom:{id:'other',processId:9,capturedAt:4}})).rejects.toThrow();
});

test('desktop Stop without a prompt sends only a digest of its bounded native records',()=>{
 const reply=JSON.stringify({type:'PLANNER_RESPONSE',source:'MODEL',status:'DONE',content:'private desktop reply'})+'\n';
 const result=python(mockHttp+`
import contextlib, io, os, sys, tempfile, pathlib
with tempfile.TemporaryDirectory() as home:
 os.environ['HOME']=home
 os.environ.pop('AGENTSTOZ_WORKROOM_SESSION_ID',None)
 folder=pathlib.Path(home)/'.gemini/antigravity/brain/fixture-session/.system_generated/logs'
 folder.mkdir(parents=True)
 compact=folder/'transcript.jsonl'
 row=${JSON.stringify(reply)}.encode()
 os.getcwd=lambda: '/fixture/.agents'
 base=dict(conversationId='fixture-session',workspacePaths=['/fixture'],transcriptPath=str(folder/'transcript_full.jsonl'),fullyIdle=True,terminationReason='NO_TOOL_CALL')
 def run():
  sys.stdin=io.TextIOWrapper(io.BytesIO(json.dumps(base).encode()))
  sys.argv=['recovery-hook.py','agy','stop']
  with contextlib.redirect_stdout(io.StringIO()): exec(${JSON.stringify(recoveryHookScript())},globals())
 compact.write_bytes(b'{}\\n'+row)
 run()
 prefix=b'{"padding":"'+b'x'*32000+b'"}\\n'
 compact.write_bytes(prefix+b'{}\\n'+row)
 run()
 compact.write_bytes(row+b'{"type":"USER_INPUT"}\\n')
 run()
 compact.write_bytes(row[:-1])
 run()
 compact.unlink()
 outside=pathlib.Path(home)/'outside.jsonl'
 outside.write_bytes(row)
 compact.symlink_to(outside)
 run()
 print(json.dumps(sent))
`);
 expect(result).toHaveLength(5);
 const length=3+Buffer.byteLength(reply),digest=createHash('sha256').update('{}\n'+reply).digest('hex');
 const startByte=32000+Buffer.byteLength('{"padding":""}\n');
 expect(result[0].payload.agyCompletedRange).toEqual({startByte:0,endByte:length,digest});
 expect(result[1].payload.agyCompletedRange).toEqual({startByte,endByte:startByte+length,digest});
 expect(result.slice(2).every((call:any)=>!call.payload.agyCompletedRange)).toBe(true);
 expect(JSON.stringify(result)).not.toContain('private desktop reply');
});

test('Hermes registers passive callbacks and sends cwd-bound metadata only before compression',()=>{
 const plugin=readFileSync(new URL('../templates/hermes-plugin/agentstoz-memory-menu/__init__.py',import.meta.url),'utf8');
 const result=python(mockHttp+`
import tempfile,os,sqlite3,pathlib
with tempfile.TemporaryDirectory() as home:
 os.environ['HERMES_HOME']=home
 db=sqlite3.connect(str(pathlib.Path(home)/'state.db'));db.execute('CREATE TABLE sessions(id TEXT,cwd TEXT)');db.execute('INSERT INTO sessions VALUES (?,?)',('fixture-session','/fixture'));db.execute('CREATE TABLE messages(session_id TEXT,role TEXT,content TEXT)');db.execute('INSERT INTO messages VALUES (?,?,?)',('fixture-session','assistant','private body'));db.commit();db.close()
 namespace={};exec(${JSON.stringify(plugin)},namespace)
 class Context:
  def __init__(self):self.hooks={};self.commands=[];self.sections=[]
  def register_hook(self,name,callback):self.hooks[name]=callback
  def register_command(self,name,**kw):self.commands.append(name)
  def register_system_prompt_section(self,*args,**kw):self.sections.append(args[0])
 ctx=Context();namespace['register'](ctx)
 ctx.hooks['pre_api_request'](session_id='fixture-session',request_messages=['private body'])
 ctx.hooks['pre_auxiliary_call'](session_id='fixture-session',aux_task='title_generation')
 ctx.hooks['pre_auxiliary_call'](session_id='fixture-session',aux_task='compression',request_messages=['private body'])
 print(json.dumps(dict(sent=sent,hooks=list(ctx.hooks),commands=ctx.commands,sections=ctx.sections)))
`);
 expect(result.hooks).toEqual(['pre_api_request','post_api_request','pre_auxiliary_call','on_session_end']);expect(result.commands).toHaveLength(10);
 expect(result.sections).toEqual(['agentstoz.memory-ownership']);expect(result.sent).toHaveLength(2);
 expect(result.sent.map((s:any)=>s.payload.event)).toEqual(['periodic','pre-compaction']);
 expect(result.sent.every((s:any)=>s.payload.cwd==='/fixture'&&s.payload.agent==='hermes')).toBe(true);
 expect(JSON.stringify(result)).not.toContain('private body');
});

test('Hermes reserves the first periodic capture for a persisted assistant and rejects ambiguous completion',()=>{
 const plugin=readFileSync(new URL('../templates/hermes-plugin/agentstoz-memory-menu/__init__.py',import.meta.url),'utf8');
 const result=python(mockHttp+`
import tempfile,os,sqlite3,pathlib
with tempfile.TemporaryDirectory() as home:
 os.environ['HERMES_HOME']=home
 db=sqlite3.connect(str(pathlib.Path(home)/'state.db'))
 db.execute('CREATE TABLE sessions(id TEXT,cwd TEXT)');db.execute('INSERT INTO sessions VALUES (?,?)',('fixture-session','/fixture'))
 db.execute('CREATE TABLE messages(session_id TEXT,role TEXT,content TEXT)');db.execute('INSERT INTO messages VALUES (?,?,?)',('fixture-session','user','private input'));db.commit()
 namespace={};exec(${JSON.stringify(plugin)},namespace)
 namespace['_periodic_checkpoint'](session_id='fixture-session');before=len(sent)
 assert before == 0, 'first user-only event consumed the periodic capture allowance'
 for flags in [{},dict(completed=True,failed=True,interrupted=False),dict(completed=True,failed=False,interrupted=True),dict(completed='true',failed=False,interrupted=False)]:
  namespace['_completed_checkpoint'](session_id='fixture-session',**flags)
 db.execute('INSERT INTO messages VALUES (?,?,?)',('other-session','assistant','private other answer'));db.commit()
 namespace['_periodic_checkpoint'](session_id='fixture-session');before_own_answer=len(sent)
 db.execute('INSERT INTO messages VALUES (?,?,?)',('fixture-session','assistant','private own answer'));db.commit();db.close()
 for flags in [{},dict(completed=True,failed=True,interrupted=False),dict(completed=True,failed=False,interrupted=True),dict(completed='true',failed=False,interrupted=False)]:
  namespace['_completed_checkpoint'](session_id='fixture-session',**flags)
 invalid_with_answer=len(sent)
 namespace['_completed_checkpoint'](session_id='fixture-session',completed=True,failed=False,interrupted=False)
 namespace['_before_compression'](session_id='',aux_task='compression')
 modern=list(sent)
 sent.clear()
 os.environ['AGENTSTOZ_WORKROOM_SESSION_ID']='fixture-workroom'
 os.environ['AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY']='fixture-capability'
 base=dict(session_id='fixture-session',task_id='fixture-task',turn_id='fixture-turn')
 namespace['_observe_workroom_usage'](**base,platform='cli',usage=dict(prompt_tokens=8400),context_length=10000,response='private provider response')
 namespace['_completed_checkpoint'](**dict(base,turn_id='different-turn'),completed=True,failed=False,interrupted=False)
 namespace['_completed_checkpoint'](**base,completed=True,failed=False,interrupted=False)
 workroom=list(sent)
 sent.clear()
 del os.environ['AGENTSTOZ_WORKROOM_SESSION_ID']
 os.environ['AGENTSTOZ_HERMES_EXTERNAL_PID']='521'
 os.environ['AGENTSTOZ_HERMES_EXTERNAL_CAPABILITY']='fixture-external-capability'
 namespace['_observe_workroom_usage'](**base,platform='cli',usage=dict(prompt_tokens=8400),context_length=10000,response='private provider response')
 namespace['_completed_checkpoint'](**dict(base,turn_id='different-turn'),completed=True,failed=False,interrupted=False)
 namespace['_completed_checkpoint'](**base,completed=True,failed=False,interrupted=False)
 external=list(sent)
 sent.clear()
 class OldSidecar(Opener):
  def open(self,request,timeout):
   response=super().open(request,timeout)
   if json.loads(request.data)['event']=='turn-complete':
    raise urllib.error.HTTPError(request.full_url,409,'fixture old sidecar',{},None)
   return response
 urllib.request.build_opener=lambda *args: OldSidecar()
 namespace['_completed_checkpoint'](session_id='fixture-session',completed=True,failed=False,interrupted=False)
 print(json.dumps(dict(before=before,beforeOwnAnswer=before_own_answer,invalidWithAnswer=invalid_with_answer,sent=modern,workroom=workroom,external=external,legacyEvents=[request['payload']['event'] for request in sent])))
`);
 expect(result.before).toBe(0);expect(result.beforeOwnAnswer).toBe(0);expect(result.invalidWithAnswer).toBe(0);expect(result.sent).toHaveLength(1);
 expect(result.sent[0].payload).toEqual({agent:'hermes',sessionId:'fixture-session',cwd:'/fixture',event:'turn-complete'});
 expect(result.workroom[0].payload.workroom).toBeUndefined();
 expect(result.workroom[1].payload.workroom).toMatchObject({id:'fixture-workroom',promptTokens:8400,contextLength:10000});
 expect(result.external[0].payload.hermesExternal).toBeUndefined();
 expect(result.external[1].payload.hermesExternal).toMatchObject({pid:521,promptTokens:8400,contextLength:10000});
 expect(result.external[1].payload.workroom).toBeUndefined();
 expect(JSON.stringify(result.external[1].payload)).not.toContain('fixture-external-capability');
 expect(result.legacyEvents).toEqual(['turn-complete','periodic']);
 expect(JSON.stringify(result)).not.toContain('private');
});

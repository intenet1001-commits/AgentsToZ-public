import {afterEach,expect,test} from 'bun:test';
import {AGENTSTOZ_USE_MCP_TOOLS,agentsToZUseMcpActionForTool,handleAgentsToZUseMcpRequest,agentsToZUseMcpTimeoutMs} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const roots:string[]=[],servers:ReturnType<typeof Bun.serve>[]=[];
afterEach(()=>{for(const server of servers.splice(0))server.stop(true);for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const name='agentstoz_use_recall_user_profile';
test('the CEO tool admits an exact optional community and project for read-only recall',()=>{
 const tool='agentstoz_use_ceo_profile',profileRef='a'.repeat(64);
 const check=agentsToZUseMcpActionForTool(tool,{operation:'status',profileRef},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(check)).toMatchObject({action:'ceo-profile',ceoProfile:{operation:'status',profileRef}});
 const args={operation:'recall',query:'형식',portId:'project-one',profileRef} as const;
 const recall=agentsToZUseMcpActionForTool(tool,args,'fixture-controller');
 expect(parseAgentsToZUseActionRequest(recall).ceoProfile).toEqual(args);
 for(const invalid of [
   {operation:'enable'},{operation:'save',confirmed:true},{operation:'status',portId:'project-one'},
   {...args,projectId:'project-one'},{...args,profileRef:'guessed'},{...args,query:'가'.repeat(400)},
 ]) expect(()=>agentsToZUseMcpActionForTool(tool,invalid,'fixture-controller')).toThrow();
 expect(()=>parseAgentsToZUseActionRequest({...recall,portId:'other'})).toThrow();
});
test('optional explanation and relation flags survive both parsers without entering another role or action',()=>{
 const explained=agentsToZUseMcpActionForTool(name,{portId:'registered-project',query:'writing',includeExplanation:true},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(explained)).toMatchObject({action:'recall-user-profile',includeExplanation:true});
 const related=agentsToZUseMcpActionForTool('agentstoz_use_recall_control_context',{query:'writing',includeRelations:true},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(related)).toMatchObject({action:'recall-control-context',includeRelations:true});
 const reference=agentsToZUseMcpActionForTool('agentstoz_use_read_reference',{role:'dev',portId:'registered-project',query:'writing',includeRelations:true},'fixture-controller');
 expect(parseAgentsToZUseActionRequest(reference).reference).toMatchObject({role:'dev',includeRelations:true});
 for(const value of ['true',1,null]){
  expect(()=>agentsToZUseMcpActionForTool(name,{portId:'registered-project',query:'writing',includeExplanation:value},'fixture-controller')).toThrow();
  expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_recall_control_context',{query:'writing',includeRelations:value},'fixture-controller')).toThrow();
 }
 expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_read_reference',{role:'use',portId:'registered-project',query:'writing',includeRelations:true},'fixture-controller')).toThrow();
 expect(()=>parseAgentsToZUseActionRequest({...explained,action:'recall-user-memory'})).toThrow();
 expect(()=>parseAgentsToZUseActionRequest({...related,action:'get-control-profile'})).toThrow();
});
test('personal preference recall keeps its target and normalized query through both input boundaries',()=>{
 const action=agentsToZUseMcpActionForTool(name,{portId:'registered-project',query:'  문서\n작성  '},'fixture-controller');
 expect(action).toEqual({action:'recall-user-profile',controllerPortId:'fixture-controller',portId:'registered-project',query:'문서 작성'});
 expect(parseAgentsToZUseActionRequest(action)).toMatchObject({action:'recall-user-profile',portId:'registered-project',controlQuery:'문서 작성'});
 for(const args of [{portId:'p',query:''},{portId:'p',query:'가'.repeat(342)},{portId:'p',query:'x',target:'ops'},{portId:'p',query:'x',confirmed:true},{portId:'p',query:'x',entries:[]}]){
  expect(()=>agentsToZUseMcpActionForTool(name,args,'fixture-controller')).toThrow();
 }
 const tool=AGENTSTOZ_USE_MCP_TOOLS.find(tool=>tool.name===name)!;
 expect(tool.inputSchema.additionalProperties).toBe(false);
 expect(tool.description).toContain('Read-only');
 expect(AGENTSTOZ_USE_MCP_TOOLS.filter(tool=>/user_profile/.test(tool.name)).map(tool=>tool.name)).toEqual([name,'agentstoz_use_update_user_profile']);
 expect(AGENTSTOZ_USE_MCP_TOOLS.find(tool=>tool.name==='agentstoz_use_update_user_profile')!.description).toContain('Never confirm an inference yourself');
});
test('the MCP sends one bounded read, rejects writes before HTTP, and preserves an older host refusal',async()=>{
 const calls:any[]=[];let older=false;
 const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(request){
  calls.push(await request.json());
  return older?Response.json({success:false,code:'AGENTSTOZ_USE_ACTION_NOT_ALLOWED',error:'unsupported action'},{status:400}):Response.json({success:true,performed:true,action:'recall-user-profile',effect:'read-only',userProfile:{storage:'local',hits:[],truncated:false}});
 }});servers.push(server);
 const root=mkdtempSync(join(tmpdir(),'user-profile-mcp-'));roots.push(root);
 const env={HOME:root,APP_DATA_DIR:join(root,'data'),AGENTSTOZ_CONTROLLER_PORT_ID:'fixture-controller',AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
 const call=(args:Record<string,unknown>)=>handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name,arguments:args}},env) as Promise<any>;
 const args={portId:'registered-project',query:'writing'};
 const result=await call(args);expect(result.result.isError).toBe(false);expect(result.result.structuredContent.effect).toBe('read-only');
 expect(calls).toEqual([{action:'recall-user-profile',controllerPortId:'fixture-controller',...args}]);
 expect((await call({...args,operation:'save'})).result.isError).toBe(true);expect(calls).toHaveLength(1);
 older=true;const refused=await call(args);expect(refused.result.isError).toBe(true);expect(JSON.stringify(refused.result)).toContain('AGENTSTOZ_USE_ACTION_NOT_ALLOWED');
 expect(calls).toHaveLength(2);
});

test('conversational writes carry one stable connection binding and reject raw writes before HTTP',async()=>{
 const bindings:string[]=[];
 const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:async request=>{bindings.push(request.headers.get('x-agentstoz-profile-instance')??'');return Response.json({success:true,performed:true,saved:false,reviewRequired:true});}});servers.push(server);
 const root=mkdtempSync(join(tmpdir(),'user-profile-conversation-mcp-'));roots.push(root);
 const env={HOME:root,APP_DATA_DIR:join(root,'data'),AGENTSTOZ_CONTROLLER_PORT_ID:'fixture-controller',AGENTSTOZ_USE_ENDPOINT:`http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
 const call=(update:unknown)=>handleAgentsToZUseMcpRequest({id:1,method:'tools/call',params:{name:'agentstoz_use_update_user_profile',arguments:{portId:'a',update}}},env) as Promise<any>;
 const prepare={operation:'prepare',ruleKey:'writing',title:'Writing',body:'Concise',scope:'project',lifetime:'persistent'};
 expect((await call(prepare)).result.isError).toBe(false);expect((await call(prepare)).result.isError).toBe(false);
 expect(bindings[0]).toMatch(/^[0-9a-f]{64}$/);expect(bindings[1]).toBe(bindings[0]);
 expect((await call({operation:'save',confirmed:true,entries:[]})).result.isError).toBe(true);expect(bindings).toHaveLength(2);
});

test('community confirmation transport outlives its bounded admission/read/save RPCs',()=>{expect(agentsToZUseMcpTimeoutMs({action:'update-user-profile'})).toBe(60000);expect(agentsToZUseMcpTimeoutMs({action:'recall-user-profile'})).toBe(60000);});

test('projectless recall and global review do not invent a project',()=>{
 const read=agentsToZUseMcpActionForTool(name,{},'controller');expect(parseAgentsToZUseActionRequest(read)).toMatchObject({action:'recall-user-profile',portId:null});
 const update=agentsToZUseMcpActionForTool('agentstoz_use_update_user_profile',{update:{operation:'prepare',ruleKey:'writing',title:'Writing',body:'Concise',scope:'all-projects',lifetime:'persistent'}},'controller');expect(parseAgentsToZUseActionRequest(update)).toMatchObject({action:'update-user-profile',portId:null});
});

test('global recall rejects malformed argument containers instead of treating them as an empty object',()=>{for(const value of [null,[],false,'all'])expect(()=>agentsToZUseMcpActionForTool(name,value,'controller')).toThrow('Profile arguments must be an object');});

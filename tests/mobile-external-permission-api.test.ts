import {expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {resolveAppDataDir} from '../src/appDataDir';
import {startTestApiServer} from './startTestApiServer';
import {REMOTE_CONTROL_PROTOCOL_VERSION} from '../src/remoteControlCore';

const waitMessage=(socket:WebSocket,match:(v:any)=>boolean):Promise<any>=>new Promise((resolve,reject)=>{
 const timer=setTimeout(()=>{socket.removeEventListener('message',onMessage);reject(Error('fixture socket timeout'));},8000);
 const onMessage=(event:MessageEvent)=>{const value=JSON.parse(String(event.data));if(match(value)){clearTimeout(timer);socket.removeEventListener('message',onMessage);resolve(value);}};
 socket.addEventListener('message',onMessage);
});

test('isolated access HTTP rejects mixed bodies, stale permission toggles and preserves unrelated grants',async()=>{
 const home=realpathSync(mkdtempSync(join(tmpdir(),'agentstoz-external-api-'))), project=join(home,'project');mkdirSync(project,{recursive:true});
 const env={...process.env,NODE_ENV:'test',HOME:home,APPDATA:join(home,'AppData'),XDG_CONFIG_HOME:join(home,'.config')};
 const data=resolveAppDataDir(process.platform,env,home);mkdirSync(data,{recursive:true});
 writeFileSync(join(data,'ports.json'),JSON.stringify([{id:'project_fixture',name:'Project fixture',folderPath:project}]));writeFileSync(join(data,'workspace-roots.json'),'[]');
 let child:Bun.Subprocess|undefined,socket:WebSocket|undefined;
 try{
  const fixture=await startTestApiServer({cwd:resolve(import.meta.dir,'..'),env,entrypoint:'tests/fixtures/agentstoz-use-api.ts'});child=fixture.child;
  const post=async(path:string,body:unknown={})=>{const response=await fetch(fixture.baseUrl+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:'http://localhost:9000'},body:JSON.stringify(body)});return {status:response.status,body:await response.json() as any};};
  const local=async(body:unknown={})=>post('/api/agent-runtime/terminals/access',body);
  const interfaces=await post('/api/remote-control/interfaces');expect(interfaces.body.interfaces.length).toBeGreaterThan(0);
  expect((await post('/api/remote-control/enable',{interfaceAddress:interfaces.body.interfaces[0].address})).body.enabled).toBe(true);
  const pair=await post('/api/remote-control/pairing/rotate');const url=new URL(pair.body.pairingUrl);
  socket=new (WebSocket as any)(url.origin.replace('http:','ws:')+'/remote/ws',{headers:{Origin:url.origin}}) as WebSocket;
  const ready=waitMessage(socket,m=>m.type==='session.ready');socket.addEventListener('open',()=>socket!.send(JSON.stringify({protocolVersion:REMOTE_CONTROL_PROTOCOL_VERSION,type:'controller.pair',token:new URLSearchParams(url.hash.slice(1)).get('pair')})),{once:true});await ready;
  const owner=(await local()).body.connections[0].id;
  const basic={owner,enabled:true,rememberDevice:true,targetIds:['project_fixture'],workspaceScopes:['voice.use','files.read'],historyScopes:['history.read']};
  expect((await local(basic)).status).toBe(200);
  let row=(await local()).body.connections[0];expect(row.grantRevision).toBe(1);expect(row.grantScope).toEqual({targetIds:['project_fixture']});
  const toggle={owner,externalSessionsRead:true,expectedGrantRevision:1,expectedTargetId:'project_fixture'};
  expect((await local({...toggle,enabled:true})).status).not.toBe(200);
  expect((await local({...toggle,owner:'lan:unknown'})).status).not.toBe(200);
  expect((await local(toggle)).status).toBe(200);
  row=(await local()).body.connections[0];expect(row.grantRevision).toBe(2);expect(row.workspaceScopes).toContain('voice.use');expect(row.workspaceScopes).toContain('files.read');expect(row.workspaceScopes).toContain('external-sessions.read');expect(row.historyScopes).toEqual(['history.read']);
  expect((await local(toggle)).status).not.toBe(200);
  expect((await local({...basic,workspaceScopes:['voice.use','files.read','external-sessions.read'],expectedGrantRevision:1})).status).not.toBe(200);
  expect((await local({owner,externalSessionsRead:false,expectedGrantRevision:2,expectedTargetId:'project_fixture'})).status).toBe(200);
  expect((await local({...basic,workspaceScopes:['voice.use','files.read','external-sessions.read'],expectedGrantRevision:2})).status).not.toBe(200);
  expect((await local({owner,enabled:false})).status).toBe(200);
  row=(await local()).body.connections[0];expect(row.grantRevision).toBe(4);expect(row.grantScope).toBeNull();
  expect((await local({...basic,expectedGrantRevision:0})).status).not.toBe(200);
  expect((await local({...basic,expectedGrantRevision:4})).status).toBe(200);
  const concurrent=await Promise.all([true,false].map(externalSessionsRead=>local({owner,externalSessionsRead,expectedGrantRevision:5,expectedTargetId:'project_fixture'})));
  expect(concurrent.filter(result=>result.status===200)).toHaveLength(1);
 }finally{socket?.close();if(child){child.kill();await child.exited;}rmSync(home,{recursive:true,force:true});}
},45000);

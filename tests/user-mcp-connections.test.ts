import {expect,test} from 'bun:test';
import {UserMcpConnections} from '../src/userMcpConnections';

function fixture(){
  const stored=new Map<string,unknown>([['existing_stdio',{name:'existing_stdio',enabled:true,transport:{type:'stdio',command:'private-command'}}]]);
  const calls:string[][]=[];
  const manager=new UserMcpConnections(async args=>{
    calls.push(args);
    const [,op,name]=args;
    if(op==='list')return {exitCode:0,stdout:JSON.stringify([...stored.values()])};
    if(op==='add')stored.set(name!,{name,enabled:true,transport:{type:'streamable_http',url:args[4],bearer_token_env_var:args[6]}});
    if(op==='remove')stored.delete(name!);
    return {exitCode:0,stdout:''};
  });
  return {manager,stored,calls};
}

test('settings registers, verifies and removes exactly its own HTTP MCP connection',async()=>{
  const {manager,stored,calls}=fixture();
  const input={name:'library',url:'https://tools.example/mcp',bearerVariable:'MCP_TOKEN'};
  const results=await Promise.all([manager.perform({operation:'add',...input}),manager.perform({operation:'add',...input})]);
  expect(results[0]).toEqual({connections:[{...input,active:true}]});
  expect(results[1]).toEqual(results[0]);
  expect(calls.filter(args=>args[1]==='add')).toHaveLength(1);
  await expect(manager.perform({...input,operation:'add',url:'https://different.example/mcp'})).rejects.toThrow('이미');
  await expect(manager.perform({operation:'remove',name:input.name,url:'https://different.example/mcp'})).rejects.toThrow('변경');
  expect(await manager.perform({operation:'remove',name:input.name,url:input.url})).toEqual({connections:[]});
  expect([...stored.keys()]).toEqual(['existing_stdio']);
});

test('settings excludes credential-shaped URLs and handles local test servers without accepting commands',async()=>{
  const {manager,calls}=fixture();
  for(const input of [
    {name:'x',url:'https://alice:secret@example.com/mcp'},
    {name:'x',url:'https://example.com/mcp?token=secret'},
    {name:'x',url:'http://example.com/mcp'},
    {name:'x',url:'https://example.com/mcp',command:'sh'},
    {name:'x',url:'https://example.com/mcp',bearerVariable:'raw-token-value'},
  ])expect(()=>manager.perform({operation:'add',...input})).toThrow();
  expect(calls).toEqual([]);
  expect((await manager.perform({operation:'add',name:'fixture',url:'http://127.0.0.1:49170/mcp'})).connections).toHaveLength(1);
});

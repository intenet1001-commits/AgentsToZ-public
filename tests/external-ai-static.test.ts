import {expect,test} from 'bun:test';
import {readdirSync,readFileSync} from 'node:fs';
import {join,relative} from 'node:path';

// Source rules of 외부 AI 서비스 스위치 (R1, merges the Jev and external-ai static checks, 13-9).
const root=join(import.meta.dir,'..');
function files(dir:string,ext:RegExp):string[]{
  const out:string[]=[];
  for(const entry of readdirSync(join(root,dir),{recursive:true,withFileTypes:true})){
    if(!entry.isFile()||!ext.test(entry.name))continue;
    const full=join(entry.parentPath,entry.name);
    if(full.includes('node_modules'))continue;
    out.push(relative(root,full));
  }
  return out;
}
const read=(p:string)=>readFileSync(join(root,p),'utf8');
const scanned=[...files('src',/\.(ts|tsx|mjs|js)$/),'api-server.ts','agentstoz-use-mcp-server.ts',...files('src-tauri/src',/\.rs$/)];
const externalAi=files('src/external-ai',/\.ts$/);

test('the provider host names appear only in the registry',()=>{
  for(const host of ['api.tavily.com','api.typesafe.ai']){
    const holders=scanned.filter(p=>read(p).includes(host));
    expect(holders).toEqual(['src/external-ai/protocol.ts']);
  }
});

test('egress.ts is the only external AI sender, and it fetches only inside fetchWithFixedTls',()=>{
  expect(externalAi.length).toBeGreaterThan(5);
  for(const p of externalAi)if(p!=='src/external-ai/egress.ts')expect([p,/\bfetch\s*\(/.test(read(p))]).toEqual([p,false]);
  const egress=read('src/external-ai/egress.ts');
  const start=egress.indexOf('function fetchWithFixedTls(');
  const end=egress.indexOf('\n}\n',start);
  expect(start).toBeGreaterThan(0);
  const inside=egress.slice(start,end);
  const outside=egress.slice(0,start)+egress.slice(end);
  expect(/\bfetch\s*\(/.test(inside)).toBe(true);
  expect(/\bfetch\s*\(/.test(outside.replace(/^\s*\*.*$/gm,'').replace(/\/\/.*$/gm,''))).toBe(false);
  expect(/^export\s+(async\s+)?function\s+fetchWithFixedTls/m.test(egress)).toBe(false);
  // The test-only door: referenced only by egress.ts and egress.tls.ts, imported only by tests.
  for(const p of scanned){
    const text=read(p);
    if(p!=='src/external-ai/egress.ts'&&p!=='src/external-ai/egress.tls.ts')expect([p,text.includes('testOnlyFetchWithFixedTls')]).toEqual([p,false]);
    expect([p,/(?:from|import)\s*\(?\s*['"][^'"]*egress\.tls['"]/.test(text)]).toEqual([p,false]);
  }
});

test('no TLS or proxy override, no keychain CLI, no environment key and no logging in external AI code',()=>{
  for(const p of externalAi){
    const text=read(p);
    expect([p,/rejectUnauthorized\s*:\s*false/.test(text)]).toEqual([p,false]);
    expect([p,/\bproxy\s*:/.test(text)]).toEqual([p,false]);
    expect([p,/NODE_TLS_REJECT_UNAUTHORIZED\s*\]?\s*=[^=]/.test(text)]).toEqual([p,false]);
    expect([p,text.includes('/usr/bin/security')]).toEqual([p,false]);
    expect([p,/allowUnrestrictedAccess\s*:\s*true/.test(text)]).toEqual([p,false]);
    expect([p,/\bconsole\./.test(text)]).toEqual([p,false]);
  }
  for(const p of scanned){
    const text=read(p);
    expect([p,/TAVILY_API_KEY|JEV_API_KEY|TYPESAFE_API_KEY/.test(text)]).toEqual([p,false]);
    expect([p,text.includes('PORTMGR_EXTERNAL_AI_')]).toEqual([p,false]);
  }
});

test('the owner key never reaches an environment variable',()=>{
  const lib=read('src-tauri/src/lib.rs');
  for(const line of lib.split('\n').filter(l=>l.includes('.env(')))expect([line.trim(),/external_ai|EXT_AI/i.test(line)]).toEqual([line.trim(),false]);
});

test('the Rust owner key stays private to its module and is never printable',()=>{
  const rs=read('src-tauri/src/external_ai_owner.rs');
  expect(rs).toContain('static EXT_AI_KEY: OnceLock<[u8; 32]>');
  expect(/derive\([^)]*Debug/.test(rs)).toBe(false);
  expect(/pub(\(crate\))?\s+fn\s+\w*hex/.test(rs)).toBe(false);
  expect(/println!|eprintln!|dbg!|log::/.test(rs)).toBe(false);
  // Only the private link's one answer hands the key out; the generic proxy never reaches the owner route.
  for(const p of scanned.filter(p=>p.endsWith('.rs')&&p!=='src-tauri/src/external_ai_owner.rs'))
    expect([p,read(p).includes('owner_key_answer')]).toEqual([p,p==='src-tauri/src/computer_use_bridge.rs']);
  expect(read('src-tauri/src/lib.rs')).toContain('if path == external_ai_owner::EXTERNAL_AI_OWNER_PATH { return false; }');
});

test('phone and Workroom DTOs gain no external AI keys',()=>{
  for(const p of ['src/aiTerminalProtocol.ts','src/mobileWorkspaceProtocol.ts'])expect([p,/externalAi|\bjev\b|tavily/i.test(read(p))]).toEqual([p,false]);
});

import {afterAll,expect,test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fetchWithFixedTls} from '../src/external-ai/egress.tls';

// 비평 9: the fixed-TLS wrapper must refuse a self-signed server even when NODE_TLS_REJECT_UNAUTHORIZED=0 is set.
// Positive controls first: if this Bun ignores the variable, or the server cannot be reached, the test is SKIPPED with
// the reason in its name — never passed. Only a local server on 127.0.0.1 is used; nothing reaches the internet.
const OPENSSL='/usr/bin/openssl';
const dir=mkdtempSync(join(tmpdir(),'ext-ai-tls-'));
afterAll(()=>rmSync(dir,{recursive:true,force:true}));

let skip:string|null=null;
let server:ReturnType<typeof Bun.serve>|null=null;
let url='';
if(!existsSync(OPENSSL))skip='openssl is missing';
else{
  const made=spawnSync(OPENSSL,['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-days','1',
    '-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore',timeout:20_000});
  if(made.status!==0)skip='openssl could not make a test certificate';
  else{
    server=Bun.serve({port:0,hostname:'127.0.0.1',tls:{cert:readFileSync(join(dir,'cert.pem'),'utf8'),key:readFileSync(join(dir,'key.pem'),'utf8')},
      fetch:()=>new Response('{"ok":true}',{headers:{'content-type':'application/json'}})});
    url=`https://localhost:${server.port}/`;
  }
}
const previous=process.env.NODE_TLS_REJECT_UNAUTHORIZED;
let reachable=false,envHonoured=false;
if(!skip){
  try{
    process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';
    try{reachable=(await fetch(url,{tls:{rejectUnauthorized:false}} as RequestInit)).ok;}catch{}
    try{envHonoured=(await fetch(url)).ok;}catch{}
  }finally{
    if(previous===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=previous;
  }
  if(!reachable)skip='the local test server was not reachable';
  else if(!envHonoured)skip='this Bun ignores NODE_TLS_REJECT_UNAUTHORIZED';
}
afterAll(()=>server?.stop(true));

test.skipIf(skip!==null)(`the fixed-TLS wrapper refuses a self-signed server under NODE_TLS_REJECT_UNAUTHORIZED=0${skip?` (skipped: ${skip})`:''}`,async()=>{
  process.env.NODE_TLS_REJECT_UNAUTHORIZED='0';
  try{
    let refused=false;
    try{await fetchWithFixedTls(url,{method:'GET',headers:{accept:'application/json'},signal:AbortSignal.timeout(5000)});}catch{refused=true;}
    expect(refused).toBe(true);
  }finally{
    if(previous===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=previous;
  }
});

test('the positive controls ran or the skip says why',()=>{
  // Visible in the run report: either both controls passed, or `skip` names the reason.
  if(skip===null){expect(reachable).toBe(true);expect(envHonoured).toBe(true);}
  else expect(skip.length).toBeGreaterThan(0);
});

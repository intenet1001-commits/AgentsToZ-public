import {describe,expect,test} from 'bun:test';
import {AccountVaultLoginHost} from '../src/accountVaultLoginHost';
import {AccountVaultHost} from '../src/accountVaultHost';
import {handleAccountVault} from '../src/accountVaultApi';

describe('credential-free Workroom login requests',()=>{
 const session='session_123',target='project_123';
 function setup(){let now=1000,n=0;const host=new AccountVaultLoginHost(()=>now,()=>String(++n).padStart(64,'0'));return {host,tick:(v:number)=>{now+=v;}};}
 function create(host:AccountVaultLoginHost,mail=true){return host.create(session,target,{agent:'codex',accountId:'host-default',accountLabel:'개인',...(mail?{mailAddress:'fixture@naver.com'}:{})});}
 test('approval is session-bound, explicit, and cannot be replayed',()=>{
  const {host}=setup(),request=create(host);expect(request.origin).toBe('https://auth.openai.com');
  expect(host.claim(request.requestId,'session_456',target)).toBeNull();
  expect(host.finish(request.requestId,session,target,'approved','a'.repeat(64))).toBeNull();
  expect(host.claim(request.requestId,session,target)?.state).toBe('approving');
  expect(host.claim(request.requestId,session,target)).toBeNull();
  expect(host.finish(request.requestId,session,target,'approved','a'.repeat(64))?.state).toBe('approved');
  expect(host.finish(request.requestId,session,target,'approved','b'.repeat(64))).toBeNull();
 });
 test('an approval refused before the Mac window opened waits for the person again; a finished or late one does not',async()=>{
  const {host,tick}=setup(),request=create(host);
  expect(host.release(request.requestId,session,target)).toBe(false);
  expect(host.claim(request.requestId,session,target)?.state).toBe('approving');
  expect(host.release(request.requestId,'session_456',target)).toBe(false);
  expect(host.release(request.requestId,session,target)).toBe(true);
  expect(host.pending(session,target)?.requestId).toBe(request.requestId);
  expect(host.claim(request.requestId,session,target)?.state).toBe('approving');
  expect(host.finish(request.requestId,session,target,'unknown')?.state).toBe('unknown');
  expect(host.release(request.requestId,session,target)).toBe(false);
  const late=host.create('session_789',target,{agent:'codex',accountId:'host-default',accountLabel:'개인'});
  host.claim(late.requestId,'session_789',target);tick(10*60_000);
  expect(host.release(late.requestId,'session_789',target)).toBe(false);
  expect(host.get(late.requestId,'session_789',target)?.state).toBe('unknown');
  // The card's route.
  const local=new AccountVaultLoginHost(()=>1000,()=>'c'.repeat(64)),made=create(local);
  const call=(body:unknown)=>handleAccountVault(new Request('http://localhost/api/agent-runtime/account-vault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),new AccountVaultHost(),true,(s,t)=>s===session&&t===target,local);
  const id={sessionId:session,targetId:target,requestId:made.requestId};
  expect(await (await call({operation:'login-release',...id})).json()).toEqual({success:true,released:false});
  await call({operation:'login-claim',...id});
  expect((await call({operation:'login-release',...id,grantId:'a'.repeat(64)})).status).toBe(400);
  expect(await (await call({operation:'login-release',...id})).json()).toEqual({success:true,released:true});
  expect((await (await call({operation:'login-pending',sessionId:session,targetId:target})).json()).request.state).toBe('pending');
 });
 test('native use is claimed once; no password, code or mail content is accepted',()=>{
  const {host}=setup(),request=create(host);host.claim(request.requestId,session,target);host.finish(request.requestId,session,target,'approved','a'.repeat(64));host.start(request.requestId,session,target);host.failStart(request.requestId);
  expect(()=>host.requestUse('a'.repeat(64),'session_456',target,'credential-fill')).toThrow();
  const use=host.requestUse('a'.repeat(64),session,target,'credential-fill');expect(use.state).toBe('pending');
  expect(host.claimUse(use.requestId,session,target)?.state).toBe('working');expect(host.claimUse(use.requestId,session,target)).toBeNull();
  expect(host.finishUse(use.requestId,session,target,'link-opened')).toBeNull();
  expect(host.finishUse(use.requestId,session,target,'unknown')?.state).toBe('unknown');
  expect(()=>host.requestUse('a'.repeat(64),session,target,'credential-fill')).toThrow();
  const mail=host.requestUse('a'.repeat(64),session,target,'mail-code');expect(mail.mailAddress).toBe('fixture@naver.com');
  expect(host.claimUse(mail.requestId,session,target)?.state).toBe('working');expect(host.finishUse(mail.requestId,session,target,'link-opened')?.state).toBe('link-opened');
 });
 test('expiry during approval or use is unknown and never replayed',()=>{
  const {host,tick}=setup(),request=create(host);host.claim(request.requestId,session,target);tick(600_000);
  expect(host.get(request.requestId,session,target)?.state).toBe('unknown');expect(host.finish(request.requestId,session,target,'approved','a'.repeat(64))).toBeNull();
  const next=create(host);host.claim(next.requestId,session,target);host.finish(next.requestId,session,target,'approved','b'.repeat(64));host.start(next.requestId,session,target);host.failStart(next.requestId);
  const use=host.requestUse('b'.repeat(64),session,target,'mail-code');host.claimUse(use.requestId,session,target);tick(600_000);
  expect(host.getUse(use.requestId,session,target)?.state).toBe('unknown');expect(host.finishUse(use.requestId,session,target,'filled')).toBeNull();
 });
 test('mail use requires an explicitly bound normalized address',()=>{
  const {host}=setup();expect(()=>host.create(session,target,{agent:'codex',accountId:'host-default',accountLabel:'x',mailAddress:'Fixture@naver.com'})).toThrow();
  const request=create(host,false);host.claim(request.requestId,session,target);host.finish(request.requestId,session,target,'approved','a'.repeat(64));host.start(request.requestId,session,target);host.failStart(request.requestId);
  expect(()=>host.requestUse('a'.repeat(64),session,target,'mail-code')).toThrow();
 });
 test('the approved CLI URL stays out of status and can be handed to the local browser only once',()=>{
  const {host}=setup(),login=create(host);host.claim(login.requestId,session,target);host.finish(login.requestId,session,target,'approved','a'.repeat(64));
  expect(host.start(login.requestId,session,target)?.flow).toBe('starting');expect(host.start(login.requestId,session,target)).toBeNull();
  expect(host.setLoginUrl(login.requestId,'https://auth.openai.com.attacker.test/login?state=secret')).toBe(false);
  const url='https://auth.openai.com/authorize?state=fixture';expect(host.setLoginUrl(login.requestId,url)).toBe(true);
  expect(JSON.stringify(host.get(login.requestId,session,target))).not.toContain('state=fixture');
  expect(host.takeLoginUrl(login.requestId,'session_456',target)).toBeNull();
  expect(host.takeLoginUrl(login.requestId,session,target)).toEqual({flow:'ready',url,agent:'codex'});
  expect(host.takeLoginUrl(login.requestId,session,target)).toEqual({flow:'opened',agent:'codex'});
 });
 test('only the authorized local card can accept the request and receive the URL once',async()=>{
  const {host}=setup(),login=create(host);let starts=0;
  const call=(body:unknown,authorized=true)=>handleAccountVault(new Request('http://localhost/api/agent-runtime/account-vault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),new AccountVaultHost(),authorized,(s,t)=>s===session&&t===target,host,async r=>{starts++;host.setLoginUrl(r.requestId,'https://auth.openai.com/login?state=fixture');});
  expect((await call({operation:'login-pending',sessionId:session,targetId:target},false)).status).toBe(403);
  expect((await call({operation:'login-claim',sessionId:session,targetId:target,requestId:login.requestId,password:'fixture-secret'})).status).toBe(400);
  expect((await (await call({operation:'login-claim',sessionId:session,targetId:target,requestId:login.requestId})).json()).request.state).toBe('approving');
  const finish={operation:'login-finish',sessionId:session,targetId:target,requestId:login.requestId,result:'approved',grantId:'b'.repeat(64)};
  expect((await (await call(finish)).json()).request.flow).toBe('ready');expect(starts).toBe(1);
  expect((await (await call(finish)).json()).request).toBeNull();expect(starts).toBe(1);
  expect((await (await call({operation:'login-page',sessionId:session,targetId:target,requestId:login.requestId})).json()).page.url).toContain('state=fixture');
  expect((await (await call({operation:'login-page',sessionId:session,targetId:target,requestId:login.requestId})).json()).page).not.toHaveProperty('url');
 });
 test('a confirmed login frees the Workroom for a new approval without confusing its status',()=>{
  const {host}=setup(),first=create(host);host.claim(first.requestId,session,target);host.finish(first.requestId,session,target,'approved','b'.repeat(64));host.start(first.requestId,session,target);
  host.finishLogin(first.requestId,true);expect(host.get(first.requestId,session,target)?.flow).toBe('complete');
  const next=create(host);host.claim(next.requestId,session,target);host.finish(next.requestId,session,target,'approved','c'.repeat(64));
  expect(host.current(session,target)?.requestId).toBe(next.requestId);
 });
});

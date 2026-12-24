import {describe, expect, test} from 'bun:test';
import {AccountVaultHost, parseVaultEntry} from '../src/accountVaultHost';
import {parseVaultEntryMcpRequest} from '../src/accountVaultContract';
import {handleAccountVault} from '../src/accountVaultApi';
import {agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';

describe('Workroom vault requests', () => {
  test('accepts only the metadata needed for a native dialog', () => {
    expect(parseVaultEntry({kind:'site',origin:'https://EXAMPLE.com/'})).toEqual({kind:'site',origin:'https://example.com',slot:''});
    expect(parseVaultEntry({kind:'agent',origin:'https://auth.openai.com',agent:'codex',accountId:'host-default'})).toEqual({kind:'agent',origin:'https://auth.openai.com',slot:'agent:codex:host-default',agent:'codex',accountId:'host-default'});
    expect(parseVaultEntry({kind:'mail',origin:'https://naver.com',mailAddress:'User@naver.com'})).toEqual({kind:'mail',origin:'https://naver.com',slot:'mail:user@naver.com'});
    for (const input of [
      {kind:'site',origin:'https://example.com',password:'test-secret'},
      {kind:'site',origin:'https://example.com/login?token=secret'},
      {kind:'site',origin:'http://example.com'},
      {kind:'site',origin:'https://good.example@evil.example'},
      {kind:'agent',origin:'https://auth.openai.com',agent:'codex',accountId:'../../secret'},
      {kind:'agent',origin:'https://evil.example',agent:'codex',accountId:'host-default'},
      {kind:'mail',origin:'https://naver.com',mailAddress:'no-at-sign'},
      {kind:'site',origin:'https://example.com',agent:'codex'},
    ]) expect(()=>parseVaultEntry(input)).toThrow();
  });
  test('rejects extra or secret-bearing MCP fields before creating a request', () => {
    expect(parseVaultEntryMcpRequest({operation:'request-entry',kind:'site',originHint:'https://example.com'})).toEqual({operation:'request-entry',entry:{kind:'site',origin:'https://example.com',slot:''}});
    expect(parseVaultEntryMcpRequest({operation:'status',requestId:'a'.repeat(64)})).toEqual({operation:'status',requestId:'a'.repeat(64)});
    for (const request of [
      {operation:'request-entry',kind:'site',originHint:'https://example.com',password:'secret'},
      {operation:'request-entry',kind:'site',originHint:'https://example.com',requestId:'a'.repeat(64)},
      {operation:'status',requestId:'a'.repeat(64),code:'123456'},
      {operation:'request-login',accountId:'host-default'},
      {operation:'status',requestId:'bad'},
    ]) expect(()=>parseVaultEntryMcpRequest(request)).toThrow();
  });
  test('MCP entry goes through both closed parsers without a secret field', () => {
    const action=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'request-entry',kind:'site',originHint:'https://example.com'},'controller01');
    expect(parseAgentsToZUseActionRequest(action).accountVault).toEqual({operation:'request-entry',entry:{kind:'site',origin:'https://example.com',slot:''}});
    expect(()=>agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'request-entry',kind:'site',originHint:'https://example.com',password:'fixture-secret'},'controller01')).toThrow();
  });
  test('login and one-use calls accept only metadata, never credentials or codes',()=>{
    const login=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'request-login',agent:'codex',accountId:'host-default',mailAddress:'fixture@naver.com'},'controller01');
    expect(parseAgentsToZUseActionRequest(login).accountVault).toEqual({operation:'request-login',agent:'codex',accountId:'host-default',mailAddress:'fixture@naver.com'});
    const fill=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'credential-fill',grantId:'b'.repeat(64)},'controller01');
    expect(parseAgentsToZUseActionRequest(fill).accountVault).toEqual({operation:'credential-fill',grantId:'b'.repeat(64)});
    for(const input of [{operation:'request-login',agent:'codex',accountId:'host-default',password:'secret'},{operation:'mail-code',grantId:'b'.repeat(64),code:'123456'},{operation:'credential-fill',grantId:'x'}])
      expect(()=>parseVaultEntryMcpRequest(input)).toThrow();
  });
  test('binds requests to the original session, permits one native opening, and never retries unknown outcomes', () => {
    let now=1000, serial=0;
    const host=new AccountVaultHost(()=>now,()=> (++serial).toString(16).padStart(64,'0'));
    const request=host.create('session_01','project_01',{kind:'site',origin:'https://example.com'});
    expect(host.status(request.requestId,'session_02','project_01')).toBeNull();
    expect(host.claim(request.requestId,'session_01','project_02')).toBeNull();
    expect(host.claim(request.requestId,'session_01','project_01')?.state).toBe('opening');
    expect(host.claim(request.requestId,'session_01','project_01')).toBeNull();
    expect(host.cancel(request.requestId,'session_01','project_01')).toBe(false);
    now+=10*60_000;
    expect(host.status(request.requestId,'session_01','project_01')?.state).toBe('unknown');
    expect(host.finish(request.requestId,'session_01','project_01','saved')).toBeNull();
    expect(host.claim(request.requestId,'session_01','project_01')).toBeNull();
  });
  test('a refusal before the Mac window opened returns the request to the person; an unknown outcome is still never reopened', async () => {
    let now=1000, serial=0;
    const host=new AccountVaultHost(()=>now,()=> (++serial).toString(16).padStart(64,'0'));
    const request=host.create('session_01','project_01',{kind:'site',origin:'https://example.com'});
    // Nothing was claimed, so there is nothing to give back.
    expect(host.release(request.requestId,'session_01','project_01')).toBe(false);
    expect(host.claim(request.requestId,'session_01','project_01')?.state).toBe('opening');
    expect(host.release(request.requestId,'session_02','project_01')).toBe(false);
    expect(host.release(request.requestId,'session_01','project_01')).toBe(true);
    expect(host.pending('session_01','project_01')?.requestId).toBe(request.requestId);
    // The same card can open the Mac window after the person closes the other one.
    expect(host.claim(request.requestId,'session_01','project_01')?.state).toBe('opening');
    expect(host.finish(request.requestId,'session_01','project_01','unknown')?.state).toBe('unknown');
    expect(host.release(request.requestId,'session_01','project_01')).toBe(false);
    expect(host.pending('session_01','project_01')).toBeNull();
    // A claim that outlived the request is unknown, not something to hand back.
    const late=host.create('session_02','project_01',{kind:'site',origin:'https://example.com'});
    host.claim(late.requestId,'session_02','project_01');now+=10*60_000;
    expect(host.release(late.requestId,'session_02','project_01')).toBe(false);
    expect(host.status(late.requestId,'session_02','project_01')?.state).toBe('unknown');
    // The card's route: the same closed shape as claim, and nothing else rides along.
    const local=new AccountVaultHost(()=>1000,()=>'a'.repeat(64));local.create('session_01','project_01',{kind:'site',origin:'https://example.com'});
    const call=(body:unknown)=>handleAccountVault(new Request('http://localhost/api/agent-runtime/account-vault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),local,true,(session,target)=>session==='session_01'&&target==='project_01');
    const id={sessionId:'session_01',targetId:'project_01',requestId:'a'.repeat(64)};
    expect(await (await call({operation:'release',...id})).json()).toEqual({success:true,released:false});
    await call({operation:'claim',...id});
    expect((await call({operation:'release',...id,result:'saved'})).status).toBe(400);
    expect(await (await call({operation:'release',...id})).json()).toEqual({success:true,released:true});
    expect((await (await call({operation:'pending',sessionId:'session_01',targetId:'project_01'})).json()).request.state).toBe('pending');
  });
  test('expires pending requests and applies the per-session and total limits', () => {
    let now=0, serial=0;
    const host=new AccountVaultHost(()=>now,()=> (++serial).toString(16).padStart(64,'0'));
    const input={kind:'site',origin:'https://example.com'};
    const first=host.create('session_01','project_01',input);
    expect(()=>host.create('session_01','project_01',input)).toThrow();
    for (let i=2;i<=4;i++) host.create(`session_0${i}`,'project_01',input);
    expect(()=>host.create('session_05','project_01',input)).toThrow();
    now=10*60_000;
    expect(host.status(first.requestId,'session_01','project_01')?.state).toBe('expired');
    expect(host.claim(first.requestId,'session_01','project_01')).toBeNull();
    expect(host.create('session_05','project_01',input).state).toBe('pending');
  });
  test('local card requests cannot read another session or send secret fields', async () => {
    const host=new AccountVaultHost(()=>1000,()=> 'a'.repeat(64));
    host.create('session_01','project_01',{kind:'site',origin:'https://example.com'});
    const call=(body:unknown,authorized=true)=>handleAccountVault(new Request('http://localhost/api/agent-runtime/account-vault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),host,authorized,(session,target)=>session==='session_01'&&target==='project_01');
    expect((await call({operation:'pending',sessionId:'session_01',targetId:'project_01'},false)).status).toBe(403);
    expect((await call({operation:'pending',sessionId:'session_02',targetId:'project_01'})).status).toBe(400);
    expect((await call({operation:'pending',sessionId:'session_01',targetId:'project_01',password:'fixture-secret'})).status).toBe(400);
    const response=await call({operation:'pending',sessionId:'session_01',targetId:'project_01'});
    expect((await response.json()).request.state).toBe('pending');
    await call({operation:'claim',sessionId:'session_01',targetId:'project_01',requestId:'a'.repeat(64)});
    expect((await call({operation:'finish',sessionId:'session_01',targetId:'project_01',requestId:'a'.repeat(64),result:'saved',exports:{apple:'file-ready',google:'off',password:'fixture-secret'}})).status).toBe(400);
    const finished=await call({operation:'finish',sessionId:'session_01',targetId:'project_01',requestId:'a'.repeat(64),result:'saved',exports:{apple:'file-ready',google:'off'}});
    expect((await finished.json()).request.exports).toEqual({apple:'file-ready',google:'off'});
  });
});

/**
 * AI 로그인 계정 wording (2026-12-07): no 「복구」 in the account screens, an account can be renamed from its card, and an
 * Antigravity account nobody has checked yet reads as unchecked (with its next step), not as broken and greyed out.
 */
import {describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliAccountStore} from '../src/cliAccountStore';
import {renderToStaticMarkup} from 'react-dom/server';
import {AccountManager,AiLoginAccountsSettings} from '../src/AiLoginAccounts';
import {cliAccountUsable} from '../src/CliAccountPicker';
import {AGY_NO_AUTO_CHECK_NOTE,CLI_ACCOUNT_RENAMED,cliAccountMacDefaultHint,cliAccountMacDefaultSelectable,cliAccountRenameSuggestion,cliAccountStatusLabel} from '../src/cliAccountLoginCopy';
import {cliAccountRequireSignedIn} from '../src/cliAccountManager';
import {HOST_CLI_ACCOUNT_ID,type CliAccountAgent,type CliAccountSummary} from '../src/cliAccountProtocol';

const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const ID='acct_00000000-0000-4000-8000-000000000001';
const account=(agent:CliAccountAgent,over:Partial<CliAccountSummary>={}):CliAccountSummary=>({id:ID,agent,label:'시험 계정',authState:'unknown',checkedAt:null,loginState:'idle',...over});
const host=(agent:CliAccountAgent):CliAccountSummary=>({id:HOST_CLI_ACCOUNT_ID,agent,label:'이 Mac 원래 로그인',authState:'signed-in',checkedAt:null,loginState:'idle'});
const manager=(agent:CliAccountAgent,s:CliAccountSummary)=>renderToStaticMarkup(<AccountManager agent={agent} busy={false} run={async()=>true} mac={null}
  state={{aliases:{},identities:{},items:[host(agent),s],setup:{},defaults:{mac:null,projects:{}}}}/>);
const makeDefault=(html:string)=>unescape(html).match(/<button[^>]*data-testid="ai-login-make-default-[^"]*"[^>]*>/)?.[0]??'';
const unescape=(html:string)=>html.replace(/&quot;/g,'"').replace(/&#x27;/g,"'").replace(/&amp;/g,'&');

describe('no 「복구」 in the account screens',()=>{
  test('the Grok Bot row says when to press its buttons in plain words',()=>{
    const html=renderToStaticMarkup(<AiLoginAccountsSettings showGrokBot/>);
    expect(html).toContain('아래 버튼은 Grok Bot 대화에서 이 Mac의 아젠투지를 처음 쓸 때, 또는 연결이 끊겨 다시 이어야 할 때 누르세요.');
    expect(html).not.toContain('복구');
  });
  test('no account screen source writes 「복구」 itself (cliAccountLoginCopy names it only to drop it from a suggested name)',()=>{
    for(const file of ['src/AiLoginAccounts.tsx','src/CliAccountPicker.tsx','src/CliAccountDuplicates.tsx','src/AccountSets.tsx'])
      expect(read(file).replace(/cli-account-recovery/g,'')).not.toContain('복구');
  });
});

describe('「이름 바꾸기」 on an account card',()=>{
  test('each added account offers a rename that keeps its login and selections',()=>{
    const html=manager('codex',account('codex',{authState:'signed-in'}));
    expect(html).toContain('>이름 바꾸기</button>');
    expect(CLI_ACCOUNT_RENAMED).toBe('이름을 바꿨습니다. 로그인과 선택은 그대로입니다.');
  });
  test('the suggested name drops a leftover 「(복구)」 but never renames by itself',()=>{
    expect(cliAccountRenameSuggestion('업무 (복구)')).toBe('업무');
    expect(cliAccountRenameSuggestion('업무(복구)')).toBe('업무');
    expect(cliAccountRenameSuggestion('업무 계정')).toBe('업무 계정');
    expect(cliAccountRenameSuggestion('(복구)')).toBe('(복구)');
  });
  test('the suggestion never collides with another account of the same CLI (the store refuses a duplicate name)',()=>{
    // The owner's case: 「<P>」 and 「<P> (복구)」 side by side. Suggesting 「<P>」 would always end in 「중복되지 않는 계정 이름을 입력하세요.」.
    expect(cliAccountRenameSuggestion('업무 (복구)',['업무'])).toBe('업무 (복구)');
    expect(cliAccountRenameSuggestion('업무 (복구)',['개인'])).toBe('업무');
    expect(read('src/AiLoginAccounts.tsx')).toContain('cliAccountRenameSuggestion(s.label,added.filter(o=>o.id!==s.id).map(o=>o.label))');
  });
});

test('the store accepts what the card suggests: a free stripped name saves, a taken one is not offered',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'atz-rename-'));
  try{
    const store=new CliAccountStore(dir),rid=()=>crypto.randomUUID();
    const kept=await store.create('codex','업무',rid()),repaired=await store.create('codex','업무 (복구)',rid());
    const taken=()=>store.profiles('codex').filter(p=>p.id!==repaired.id).map(p=>p.label);
    // Without the check the stripped name is refused by the store.
    await expect(store.edit(repaired.id,'업무',rid(),()=>false)).rejects.toThrow('중복되지 않는 계정 이름');
    expect(cliAccountRenameSuggestion(repaired.label,taken())).toBe('업무 (복구)');
    await store.edit(kept.id,'개인',rid(),()=>false);
    const suggested=cliAccountRenameSuggestion(repaired.label,taken());
    expect(suggested).toBe('업무');
    await store.edit(repaired.id,suggested,rid(),()=>false);
    expect(store.profiles('codex').map(p=>p.label).sort()).toEqual(['개인','업무']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

describe('an Antigravity account nobody has checked yet',()=>{
  test('reads as unchecked with its next step, not 「확인 필요」',()=>{
    expect(cliAccountStatusLabel('agy',account('agy'))).toBe('아직 확인 안 함 · 「상태 확인」을 누르세요');
    expect(cliAccountStatusLabel('codex',account('codex'))).toBe('확인 필요');
    expect(cliAccountStatusLabel('agy',account('agy',{authState:'signed-in'}))).toBe('로그인됨');
    expect(cliAccountStatusLabel('agy',account('agy',{authState:'signed-out'}))).toBe('로그인 필요');
    expect(cliAccountStatusLabel('agy',account('agy',{loginState:'authenticating'}))).toBe('로그인 진행 중');
    expect(cliAccountStatusLabel('agy',account('agy',{loginState:'failed'}))).toBe('로그인 미완료 · 상태 확인 필요');
  });
  test('can still be chosen: the Mac checks it when chosen, as the Workroom and project screen already allow',()=>{
    expect(cliAccountUsable(account('agy'))).toBe(true);
    expect(cliAccountMacDefaultSelectable('agy',account('agy'))).toBe(true);
    expect(cliAccountMacDefaultSelectable('agy',account('agy',{authState:'signed-out'}))).toBe(false);
    expect(cliAccountMacDefaultSelectable('agy',account('agy',{loginState:'authenticating'}))).toBe(false);
    const html=unescape(manager('agy',account('agy')));
    const button=makeDefault(html);
    expect(button).not.toBe('');
    expect(button).not.toMatch(/\sdisabled=/);
    // It tells the person that choosing it opens this account's keychain to check it.
    const hint='로그인 상태를 아직 확인하지 않았습니다. 「상태 확인」을 누르세요. 바로 고르면 이 계정의 키체인을 열어 확인한 뒤 정합니다.';
    expect(cliAccountMacDefaultHint('agy',account('agy'))).toBe(hint);
    expect(button).toContain(hint);
    expect(html).toContain('아직 확인 안 함 · 「상태 확인」을 누르세요');
    expect(html).not.toMatch(/· 확인 필요/);
  });
  test('Codex and Claude keep the old rule: only a signed-in account can be this Mac\'s default',()=>{
    for(const agent of ['codex','claude'] as const){
      expect(cliAccountMacDefaultSelectable(agent,account(agent))).toBe(false);
      expect(cliAccountMacDefaultSelectable(agent,account(agent,{loginState:'failed'}))).toBe(false);
      expect(cliAccountMacDefaultSelectable(agent,account(agent,{authState:'signed-out'}))).toBe(false);
      expect(cliAccountMacDefaultSelectable(agent,account(agent,{authState:'signed-in'}))).toBe(true);
      expect(cliAccountMacDefaultSelectable(agent,host(agent))).toBe(true);
      expect(makeDefault(manager(agent,account(agent)))).toMatch(/\sdisabled=/);
      expect(makeDefault(manager(agent,account(agent,{authState:'signed-in'})))).not.toMatch(/\sdisabled=/);
      expect(cliAccountMacDefaultHint(agent,account(agent))).toBe('로그인 상태를 아직 확인하지 않았습니다. 「상태 확인」을 누르세요. 확인되면 이 Mac 기본으로 정할 수 있습니다.');
    }
  });
  test('a signed-out account keeps the old reason; a signed-in one says what the default does',()=>{
    expect(cliAccountMacDefaultHint('agy',account('agy',{authState:'signed-out'}))).toBe('공식 로그인을 마친 뒤 이 Mac 기본으로 정할 수 있습니다.');
    expect(cliAccountMacDefaultHint('agy',account('agy',{authState:'signed-in'}))).toBe('따로 고르지 않은 모든 프로젝트의 새 작업에 이 계정을 씁니다.');
    expect(makeDefault(manager('agy',account('agy',{authState:'signed-out'})))).toMatch(/\sdisabled=/);
  });
  test('after a failed login the hint agrees with the status label (로그인 미완료), not «not checked yet»',()=>{
    const failed=account('agy',{loginState:'failed'});
    expect(cliAccountStatusLabel('agy',failed)).toBe('로그인 미완료 · 상태 확인 필요');
    expect(cliAccountMacDefaultHint('agy',failed)).toBe('로그인을 마치지 못했습니다. 마쳤다면 「상태 확인」을 누르세요. 바로 고르면 이 계정의 키체인을 열어 확인한 뒤 정합니다.');
    expect(cliAccountMacDefaultHint('codex',account('codex',{loginState:'failed'}))).not.toContain('아직 확인하지 않았습니다');
  });
  test('the Workroom picker on a phone does not point at a 「상태 확인」 button it does not show',()=>{
    expect(cliAccountStatusLabel('agy',account('agy'),true)).toBe('아직 확인 안 함 · Mac에서 「상태 확인」 필요');
    expect(cliAccountStatusLabel('agy',account('agy'),false)).toBe('아직 확인 안 함 · 「상태 확인」을 누르세요');
    expect(cliAccountStatusLabel('agy',account('agy',{authState:'signed-in'}),true)).toBe('로그인됨');
    expect(read('src/CliAccountPicker.tsx')).toContain("cliAccountStatusLabel(agent,{authState:s.authState,loginState:'idle'},remote)");
  });
  test('choosing an account whose check had no clear answer says the check failed, not «log in first»',()=>{
    expect(()=>cliAccountRequireSignedIn('signed-in')).not.toThrow();
    expect(()=>cliAccountRequireSignedIn('signed-out')).toThrow('이 계정의 공식 로그인을 먼저 완료하세요.');
    expect(()=>cliAccountRequireSignedIn('unknown')).toThrow('이 계정의 로그인 상태를 확인하지 못했습니다. 「상태 확인」을 눌러 확인한 뒤 다시 고르세요.');
  });
  test('the Antigravity manager says why the app does not check it by itself',()=>{
    expect(AGY_NO_AUTO_CHECK_NOTE).toBe('Antigravity는 계정마다 키체인을 열어야 해서 앱이 저절로 확인하지 않습니다. 각 계정의 「상태 확인」을 누르세요.');
    expect(manager('agy',account('agy'))).toContain(AGY_NO_AUTO_CHECK_NOTE);
    expect(manager('codex',account('codex'))).not.toContain(AGY_NO_AUTO_CHECK_NOTE);
  });
  test('the 이 Mac 기본 dropdown uses the same rule (and hint) as the card',()=>{
    const source=read('src/AiLoginAccounts.tsx');
    expect(source).not.toContain("s.authState!=='signed-in'");
    expect(source).toContain('title={cliAccountMacDefaultHint(agent,s)} disabled={!cliAccountMacDefaultSelectable(agent,s)&&s.id!==mac}');
  });
});

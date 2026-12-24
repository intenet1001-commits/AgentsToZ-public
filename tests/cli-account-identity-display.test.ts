import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AUTO_CHECK_INTERVAL_MS,AUTO_CHECK_STALE_MS,CliAccountManager} from '../src/cliAccountManager';
import {CliAccountStore} from '../src/cliAccountStore';
import {parseCliAccountIdentity} from '../src/cliAccountIdentity';
import {duplicateAccountGroupNotice,duplicateAccountGroups,HOST_CLI_ACCOUNT_ID,maskAccountEmail,maskedCliAccountIdentity,normalizeCliAccountIdentities} from '../src/cliAccountProtocol';

const dirs:string[]=[];const managers:CliAccountManager[]=[];
afterEach(async()=>{for(const m of managers.splice(0))await m.shutdown();for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
let n=0;const rid=()=>`identity-request-${++n}-${Date.now()}`;

/** A Codex auth.json as the CLI stores it: an id_token whose claims carry the address and plan. Fixture values only. */
const codexAuth=(accountId:string,email:string,plan:string)=>{
  const claims=Buffer.from(JSON.stringify({email,'https://api.openai.com/auth':{chatgpt_account_id:accountId,chatgpt_plan_type:plan}})).toString('base64url');
  return JSON.stringify({auth_mode:'chatgpt',tokens:{id_token:'eyJhbGciOiJub25lIn0.'+claims+'.sig',access_token:'access-SECRET-fixture',refresh_token:'refresh-SECRET-fixture',account_id:accountId}});
};

test('masking keeps one or two characters and the domain; plans come from a fixed list only',()=>{
  expect(maskAccountEmail('nhux.owner@naver.com')).toBe('nh***@naver.com');
  expect(maskAccountEmail('abc@Example.COM')).toBe('a***@example.com');
  expect(maskAccountEmail('a@b.co')).toBe('a***@b.co');
  for(const bad of ['', 'no-at-sign', 'x@localhost', 'two@@ats.com', 'sp ace@x.com', '***@x.com', 1, null, 'a'.repeat(300)+'@x.com'])expect(maskAccountEmail(bad)).toBeNull();
  expect(maskedCliAccountIdentity('nhux.owner@naver.com','pro')).toBe('nh***@naver.com · Pro');
  expect(maskedCliAccountIdentity('me.personal@gmail.com','go')).toBe('me***@gmail.com · Go');
  expect(maskedCliAccountIdentity('me.personal@gmail.com','<script>')).toBe('me***@gmail.com');
  // The wire check: only masked shapes for listed IDs survive — a full address never does.
  const items=[{id:HOST_CLI_ACCOUNT_ID},{id:'acct_00000000-0000-4000-8000-000000000001'}];
  expect(normalizeCliAccountIdentities({[HOST_CLI_ACCOUNT_ID]:'nh***@naver.com · Pro',acct_00000000_0000:'a***@b.co'},items)).toEqual({[HOST_CLI_ACCOUNT_ID]:'nh***@naver.com · Pro'});
  expect(normalizeCliAccountIdentities({[HOST_CLI_ACCOUNT_ID]:'nhux.owner@naver.com'},items)).toEqual({});
  expect(normalizeCliAccountIdentities({[HOST_CLI_ACCOUNT_ID]:'nh***@naver.com · Pro · token'},items)).toEqual({});
  expect(normalizeCliAccountIdentities([],items)).toEqual({});
});

test('the parser masks on the spot: neither the address nor a token is in what it returns',()=>{
  const codex=parseCliAccountIdentity('codex',codexAuth('acct-one','nhux.owner@naver.com','pro'));
  expect(codex).toEqual({id:'acct-one',masked:'nh***@naver.com · Pro'});
  const claude=parseCliAccountIdentity('claude',JSON.stringify({oauthAccount:{accountUuid:'uuid-1',emailAddress:'claude.user@example.com'}}));
  expect(claude).toEqual({id:'uuid-1',masked:'cl***@example.com'});
  expect(JSON.stringify([codex,claude])).not.toMatch(/nhux\.owner|claude\.user|SECRET|id_token/);
  expect(parseCliAccountIdentity('agy','{}')).toBeNull();
  // An API-key login has no ChatGPT identity to show.
  expect(parseCliAccountIdentity('codex',JSON.stringify({auth_mode:'apikey',OPENAI_API_KEY:'sk-SECRET'}))).toBeNull();
});

/** The owner's case (2026-12-01): 「NHUX」 and 「개인계정」 hold the personal Go login; 「NHUX (복구)」 is this Mac's own NHUX Pro login. */
async function ownerCase(probe?:(home:string)=>Promise<'signed-in'|'signed-out'|'unknown'>,clock?:{t:number}){
  const home=mkdtempSync(join(tmpdir(),'identity-display-'));dirs.push(home);
  const store=new CliAccountStore(home);
  const manager=new CliAccountManager({store,executable:()=>'/fixture/codex',realHome:home,env:{HOME:home},
    ...(probe?{probe:async(_a,_e,env)=>probe(String(env.CODEX_HOME))}:{}),...(clock?{now:()=>clock.t}:{})});
  managers.push(manager);
  const nhux=await store.create('codex','NHUX',rid()),personal=await store.create('codex','개인계정',rid()),restored=await store.create('codex','NHUX (복구)',rid());
  const own=join(home,'.codex');mkdirSync(own,{recursive:true,mode:0o700});
  const write=(dir:string,contents:string)=>writeFileSync(join(dir,'auth.json'),contents,{mode:0o600});
  write(store.directory(nhux.id),codexAuth('acct-personal','me.personal@gmail.com','go'));
  write(store.directory(personal.id),codexAuth('acct-personal','me.personal@gmail.com','go'));
  write(store.directory(restored.id),codexAuth('acct-nhux','nhux.owner@naver.com','pro'));
  write(own,codexAuth('acct-nhux','nhux.owner@naver.com','pro'));
  return {home,store,manager,nhux,personal,restored};
}

test('each profile shows the login it really holds, and duplicates are grouped by that login',async()=>{
  const {manager,nhux,personal,restored}=await ownerCase();
  const items=manager.list('codex'),aliases=manager.aliases('codex',items),identities=manager.identities('codex',items);
  expect(identities).toEqual({[nhux.id]:'me***@gmail.com · Go',[personal.id]:'me***@gmail.com · Go',[restored.id]:'nh***@naver.com · Pro',[HOST_CLI_ACCOUNT_ID]:'nh***@naver.com · Pro'});
  // What the local management response carries never holds the address, an account ID or a token.
  expect(JSON.stringify({items,aliases,identities})).not.toMatch(/me\.personal|nhux\.owner|acct-personal|acct-nhux|SECRET|id_token/);
  expect(normalizeCliAccountIdentities(identities,items)).toEqual(identities);
  const groups=duplicateAccountGroups(items,aliases,identities);
  expect(groups).toHaveLength(2);
  const personalGroup=groups.find(g=>g.ids.includes(nhux.id))!,nhuxGroup=groups.find(g=>g.ids.includes(restored.id))!;
  expect(personalGroup).toEqual({ids:[nhux.id,personal.id],identity:'me***@gmail.com · Go',keepId:nhux.id,removable:[personal.id]});
  expect(nhuxGroup).toEqual({ids:[restored.id,HOST_CLI_ACCOUNT_ID],identity:'nh***@naver.com · Pro',keepId:restored.id,removable:[]});
  const notice=duplicateAccountGroupNotice(personalGroup,items);
  expect(notice).toContain('‘NHUX’·‘개인계정’은(는) 같은 로그인(me***@gmail.com · Go)입니다.');
  expect(notice).toContain('‘개인계정’은(는) 목록에서 제외할 수 있습니다');
  expect(notice).toContain('「공식 로그인」으로 맞는 계정에 다시 로그인');
  // This Mac's own login is never offered for removal, so that group only informs.
  expect(duplicateAccountGroupNotice(nhuxGroup,items)).not.toContain('제외');
  // The profile in use is the one suggested to keep.
  expect(duplicateAccountGroups(items,aliases,identities,personal.id).find(g=>g.ids.includes(nhux.id))).toMatchObject({keepId:personal.id,removable:[nhux.id]});
  // In use as this Mac's own login: the lone added profile with that login is still not offered for removal.
  expect(duplicateAccountGroups(items,aliases,identities,HOST_CLI_ACCOUNT_ID).find(g=>g.ids.includes(restored.id))).toMatchObject({keepId:restored.id,removable:[]});
  // The Workroom selection's labels carry 「…과 같은 계정」; the notice still names plain profiles.
  const selection=manager.selection('project-fixture-01','codex').items;
  expect(duplicateAccountGroupNotice(duplicateAccountGroups(selection,aliases,identities).find(g=>g.ids.includes(nhux.id))!,selection)).toContain('‘NHUX’·‘개인계정’');
});

test('opening an account screen checks unknown or stale accounts, at most once per account per interval',async()=>{
  const clock={t:Date.parse('2026-12-01T09:00:00Z')};
  const probed:string[]=[];let answer:'signed-in'|'signed-out'|'unknown'='unknown';
  const {manager,store}=await ownerCase(async home=>{probed.push(home);return answer;},clock);
  await store.create('agy','G',rid());
  // The defaults read (앱 설정) also checks; three added Codex profiles, one at a time.
  await manager.manage({operation:'defaults',agent:'codex',targetIds:[]});
  expect(probed).toHaveLength(3);
  // An unknown answer is not retried right away…
  await manager.manage({operation:'list',agent:'codex'});expect(probed).toHaveLength(3);
  clock.t+=AUTO_CHECK_INTERVAL_MS-1;await manager.manage({operation:'list',agent:'codex'});expect(probed).toHaveLength(3);
  // …but once the interval has passed, so the list does not stay at 「확인 필요」.
  answer='signed-in';clock.t+=1;
  const listed=await manager.manage({operation:'list',agent:'codex'});
  expect(probed).toHaveLength(6);expect(listed.slice(1).map(s=>s.authState)).toEqual(['signed-in','signed-in','signed-in']);
  // A definite answer is fresh until it is stale.
  clock.t+=AUTO_CHECK_INTERVAL_MS;await manager.manage({operation:'list',agent:'codex'});expect(probed).toHaveLength(6);
  clock.t+=AUTO_CHECK_STALE_MS;await manager.manage({operation:'list',agent:'codex'});expect(probed).toHaveLength(9);
  // Antigravity is never probed on its own.
  expect((await manager.manage({operation:'list',agent:'agy'}))[1]).toMatchObject({authState:'unknown',checkedAt:null});
  expect(probed).toHaveLength(9);
});

test('account screens that ask for every agent at once each get their own accounts checked',async()=>{
  const clock={t:Date.parse('2026-12-01T09:00:00Z')};const probed:string[]=[];
  const home=mkdtempSync(join(tmpdir(),'identity-agents-'));dirs.push(home);
  const store=new CliAccountStore(home);
  const manager=new CliAccountManager({store,executable:agent=>'/fixture/'+agent,realHome:home,env:{HOME:home},now:()=>clock.t,
    probe:async agent=>{await new Promise(r=>setTimeout(r,30));probed.push(agent);return 'signed-in';}});managers.push(manager);
  await store.create('codex','C',rid());await store.create('claude','L',rid());
  const [codex,claude]=await Promise.all([manager.manage({operation:'defaults',agent:'codex',targetIds:[]}),manager.manage({operation:'defaults',agent:'claude',targetIds:[]})]);
  expect(probed.sort()).toEqual(['claude','codex']);
  // The added profile of each agent (after 「현재 CLI 계정」, which is never probed here) came back checked.
  expect(codex.slice(1).map(s=>s.authState)).toEqual(['signed-in']);
  expect(claude.slice(1).map(s=>s.authState)).toEqual(['signed-in']);
});

test('a background re-check that cannot tell leaves a confirmed answer; the person\'s own check records what it found',async()=>{
  const clock={t:Date.parse('2026-12-01T09:00:00Z')};let answer:'signed-in'|'signed-out'|'unknown'='signed-in';
  const {manager,nhux}=await ownerCase(async()=>answer,clock);
  expect((await manager.manage({operation:'list',agent:'codex'})).slice(1).map(s=>s.authState)).toEqual(['signed-in','signed-in','signed-in']);
  // Stale, and the probe now times out: the confirmed answer stays.
  answer='unknown';clock.t+=AUTO_CHECK_STALE_MS;
  expect((await manager.manage({operation:'list',agent:'codex'})).slice(1).map(s=>s.authState)).toEqual(['signed-in','signed-in','signed-in']);
  // A definite change is recorded by the same automatic path.
  answer='signed-out';clock.t+=AUTO_CHECK_INTERVAL_MS;
  expect((await manager.manage({operation:'list',agent:'codex'})).slice(1).map(s=>s.authState)).toEqual(['signed-out','signed-out','signed-out']);
  // 「상태 확인」 is the person asking: an unknown answer is what they are told.
  answer='unknown';await manager.manage({operation:'check',accountId:nhux.id,requestId:rid()});
  expect(manager.list('codex').find(s=>s.id===nhux.id)?.authState).toBe('unknown');
});

test('removing a duplicate profile moves the places that chose it to the entry holding the same login',async()=>{
  const {manager,store,nhux,personal,restored}=await ownerCase();
  // No Mac default: 「NHUX」 and 「개인계정」 are one login; project P chose 「개인계정」, project Q chose 「NHUX (복구)」 (= this Mac's own login).
  await store.setProject('project-fixture-01','codex',personal.id,rid());
  await store.setProject('project-fixture-02','codex',restored.id,rid());
  await store.setMacDefault('codex',personal.id,rid());
  await manager.manage({operation:'archive',accountId:personal.id,requestId:rid()});
  // P and this Mac's default keep the same login through its twin, not this Mac's own (different) login.
  expect(store.explicit('project-fixture-01','codex')).toBe(nhux.id);
  expect(store.macDefault('codex')).toBe(nhux.id);
  // The twin of 「NHUX (복구)」 is this Mac's own login: the project names it, so a Mac default of another login cannot take it.
  await manager.manage({operation:'archive',accountId:restored.id,requestId:rid()});
  expect(store.explicit('project-fixture-02','codex')).toBe(HOST_CLI_ACCOUNT_ID);
  expect(store.selected('project-fixture-02','codex')).toBe(HOST_CLI_ACCOUNT_ID);
  // A profile with no twin: its places are released as before.
  await store.setProject('project-fixture-03','codex',nhux.id,rid());
  await manager.manage({operation:'archive',accountId:nhux.id,requestId:rid()});
  expect(store.explicit('project-fixture-01','codex')).toBeNull();expect(store.explicit('project-fixture-03','codex')).toBeNull();expect(store.macDefault('codex')).toBeNull();
});

test('no automatic check runs while a login is open, and none starts a login',async()=>{
  const clock={t:Date.parse('2026-12-01T09:00:00Z')};const probed:string[]=[];let logins=0;
  const home=mkdtempSync(join(tmpdir(),'identity-login-'));dirs.push(home);
  const store=new CliAccountStore(home);let finish!:(v:boolean)=>void;
  const manager=new CliAccountManager({store,executable:()=>'/fixture/codex',now:()=>clock.t,probe:async(_a,_e,env)=>{probed.push(String(env.CODEX_HOME));return 'signed-out';},
    login:()=>{logins++;const finished=new Promise<boolean>(r=>finish=r);return {finished,stop:async()=>{finish(false);await finished;}};}});managers.push(manager);
  const a=await store.create('codex','A',rid());await store.create('codex','B',rid());
  await manager.manage({operation:'login',accountId:a.id,requestId:rid()});
  await manager.manage({operation:'list',agent:'codex'});
  expect(probed).toHaveLength(0);expect(logins).toBe(1);
  await manager.manage({operation:'cancel-login',accountId:a.id,requestId:rid()});
  // After the login: the never-checked profile is checked; the cancelled one waits for the person's own 상태 확인.
  const listed=await manager.manage({operation:'list',agent:'codex'});
  expect(probed).toHaveLength(1);expect(logins).toBe(1);
  expect(listed.find(s=>s.id===a.id)).toMatchObject({loginState:'failed'});
});

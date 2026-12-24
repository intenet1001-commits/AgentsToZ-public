import {afterEach,beforeEach,describe,expect,test} from 'bun:test';
import {chmodSync,existsSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ACCOUNT_SETS_MAX,isAccountSetOperation,matchingAccountSet,newAccountSetId,normalizeAccountSetRequest,normalizeAccountSets,type AccountSet} from '../src/accountSetsProtocol';
import {AccountSetStore} from '../src/accountSetsStore';

const CODEX='acct_11111111-1111-4111-8111-111111111111';
const CLAUDE='acct_22222222-2222-4222-8222-222222222222';
const GH='pcli_33333333-3333-4333-8333-333333333333';
let dir='';
beforeEach(()=>{dir=mkdtempSync(join(tmpdir(),'account-sets-'));chmodSync(dir,0o700);});
afterEach(()=>rmSync(dir,{recursive:true,force:true}));
const save=(store:AccountSetStore,id:string,name:string,members:Record<string,string>)=>store.handle({operation:'set-save',set:{id,name,members}});

describe('account set requests', () => {
  test('only the three set operations are intercepted before the account manager', () => {
    for(const op of ['sets','set-save','set-delete'])expect(isAccountSetOperation(op)).toBe(true);
    for(const op of ['defaults','mac-default','project','create',undefined])expect(isAccountSetOperation(op)).toBe(false);
  });
  test('members are account IDs of the right family and come back in a fixed order', () => {
    const id=newAccountSetId();
    const r=normalizeAccountSetRequest({operation:'set-save',set:{id,name:'회사 업무',members:{'cli:github':GH,'ai:claude':CLAUDE,'ai:codex':'host-default'}}});
    expect(r.operation==='set-save'&&Object.keys(r.set.members)).toEqual(['ai:codex','ai:claude','cli:github']);
    // A Workroom account ID is not a service account and the other way round.
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{'cli:github':CLAUDE}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{'ai:codex':GH}}})).toThrow();
    // Supabase's hashed native profiles exist only for this Mac's switch and cannot be bound to a project.
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{'cli:supabase':'native:0123456789abcdef'}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{'cli:aws':GH}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{}}})).toThrow('하나 이상');
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:' 앞 공백',members:{'ai:codex':CODEX}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x'.repeat(41),members:{'ai:codex':CODEX}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id:'aset_nope',name:'x',members:{'ai:codex':CODEX}}})).toThrow();
    expect(()=>normalizeAccountSetRequest({operation:'set-save',set:{id,name:'x',members:{'ai:codex':CODEX},token:'secret'}})).toThrow();
  });
  test('a set matches when every member equals the current choice; unknown kinds never match', () => {
    const work:AccountSet={id:newAccountSetId(),name:'work',members:{'ai:codex':CODEX,'cli:github':GH},updatedAt:new Date().toISOString()};
    expect(matchingAccountSet([work],{'ai:codex':CODEX,'cli:github':GH,'ai:claude':'host-default'})?.id).toBe(work.id);
    expect(matchingAccountSet([work],{'ai:codex':CODEX})).toBeNull();
    expect(matchingAccountSet([work],{'ai:codex':CODEX,'cli:github':'pcli_gh_someone'})).toBeNull();
    expect(matchingAccountSet([work],{'ai:codex':CODEX,'cli:github':'pcli_gh_someone'},(kind,a,b)=>kind==='cli:github'||a===b)?.id).toBe(work.id);
  });
});

describe('account set store', () => {
  test('save is an upsert by the client ID, so a resent request does not make a second set', () => {
    const store=new AccountSetStore(dir),id=newAccountSetId();
    save(store,id,'회사 업무',{'ai:codex':CODEX});
    const again=save(store,id,'회사 업무',{'ai:codex':CODEX});
    expect(again).toHaveLength(1);
    const renamed=save(store,id,'회사',{'ai:codex':CODEX,'ai:claude':CLAUDE});
    expect(renamed).toHaveLength(1);
    expect(renamed[0]!.name).toBe('회사');
    expect(renamed[0]!.members).toEqual({'ai:codex':CODEX,'ai:claude':CLAUDE});
  });
  test('the file is private and holds names and account IDs only', () => {
    const store=new AccountSetStore(dir);
    save(store,newAccountSetId(),'개인',{'cli:github':GH});
    const file=join(dir,'cli-accounts-v1','account-sets.json');
    expect(statSync(file).mode&0o777).toBe(0o600);
    expect(statSync(join(dir,'cli-accounts-v1')).mode&0o777).toBe(0o700);
    const saved=JSON.parse(readFileSync(file,'utf8'));
    expect(saved.version).toBe(1);
    expect(Object.keys(saved.sets[0]).sort()).toEqual(['id','members','name','updatedAt']);
    expect(normalizeAccountSets(store.handle({operation:'sets'}))).toHaveLength(1);
  });
  test('names are unique regardless of case and the count is capped', () => {
    const store=new AccountSetStore(dir);
    save(store,newAccountSetId(),'Work',{'ai:codex':CODEX});
    expect(()=>save(store,newAccountSetId(),'work',{'ai:codex':CODEX})).toThrow('같은 이름');
    for(let i=1;i<ACCOUNT_SETS_MAX;i++)save(store,newAccountSetId(),`set ${i}`,{'ai:codex':CODEX});
    expect(()=>save(store,newAccountSetId(),'one more',{'ai:codex':CODEX})).toThrow(`${ACCOUNT_SETS_MAX}개`);
  });
  test('delete is idempotent and reading before any save creates nothing', () => {
    const store=new AccountSetStore(dir),id=newAccountSetId();
    expect(store.handle({operation:'sets'})).toEqual([]);
    expect(existsSync(join(dir,'cli-accounts-v1'))).toBe(false);
    save(store,id,'x',{'ai:codex':CODEX});
    expect(store.handle({operation:'set-delete',id})).toEqual([]);
    expect(store.handle({operation:'set-delete',id})).toEqual([]);
  });
  test('a replaced or widened file is refused instead of read', () => {
    const store=new AccountSetStore(dir);
    save(store,newAccountSetId(),'x',{'ai:codex':CODEX});
    const file=join(dir,'cli-accounts-v1','account-sets.json');
    chmodSync(file,0o644);
    expect(()=>store.handle({operation:'sets'})).toThrow('읽을 수 없습니다');
    rmSync(file);
    const elsewhere=join(dir,'elsewhere.json');writeFileSync(elsewhere,JSON.stringify({version:1,sets:[]}),{mode:0o600});
    symlinkSync(elsewhere,file);
    expect(()=>store.handle({operation:'sets'})).toThrow();
  });
  test('an account folder another user could write is refused', () => {
    mkdirSync(join(dir,'cli-accounts-v1'),{mode:0o700});chmodSync(join(dir,'cli-accounts-v1'),0o755);
    expect(()=>new AccountSetStore(dir).handle({operation:'sets'})).toThrow('접근 권한');
  });
});

import {describe,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeviceReturnAckError,DeviceReturnAckStore} from '../src/deviceReturnAcknowledgements';
import {browserLoginsLine,browserProfileLoginSplit,deviceCredentialState,deviceCredentialTable,deviceReturnAckTime,deviceReturnDecisions,deviceReturnKeysAction,deviceReturnSeat,deviceReturnSections,KEYCHAIN_VALUE_MISSING_TEXT,SEAT_OUTSIDE_CONFIRM_TEXT,summarizeReturnWork,summarizeReturnWorkItems,type DeviceReturnCheckData} from '../src/deviceReturnCheck';
import {createHash} from 'node:crypto';
import {deviceReturnEndState,RETURN_HOOK_FILES,RETURN_MARKER_FILES,RETURN_MEMORY_FOLDER,RETURN_QUIET_NOTE,RETURN_QUIET_TITLE,RETURN_REGENERATED_FILES,RETURN_REMOVED_LEGACY_FILES,
  RETURN_TESTER_FILES,returnChangeAppWritten,returnPathOrigin,returnProjectMemoryBacked,returnUntrackedMarkerFileIsApp,returnWorkProblem,returnWorkQuiet,
  WINDOWS_KEY_FILE_TEXT,type ReturnAppFileRead} from '../src/deviceReturnCheck';
import {APP_RUNNER_PATH,FULL_FILE_PATHS,HOOK_JSON_FILES,MARKER_FILES,TESTER_METADATA_PATH} from '../src/appGeneratedChanges';
import {withSharedOutputStyle} from '../src/agentOutputStyle';
import {DEVICE_CREDENTIAL_ROWS,DEVICE_KEY_BACKUP_SOURCE_LABELS,DEVICE_OTHER_CLI_PROVIDER_LABELS,deviceDecideAckText,LOCAL_DATA_KEY_COUNT,LOCAL_DATA_KEY_GROUPS,LOCAL_DATA_KEYS_NOT_MOVED_TEXT} from '../src/deviceKeyBackupCatalog';
import {collectDeviceReturnMemories} from '../src/deviceReturnMemories';
import {freshCommunitySeatRead,normalizeCommunitySeatReply} from '../src/communitySeniorLease';
import {PLATFORM_CLI_LABELS,PLATFORM_CLI_PROVIDERS} from '../src/platformCliProtocol';

/** The catalog without the 「decide」 row: what readiness looks like once the owner has decided it (finding N). */
const DECIDED=DEVICE_CREDENTIAL_ROWS.filter(r=>r.move!=='decide');

const branch=(name:string,upstream:string|null,ahead:number|null)=>({name,sha:'a'.repeat(40),upstream,ahead,behind:0});
/** What the scan always reports for a readable repository besides branches and worktrees (nothing found). */
const READ={ignoredSecretNames:[],ignoredSecretCount:0,ignoredScanComplete:true,branchesTruncated:false,worktreesTruncated:false,detachedUnpushed:0,stashCount:0};
const worktree=(main:boolean,dirty:boolean|null)=>({key:'k',main,rootKey:null,relPath:null,branch:'main',head:null,detached:false,changes:null,dirty,path:'/never/shown'});

function clean():DeviceReturnCheckData{
  return {
    scannedAt:'2026-12-12T00:00:00.000Z',
    work:{projects:[summarizeReturnWork({...READ,name:'AgentsToZ',state:'ok',branches:[branch('main','origin/main',0)],worktrees:[worktree(true,false)]})],truncated:false},
    memories:{items:[{name:'AgentsToZ',cloudBacked:true,hasGithub:true}],unreadable:0},
    credentials:{rows:[{id:'ext-ai.tavily',present:true},{id:'ext-ai.jev',present:false},{id:'voice.openai',present:true},{id:'voice.gemini',present:false},{id:'call.kat',present:false},
      {id:'platform-cli.github',present:true},{id:'platform-cli.other',present:false}],lastExport:{createdAt:'2026-12-12T00:00:00.000Z',coversAll:true},needsFile:false,ownerConfirm:'available'},
  };
}
const browser={state:'ok' as const,profiles:[{label:'기본 프로필',count:7}]};

describe('반납 점검',()=>{
  test('「반납 준비 완료」 only when every check is ✅ — browser logins never decide it',()=>{
    const ready=deviceReturnSections(clean(),{state:'none'},browser,{catalog:DECIDED});
    expect(ready.ready).toBe(true);
    expect(ready.sections.map(s=>[s.id,s.ok])).toEqual([['work',true],['memories',true],['credentials',true],['seat',true],['browser',null]]);
    expect(deviceReturnSections(clean(),{state:'none'},{state:'unavailable'},{catalog:DECIDED}).ready).toBe(true);
    // Not read yet is never ready.
    expect(deviceReturnSections(null,{state:'none'},browser,{catalog:DECIDED}).ready).toBe(false);
    expect(deviceReturnSections(clean(),null,browser,{catalog:DECIDED}).ready).toBe(false);
  });

  test('N: the 「agentstoz-api」 row not yet acknowledged keeps 인증키 ⚠️ 「용도 확인 필요」 — never a silent ✅',()=>{
    // Changed 2026-12-12 (S4): unacknowledged is still not ready; the line now says how to answer it (the tick below).
    const r=deviceReturnSections(clean(),{state:'none'},browser);
    expect(r.ready).toBe(false);
    const keys=r.sections.find(s=>s.id==='credentials')!;
    expect(keys.ok).toBe(false);
    expect(keys.lines).toContain('agentstoz-api 항목: 용도 확인 필요 — 아래 확인을 체크하기 전에는 반납 준비 완료로 보지 않음 (값은 옮기지 않음)');
  });

  test('S4: an acknowledgement counts only for the sentence shown now; undo, an unreadable record and an older sidecar all ask again',()=>{
    const api=DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='agentstoz-api')!;
    const text=deviceDecideAckText(api);
    // The sentence names the row and says what happens to it; nothing is moved by ticking it.
    expect(text).toContain('agentstoz-api');expect(text).toContain('옮기지 않습니다');
    expect(api.move).toBe('decide');
    const at='2026-12-12T05:07:00.000Z';
    const acked=deviceReturnSections({...clean(),acknowledgements:[{rowId:'agentstoz-api',text,at}]},{state:'none'},browser);
    const keys=acked.sections.find(s=>s.id==='credentials')!;
    expect(keys).toMatchObject({ok:true,summary:'인증키 백업 파일에 지금 있는 키가 모두 들어 있음'});
    expect(keys.lines).toEqual([`agentstoz-api 항목: ${deviceReturnAckTime(at)}에 확인함 — 값은 옮기지 않음`]);
    expect(deviceReturnDecisions([{rowId:'agentstoz-api',text,at}])).toEqual([{id:'agentstoz-api',label:api.label,purpose:api.purpose!,ackText:text,acknowledgedAt:at}]);
    // Undo = the record no longer holds it.
    expect(deviceReturnSections({...clean(),acknowledgements:[]},{state:'none'},browser).ready).toBe(false);
    // A tick on an older wording (the row's meaning changed, e.g. after the owner's D-3 answer) is not an answer to this one.
    expect(deviceReturnSections({...clean(),acknowledgements:[{rowId:'agentstoz-api',text:'확인했습니다 — 옛 문장',at}]},{state:'none'},browser).ready).toBe(false);
    // A tick for some other row id never stands in.
    expect(deviceReturnSections({...clean(),acknowledgements:[{rowId:'local-data-keys',text,at}]},{state:'none'},browser).ready).toBe(false);
    // Unreadable record: not ready, and the line says to tick again.
    const unread=deviceReturnSections({...clean(),acknowledgements:null},{state:'none'},browser);
    expect(unread.ready).toBe(false);
    expect(unread.sections.find(s=>s.id==='credentials')!.lines).toContain('확인 기록을 읽지 못했습니다 — 아래 확인을 다시 체크하세요');
    // The readiness rule: every movable key handled AND every decide row acknowledged — an acknowledgement never covers a key file.
    const needsFile={...clean(),acknowledgements:[{rowId:'agentstoz-api',text,at}]};
    needsFile.credentials={...needsFile.credentials!,needsFile:true,lastExport:null};
    expect(deviceReturnSections(needsFile,{state:'none'},browser).ready).toBe(false);
    // Nor any other section.
    expect(deviceReturnSections({...clean(),acknowledgements:[{rowId:'agentstoz-api',text,at}]},{state:'outside'},browser).ready).toBe(false);
    expect(deviceReturnSections({...clean(),acknowledgements:[{rowId:'agentstoz-api',text,at}]},{state:'outside'},browser,{seatOutsideConfirmed:true}).ready).toBe(true);
  });

  test('C-3 regression: with the REAL catalog and everything else ✅, acknowledging each 「decide」 row reaches 「반납 준비 완료」',()=>{
    // Before S4 (2026-12-12) a `decide` row kept 인증키 ⚠️ forever: no input could make this device ready.
    const decide=DEVICE_CREDENTIAL_ROWS.filter(r=>r.move==='decide');
    expect(decide.length).toBeGreaterThan(0);
    const data={...clean(),acknowledgements:decide.map(r=>({rowId:r.id,text:deviceDecideAckText(r),at:'2026-12-12T01:00:00.000Z'}))};
    const r=deviceReturnSections(data,{state:'none'},browser);
    expect(r.sections.find(s=>s.id==='credentials')!.ok).toBe(true);
    expect(r.ready).toBe(true);
  });

  test('S4 store: one small private file; unreadable reads as null and the next tick replaces it; only decide rows are written',()=>{
    const dir=mkdtempSync(join(tmpdir(),'atz-return-ack-'));
    try{
      const decide={id:'x-decide',label:'시험 항목',move:'decide' as const,note:'옮기지 않음'};
      const store=new DeviceReturnAckStore(dir,[...DECIDED,decide],()=>new Date('2026-12-12T03:00:00.000Z'));
      expect(store.read()).toEqual([]);
      const text=deviceDecideAckText(decide);
      expect(text).toBe('확인했습니다 — 시험 항목은(는) 옮기지 않습니다.');
      expect(store.set({rowId:'x-decide',text,acknowledged:true})).toEqual([{rowId:'x-decide',text,at:'2026-12-12T03:00:00.000Z'}]);
      const file=join(dir,'device-backup','return-check.json');
      if(process.platform!=='win32')expect(statSync(file).mode&0o077).toBe(0);
      expect(()=>store.set({rowId:'ext-ai.tavily',text,acknowledged:true})).toThrow(DeviceReturnAckError);
      writeFileSync(file,'{not json');
      expect(store.read()).toBeNull();
      expect(store.set({rowId:'x-decide',text,acknowledged:true})).toHaveLength(1);
      // After the owner's D-3 answer the row is no longer `decide`: the screen shows no tick for it, and none can be written for it.
      const later=new DeviceReturnAckStore(dir,DECIDED);
      expect(later.read()).toHaveLength(1);
      expect(()=>later.set({rowId:'x-decide',text,acknowledged:false})).toThrow(DeviceReturnAckError);
    }finally{rmSync(dir,{recursive:true,force:true});}
  });

  test('B-7: the local data key row lists every local data key the code makes — read from the source, grouped, none moved',()=>{
    const services=new Set<string>();
    const files=[...new Bun.Glob('src/**/*.{ts,tsx}').scanSync({cwd:join(import.meta.dir,'..')}),'api-server.ts'].filter(f=>!f.endsWith('deviceKeyBackupCatalog.ts'));
    for(const file of files){
      const text=readFileSync(join(import.meta.dir,'..',file),'utf8');
      for(const m of text.matchAll(/['"](com\.portmanager\.portmanager\.[a-z0-9-]+\.v\d+)['"]/g))services.add(m[1]!);
      for(const m of text.matchAll(/keychainService\s*:\s*['"]([^'"]+)['"]/g))services.add(m[1]!);
    }
    const listed=LOCAL_DATA_KEY_GROUPS.flatMap(g=>g.keys.map(k=>k.service));
    // Not local data keys: the community master key (the 기기 신원 row) and the external AI keys (moved in the key file).
    const elsewhere=['com.portmanager.portmanager.agent-dialogue.v1','com.agentstoz.ext-ai.tavily.v1','com.agentstoz.ext-ai.jev.v1'];
    expect([...services].filter(s=>!listed.includes(s)&&!elsewhere.includes(s)).sort()).toEqual([]);
    expect(listed.filter(s=>!services.has(s))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
    expect(LOCAL_DATA_KEY_COUNT).toBe(listed.length);expect(listed.length).toBeGreaterThanOrEqual(16);
    for(const g of LOCAL_DATA_KEY_GROUPS)for(const k of g.keys)expect(k.protects.length).toBeGreaterThan(0);
    const row=DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='local-data-keys')!;
    expect(row).toMatchObject({move:'excluded'});expect(row.label).toContain(`${listed.length}개`);
    expect(row.note).toContain('이 기기에만');expect(LOCAL_DATA_KEYS_NOT_MOVED_TEXT).toContain('옮기지 않습니다');
  });

  test('M: a failed request leaves ⚠️ 「확인하지 못함」, not 「확인하는 중」, once busy ends',()=>{
    const failed=deviceReturnSections(null,{state:'none'},browser,{failed:true});
    expect(failed.sections[0]).toMatchObject({id:'work',ok:false});
    expect(failed.sections[0]!.summary).toContain('확인하지 못함');
    expect(failed.sections.some(s=>s.summary==='확인하는 중')).toBe(false);
    expect(failed.ready).toBe(false);
  });

  test('unbacked work: uncommitted changes, unpushed commits, branches with no remote, unreadable status',()=>{
    const data=clean();
    data.work.projects=[
      summarizeReturnWork({...READ,name:'dirty',state:'ok',branches:[branch('main','origin/main',0)],worktrees:[worktree(true,true),worktree(false,true)]}),
      summarizeReturnWork({...READ,name:'ahead',state:'ok',branches:[branch('main','origin/main',2),branch('gone','origin/gone',null)],worktrees:[worktree(true,false)]}),
      summarizeReturnWork({...READ,name:'local',state:'ok',branches:[branch('idea',null,null)],worktrees:[worktree(true,null)]}),
      summarizeReturnWork({name:'moved',state:'missing',branches:[],worktrees:[]}),
    ];
    const work=deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='work')!;
    expect(work.ok).toBe(false);
    // Changed 2026-12-12 (finding B): a missing folder is its own ⚠️ row — it was checked by nothing, so it is not 「모두 원격에 있음」.
    expect(work.lines).toEqual([
      'dirty: 커밋하지 않은 변경 (워크트리 2곳)',
      'ahead: 원격에 안 올린 커밋이 있는 브랜치 2개',
      'local: 원격에 없는 브랜치 1개 · 상태를 읽지 못함',
      'moved: 프로젝트 폴더가 없음 — 이 기기에서 확인하지 못함 (옮겼거나 지웠다면 등록을 정리하세요)',
    ]);
    // The summary carries counts only — no path, branch name or SHA.
    expect(JSON.stringify(data.work)).not.toContain('/never/shown');
    expect(JSON.stringify(data.work)).not.toContain('idea');
  });

  test('B: ignored secret files (names only), partial scans, detached-HEAD commits, stashes and nested folders',()=>{
    const ok={state:'ok' as const,branches:[branch('main','origin/main',0)],worktrees:[worktree(true,false)]};
    const projects=summarizeReturnWorkItems([
      {...ok,name:'secrets',ignoredSecretNames:['.env','config/.env.local','a.pem','b.key','c.p12','d.pfx'],ignoredSecretCount:7,ignoredScanComplete:true,detachedUnpushed:0,stashCount:0},
      {...ok,name:'many',branchesTruncated:true,worktreesTruncated:false,ignoredScanComplete:true,detachedUnpushed:0,stashCount:0},
      {...ok,name:'detached',ignoredScanComplete:true,detachedUnpushed:2,stashCount:3},
      {...ok,name:'unsure',ignoredScanComplete:false,detachedUnpushed:null,stashCount:null},
      {...ok,name:'outer',repoRoot:'/r/outer',ignoredScanComplete:true,detachedUnpushed:0,stashCount:0},
      {name:'inside-registered',state:'nested',branches:[],worktrees:[],repoRoot:'/r/outer'},
      {name:'inside-unregistered',state:'nested',branches:[],worktrees:[],repoRoot:'/r/elsewhere'},
    ]);
    const data=clean();data.work.projects=projects;
    const work=deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='work')!;
    expect(work.ok).toBe(false);
    expect(work.lines).toEqual([
      'secrets: 원격에 올라가지 않는 비밀 파일 7개 (.env, config/.env.local, a.pem, b.key, c.p12 외 2개) — 직접 옮기세요',
      'many: 브랜치·워크트리가 많아 일부만 확인함',
      'detached: 분리된 HEAD에 원격에 없는 커밋 (워크트리 2곳) · stash 3개 (원격에 올라가지 않음)',
      'unsure: 분리된 HEAD의 커밋을 확인하지 못함 · stash를 확인하지 못함 · 무시된 비밀 파일 목록을 읽지 못함',
      'inside-unregistered: 상위 Git 저장소가 등록되지 않아 확인하지 못함 — 상위 폴더를 직접 확인하세요',
    ]);
    expect(projects.find(p=>p.name==='inside-registered')!.outerRegistered).toBe(true);
    // Paths never leave: the outer repository's path is used for the match only.
    expect(JSON.stringify(projects)).not.toContain('/r/outer');
    // A nested folder inside a registered linked worktree counts as covered too.
    const viaWorktree=summarizeReturnWorkItems([{...ok,name:'main',repoRoot:'/r/main',worktrees:[worktree(true,false),{...worktree(false,false),path:'/r/linked'}]},
      {name:'deep',state:'nested',branches:[],worktrees:[],repoRoot:'/r/linked'}]);
    expect(viaWorktree[1]!.outerRegistered).toBe(true);
  });

  test('long-term memories need the last content in the cloud and a GitHub address; unreadable state is not ✅',()=>{
    const data=clean();
    data.memories={items:[{name:'A',cloudBacked:false,hasGithub:true},{name:'B',cloudBacked:true,hasGithub:false},{name:'C',cloudBacked:true,hasGithub:true},{name:'D',cloudBacked:true,hasGithub:null}],unreadable:1,truncated:true};
    const memories=deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='memories')!;
    expect(memories.ok).toBe(false);
    expect(memories.lines).toEqual(['A: 클라우드에 마지막 내용이 백업되지 않음 — 장기기억 패널에서 Push','B: 클라우드 기록에 GitHub 주소가 없어 새 기기에서 가져올 수 없음',
      'D: 클라우드 기록을 읽지 못해 GitHub 주소를 확인 못 함','장기기억 1개는 상태를 읽지 못함','등록 프로젝트가 너무 많아 장기기억은 일부만 확인함']);
    data.memories=null;
    expect(deviceReturnSections(data,{state:'none'},browser).ready).toBe(false);
  });

  test('credentials: the handoff table by name and present/absent only; ✅ only when the last key file holds every key',()=>{
    const table=deviceCredentialTable(clean().credentials);
    expect(table.map(r=>r.id)).toEqual(DEVICE_CREDENTIAL_ROWS.map(r=>r.id));
    expect(table.find(r=>r.id==='voice.openai')).toMatchObject({present:true,move:'file'});
    expect(table.find(r=>r.id==='cli-login')).toMatchObject({present:null,move:'relogin'});
    expect(table.find(r=>r.id==='device-identity')).toMatchObject({move:'never'});
    // 2026-12-12: plus `missing` (the keychain value is gone) — still no value, length or hash.
    // 2026-12-12 (verifier): plus `state`, the 「이 기기」 words (partly missing lists say how many) — still no value.
    expect(Object.keys(table[0]!).sort()).toEqual(['id','label','missing','move','note','present','state']);
    const data=clean();
    data.credentials={...data.credentials!,lastExport:null,needsFile:true};
    expect(deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')).toMatchObject({ok:false,summary:'인증키 백업 파일을 아직 만들지 않음(또는 저장하지 않음) — 「인증키 파일」에서 만드세요'});
    data.credentials={...data.credentials,rows:data.credentials.rows.map(r=>r.id==='call.kat'?{...r,present:null}:r),needsFile:false};
    expect(deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).ready).toBe(false);
    // Nothing to move: ✅ without a file.
    data.credentials={rows:data.credentials.rows.map(r=>({...r,present:false})),lastExport:null,needsFile:false};
    expect(deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')).toMatchObject({ok:true,summary:'옮길 인증키 없음'});
  });

  test('A2/E: a changed or unverifiable key keeps ⚠️; a key whose keychain value is gone is shown but does not block',()=>{
    const data=clean();
    data.credentials={...data.credentials!,needsFile:true,changed:1,lastExport:{createdAt:'2026-12-12T00:00:00.000Z',coversAll:false}};
    expect(deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')!.summary).toBe('마지막 인증키 백업 파일 뒤에 키가 바뀜 — 「인증키 파일」에서 다시 만드세요');
    data.credentials={...data.credentials,changed:0,unverifiable:2};
    const unsure=deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')!;
    expect(unsure.ok).toBe(false);expect(unsure.lines).toContain('값이 바뀌었는지 확인할 수 없는 키 2개 — 「인증키 파일」에서 파일을 다시 만드세요');
    data.credentials={...data.credentials,unverifiable:0,needsFile:false,lastExport:{createdAt:'2026-12-12T00:00:00.000Z',coversAll:true},
      rows:data.credentials.rows.map(r=>r.id==='ext-ai.tavily'?{...r,missing:1}:r)};
    const gone=deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')!;
    expect(gone.ok).toBe(true);
    expect(gone.lines).toEqual(['외부 AI · Tavily 키: 키체인에 값이 없음 · 이 항목은 옮길 수 없음']);
    expect(deviceCredentialTable(data.credentials).find(r=>r.id==='ext-ai.tavily')!.missing).toBe(true);
  });

  test('L: on Windows the key row says the file cannot be made there yet — no dead 「인증키 파일 만들기」 button',()=>{
    const data=clean();
    data.credentials={...data.credentials!,lastExport:null,needsFile:true,ownerConfirm:'mac-only'};
    const keys=deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='credentials')!;
    expect(keys.ok).toBe(false);
    expect(keys.lines.some(l=>l.startsWith('Windows에서는 아직 인증키 파일을 만들 수 없습니다'))).toBe(true);
    expect(deviceReturnKeysAction(data,keys)).toBe('windows');
    data.credentials={...data.credentials,ownerConfirm:'available'};
    expect(deviceReturnKeysAction(data,deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='credentials'))).toBe('open-keys');
  });

  test('verifier: no file and nothing to move never says 「옮길 키는 파일에 있음」 while a decide row waits',()=>{
    const data=clean();
    data.credentials={...data.credentials!,lastExport:null,needsFile:false};
    const keys=deviceReturnSections(data,{state:'none'},browser).sections.find(s=>s.id==='credentials')!;
    expect(keys.ok).toBe(false);
    expect(keys.summary).toBe('옮길 인증키 없음 · 용도 확인이 필요한 항목이 남음');
    expect(deviceReturnSections(clean(),{state:'none'},browser).sections.find(s=>s.id==='credentials')!.summary).toBe('옮길 키는 파일에 있음 · 용도 확인이 필요한 항목이 남음');
  });

  test('verifier: one missing key of a list says how many — the others still move; all missing is the whole-row sentence',()=>{
    expect(deviceCredentialState({id:'ext-ai.tavily',present:true,count:2,missing:1})).toBe(`있음 (2개) · 1개는 ${KEYCHAIN_VALUE_MISSING_TEXT}`);
    expect(deviceCredentialState({id:'ext-ai.tavily',present:true,count:0,missing:2})).toBe(KEYCHAIN_VALUE_MISSING_TEXT);
    // An older sidecar without `count`: the whole-row sentence, as before.
    expect(deviceCredentialState({id:'ext-ai.tavily',present:true,missing:1})).toBe(KEYCHAIN_VALUE_MISSING_TEXT);
    expect(deviceCredentialState({id:'ext-ai.tavily',present:true,count:3})).toBe('있음 (3개)');
    expect(deviceCredentialState({id:'ext-ai.tavily',present:true,count:1})).toBe('있음');
    expect(deviceCredentialState({id:'ext-ai.tavily',present:false,count:0})).toBe('없음');
    expect(deviceCredentialState(undefined)).toBe('확인 안 함');
    const data=clean();
    data.credentials={...data.credentials!,rows:data.credentials!.rows.map(r=>r.id==='ext-ai.tavily'?{...r,count:2,missing:1}:r)};
    const row=deviceCredentialTable(data.credentials).find(r=>r.id==='ext-ai.tavily')!;
    expect(row).toMatchObject({missing:true,state:`있음 (2개) · 1개는 ${KEYCHAIN_VALUE_MISSING_TEXT}`});
    const keys=deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED}).sections.find(s=>s.id==='credentials')!;
    expect(keys.lines.some(l=>l.includes('있음 (2개) · 1개는'))).toBe(true);
  });

  test('F: the Gemini voice key is a file row; 「다른 CLI 계정」 names the providers it actually counts',()=>{
    expect(DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='voice.gemini')).toMatchObject({move:'file'});
    expect(DEVICE_KEY_BACKUP_SOURCE_LABELS['voice.gemini']).toBe('음성 · Gemini 키');
    const counted=PLATFORM_CLI_PROVIDERS.filter(p=>p!=='github').map(p=>PLATFORM_CLI_LABELS[p]);
    expect(DEVICE_OTHER_CLI_PROVIDER_LABELS).toEqual(counted);
    const label=DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='platform-cli.other')!.label;
    for(const provider of counted)expect(label).toContain(provider);
    // K: only managed GitHub tokens move; gh's own login and the 「이 Mac 로그인」 default re-login.
    expect(DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='platform-cli.github')!.note).toContain('gh CLI 자체 로그인과 「이 Mac 로그인」 기본 계정은 옮기지 않음');
    expect(DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='gh-login')).toMatchObject({move:'relogin'});
  });

  test('C: memories — the GitHub address comes from the latest pushed cloud revision; ports sharing one memoryId all count',async()=>{
    const folders:Record<string,{memoryId:string|null;pushed:boolean}>={'/p/a':{memoryId:'m1',pushed:true},'/p/a-wt':{memoryId:'m1',pushed:false},
      '/p/b':{memoryId:'m2',pushed:true},'/p/c':{memoryId:'m3',pushed:true},'/p/d':{memoryId:null,pushed:false}};
    const ports=[{id:'1',name:'A',folderPath:'/p/a',githubUrl:'https://github.com/o/a'},{id:'2',name:'A 작업',folderPath:'/p/a-wt'},
      {id:'3',name:'B',folderPath:'/p/b',githubUrl:'https://github.com/o/b'},{id:'4',name:'C',folderPath:'/p/c'},{id:'5',name:'D',folderPath:'/p/d'}];
    const cloud:Record<string,string|null|Error>={m1:'https://github.com/o/a',m2:null,m3:new Error('offline')};
    const asked:string[]=[];
    const r=await collectDeviceReturnMemories({ports,exists:()=>true,isAbsolute:p=>p.startsWith('/'),
      detect:folder=>{const f=folders[folder]!;return {exists:true,projectRoot:folder,contentHash:'h',config:{memoryId:f.memoryId,lastSyncedHash:f.pushed?'h':'old'}};},
      cloudGithub:async id=>{asked.push(id);const v=cloud[id];if(v instanceof Error)throw v;return v??null;}});
    // 2026-12-18: rows may also name their projects (`portIds`, for 반납 점검's app-file rule) — the backup facts are compared here.
    expect(r.items.map(({portIds:_ids,...item})=>item)).toEqual([
      // Two ports, one memory: not backed up because the second folder's content is not pushed.
      {name:'A 외 1개',cloudBacked:false,hasGithub:true},
      // ports.json has a GitHub address, but the cloud revision the new device reads has none.
      {name:'B',cloudBacked:true,hasGithub:false},
      // The cloud read failed: 「확인 못 함」, not ✅.
      {name:'C',cloudBacked:true,hasGithub:null},
      {name:'D',cloudBacked:false,hasGithub:null},
    ]);
    expect(asked).toEqual(['m1','m2','m3']);
    expect(r.truncated).toBe(false);
    // M: more registered ports than are read is reported, never ✅.
    const many=await collectDeviceReturnMemories({ports:Array.from({length:3},(_,i)=>({id:String(i),folderPath:'/p/b'})),exists:()=>true,isAbsolute:()=>true,
      detect:()=>({exists:true,projectRoot:'/p/b',contentHash:'h',config:{memoryId:'m2',lastSyncedHash:'h'}}),cloudGithub:async()=>'x',max:2});
    expect(many.truncated).toBe(true);
  });

  test('seat: a seated device must 「비우기」 first; the seat comes from the community reply, never a guess',()=>{
    const reply={deviceId:'me',seats:[{seatId:'s3',number:3,alias:null,deviceId:'me'},{seatId:'s1',number:1,alias:'회사',deviceId:'other'}],senior:{candidates:['s3','s1']}};
    const seat=deviceReturnSeat({seats:reply,freshRead:'read'});
    expect(seat).toEqual({state:'seated',seatLabel:'3호',seat:'3호',candidate:true});
    const sections=deviceReturnSections(clean(),seat,browser,{catalog:DECIDED});
    expect(sections.ready).toBe(false);
    expect(sections.sections.find(s=>s.id==='seat')!.lines[0]).toContain('「비우기」');
    expect(deviceReturnSeat({seats:{...reply,seats:reply.seats.filter(s=>s.deviceId!=='me')},freshRead:'read'})).toEqual({state:'none'});
    expect(deviceReturnSections(clean(),{state:'unknown',error:'자리를 읽지 못했습니다.'},browser,{catalog:DECIDED}).ready).toBe(false);
  });

  test('D: not in the community is ⚠️ until the person confirms (leaving does not remove a seat); a stale or unparsed answer is ⚠️ 확인 못 함',async()=>{
    // Changed 2026-12-12: `null` used to read as 「outside」 ✅; now only the sidecar's 「outside」 answer does.
    expect(deviceReturnSeat({seats:null,freshRead:'outside'})).toEqual({state:'outside'});
    // Changed again 2026-12-12 (verifier finding): 「outside」 was ✅ 「커뮤니티에 없음 · 반납할 자리 없음」, but the seat row is keyed
    // by room and device and only 「비우기」 deletes it — a device that left the community can still hold one. Now ⚠️ until ticked.
    const outsideRead=deviceReturnSeat({seats:null,freshRead:'outside'});
    const outside=deviceReturnSections(clean(),outsideRead,browser,{catalog:DECIDED});
    expect(outside.ready).toBe(false);
    const seatRow=outside.sections.find(s=>s.id==='seat')!;
    expect(seatRow).toMatchObject({ok:false,summary:'커뮤니티에 연결돼 있지 않아 자리를 확인할 수 없음'});
    expect(seatRow.lines[0]).toContain('커뮤니티를 나가도 자리는 지워지지 않습니다');
    expect(seatRow.lines[1]).toContain(SEAT_OUTSIDE_CONFIRM_TEXT);
    const confirmed=deviceReturnSections(clean(),outsideRead,browser,{catalog:DECIDED,seatOutsideConfirmed:true});
    expect(confirmed.ready).toBe(true);
    expect(confirmed.sections.find(s=>s.id==='seat')).toMatchObject({ok:true,summary:'커뮤니티 밖 · 자리 없음을 확인함(직접 확인)'});
    // The tick answers 「outside」 only: it never turns a seated or unconfirmed read ✅.
    expect(deviceReturnSections(clean(),{state:'seated',seatLabel:'3호',seat:'3호',candidate:false},browser,{catalog:DECIDED,seatOutsideConfirmed:true}).ready).toBe(false);
    expect(deviceReturnSections(clean(),{state:'unknown',error:'x'},browser,{catalog:DECIDED,seatOutsideConfirmed:true}).ready).toBe(false);
    for(const read of [null,{seats:null},{seats:null,freshRead:'read'},{seats:null,freshRead:'malformed'},
      // An unparsed fresh answer with the last (stale) snapshot still in the reply: not trusted either.
      {seats:{deviceId:'me',seats:[],senior:{candidates:[]}},freshRead:'malformed'},{seats:{deviceId:'me',seats:[],senior:{candidates:[]}}}]){
      const seat=deviceReturnSeat(read as never);
      expect(seat.state).toBe('unknown');
      expect(deviceReturnSections(clean(),seat,browser,{catalog:DECIDED}).sections.find(s=>s.id==='seat')!.ok).toBe(false);
    }
    // The sidecar's side: COMMUNITY_SEAT_COMMUNITY_REQUIRED is 「outside」, a reply that does not parse is 「malformed」.
    const required=Object.assign(new Error('아젠투지 대화의 커뮤니티에 먼저 입장하세요.'),{code:'COMMUNITY_SEAT_COMMUNITY_REQUIRED'});
    expect(await freshCommunitySeatRead(async()=>{throw required;},normalizeCommunitySeatReply)).toBe('outside');
    expect(await freshCommunitySeatRead(async()=>({roomId:'nope'}),normalizeCommunitySeatReply)).toBe('malformed');
    const good={roomId:'11111111-1111-4111-8111-111111111111',deviceId:'me',seats:[],retired:[],senior:{candidates:[],revision:'22222222-2222-4222-8222-222222222222',holderDeviceId:null,epoch:0,expiresAt:null}};
    expect(await freshCommunitySeatRead(async()=>good,normalizeCommunitySeatReply)).toBe('read');
    // Any other failure still fails the read (the screen shows ⚠️ with its words).
    await expect(freshCommunitySeatRead(async()=>{throw Object.assign(new Error('x'),{code:'COMMUNITY_SEAT_DENIED'});},normalizeCommunitySeatReply)).rejects.toThrow();
  });

  test('browser profile logins: their own row, a count of sites (addresses) per profile only, never moved by this file',()=>{
    // Changed 2026-12-12 (finding M): the number is of sites with a saved login, so the words say so.
    expect(browserLoginsLine(browser)).toBe('브라우저 프로필 로그인: 이 기기에만 있음 — 이 파일로 옮기지 않음 · 기본 프로필 로그인 저장한 사이트(주소) 7개');
    expect(browserLoginsLine({state:'unsupported'})).toContain('이 기기에서는 개수를 셀 수 없음');
    expect(browserLoginsLine({state:'ok',profiles:[]})).toContain('로그인을 저장한 사이트 없음');
    // 2026-12-12: per-profile counts beside the total (each profile has its keychain).
    const split=browserProfileLoginSplit({profiles:[{key:'default',count:9}],byProfile:[{key:'*',kind:'shared',count:2},{key:'agentstoz-browser-hub',kind:'default',count:4},{key:'hub-profile-a',kind:'added',count:3},{key:'hub-profile-b',kind:'added',count:1},{key:'chrome-linked-1',kind:'chrome-linked',count:1},{key:'x',kind:'bogus',count:5}],unassigned:1,unrecorded:2,otherKeys:0});
    expect(split).toEqual({shared:2,defaultProfile:4,added:{profiles:2,count:4},chromeLinked:{profiles:1,count:1},unassigned:1,unrecorded:2});
    expect(browserLoginsLine({state:'ok',profiles:[{label:'기본 프로필',count:9}],split:split!})).toBe('브라우저 프로필 로그인: 이 기기에만 있음 — 이 파일로 옮기지 않음 · 로그인 저장한 사이트(주소) 모두 9개 (프로필별: 모든 프로필 공용 2 · 기본 프로필 4 · 추가 프로필 2개에 4 · Chrome 연결 프로필 1개에 1 · 연결된 프로필 없음 1 · 프로필 기록 전에 저장됨 2 — 여러 프로필에 쓰는 로그인은 각각 셈)');
    expect(browserProfileLoginSplit({profiles:[{key:'default',count:9}]})).toBeNull();
    expect(browserProfileLoginSplit({byProfile:'x',unassigned:0,unrecorded:0})).toBeNull();
  });
});

/*
 * P1-7 (2026-12-18): on the owner's Mac all 76 git projects showed 「커밋하지 않은 변경」, most of it files AgentsToZ writes. The
 * fixtures below are shaped like that real data (the E15 sample: .agent-memory, .agents, .claude, .codex, AGENTS.md, CLAUDE.md,
 * GEMINI.md, .agentstoz, scripts) — untracked files one by one, as `git status --untracked-files=all` lists them.
 */
const root=(file:string)=>readFileSync(join(import.meta.dir,'..',file),'utf8');
type Change=[path:string,xy:string,appWritten?:boolean];
const changed=(main:boolean,paths:Change[],o:{truncated?:boolean;key?:string}={})=>({...worktree(main,true),key:o.key??(main?'main':'wt-1'),
  changedPaths:paths.map(([path,xy,appWritten])=>({path,xy,...(appWritten===undefined?{}:{appWritten})})),...(o.truncated?{changedPathsTruncated:true}:{})});
const project=(name:string,worktrees:(ReturnType<typeof changed>|ReturnType<typeof worktree>)[],extra:Record<string,unknown>={})=>
  summarizeReturnWork({...READ,name,state:'ok',portId:`port-${name}`,branches:[branch('main','origin/main',0)],worktrees,...extra});
/** Only what AgentsToZ wrote: regenerated whole files, proven marker/hook/tester files and long-term memory files. */
const APP_ONLY:Change[]=[
  ['.claude/skills/project-memory/SKILL.md',' M'],['.agents/skills/remember-session/SKILL.md','??'],['.agent-memory/recovery-hook.py','??'],
  ['.agent-memory/activity-count',' D'],['CLAUDE.md',' M',true],['AGENTS.md','??',true],['GEMINI.md','??',true],['.codex/hooks.json','??',true],
  ['scripts/agentstoz-maintainer.py','??',true],['.agentstoz/tester-agent.json',' M',true],['.agentstoz/scenarios/common/json-valid.json','??',true],
  ['.agent-memory/CORE.md',' M'],['.agent-memory/journal/2026-12.jsonl','??'],
];
const memoriesFor=(cloudBacked:boolean,...names:string[])=>({items:names.map(name=>({name,cloudBacked,hasGithub:true,portIds:[`port-${name}`]})),unreadable:0});
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const read=(o:Partial<ReturnAppFileRead>):ReturnAppFileRead=>({working:null,workingSha256:null,head:null,testerMeta:null,...o});

describe('반납 점검 — 앱이 만든 파일 (P1-7)',()=>{
  test('the exact paths come from their generators, not a guess',()=>{
    // Project memory's whole files and marker/hook files: the same lists 팀 작전 keeps in step with project-memory-server.ts.
    expect([...RETURN_REGENERATED_FILES]).toEqual([...FULL_FILE_PATHS]);
    expect([...RETURN_MARKER_FILES]).toEqual([...MARKER_FILES]);
    expect(([...RETURN_HOOK_FILES] as string[]).sort()).toEqual(Object.keys(HOOK_JSON_FILES).sort());
    expect(RETURN_TESTER_FILES).toContain(APP_RUNNER_PATH);expect(RETURN_TESTER_FILES).toContain(TESTER_METADATA_PATH);
    // Every project path project-memory-server.ts names is sorted by one of the lists (a new generated file must be added here).
    const memoryServer=root('project-memory-server.ts');
    const named=[...memoryServer.matchAll(/^const [A-Z_]+_REL = "([^"]+)";/gm)].map(m=>m[1]!);
    expect(named.length).toBeGreaterThan(10);
    const listedAnywhere=(path:string)=>[RETURN_REGENERATED_FILES,RETURN_REMOVED_LEGACY_FILES,RETURN_MARKER_FILES,RETURN_HOOK_FILES,RETURN_TESTER_FILES]
      .some(list=>(list as readonly string[]).includes(path))||path.startsWith(RETURN_MEMORY_FOLDER);
    expect(named.filter(path=>!listedAnywhere(path))).toEqual([]);
    expect(memoryServer).toContain('unlinkSync(safeProjectPath(root, ".agent-memory/activity-count"))');
    // Common memory writes into the memory folder and the marker files only.
    const common=root('common-memory-server.ts');
    const allowed=JSON.parse(/const allowed=(\[[^\]]+\]);/.exec(common)![1]!.replace(/'/g,'"')) as string[];
    expect(allowed.filter(path=>!listedAnywhere(path))).toEqual([]);
    expect(common).toContain("'\\nproject-intent.json\\n'");
    // The tester ensure (scripts/agentstoz-maintainer.py setup_plan): runner, metadata, its .gitignore line, the shared packs.
    const runner=root('scripts/agentstoz-maintainer.py');
    expect(runner).toContain(`RUNNER = "${APP_RUNNER_PATH}"`);expect(runner).toContain(`TESTER_META = "${TESTER_METADATA_PATH}"`);
    expect(runner).toContain('+ "/maintainer/\\n"');
    const scenarios=[...runner.matchAll(/"id": "common\.([a-z0-9-]+)"/g)].map(m=>`.agentstoz/scenarios/common/${m[1]}.json`);
    const personasBlock=runner.slice(runner.indexOf('COMMON_PERSONAS = ['),runner.indexOf('\n]\n',runner.indexOf('COMMON_PERSONAS = [')));
    const personas=[...personasBlock.matchAll(/"id": "([a-z0-9-]+)"/g)].map(m=>`.agentstoz/personas/common/${m[1]}.json`);
    expect(scenarios.length).toBe(3);expect(personas.length).toBe(3);
    expect((RETURN_TESTER_FILES as readonly string[]).filter(path=>path.includes('/common/'))).toEqual([...scenarios,...personas]);
    // The front matter it writes before the tester block of a new agentstoz-test skill is what the untracked check accepts.
    const prefix=JSON.parse(/prefix = original or (".*?\\n\\n")\n/.exec(runner)![1]!) as string;
    const skill=`${prefix}<!-- AgentsToZ tester:start -->\n# AgentsToZ project tester\n<!-- AgentsToZ tester:end -->\n`;
    expect(returnUntrackedMarkerFileIsApp('.claude/skills/agentstoz-test/SKILL.md',skill)).toBe(true);
    expect(returnUntrackedMarkerFileIsApp('CLAUDE.md',skill)).toBe(false);
  });

  test('who wrote a path: regenerated, memory, needs proof, or the person — a conflict is always the person\'s',()=>{
    expect(returnPathOrigin('.claude/skills/project-memory/SKILL.md',' M')).toBe('generated');
    expect(returnPathOrigin('.agent-memory/recovery-hook.py','??')).toBe('generated');
    expect(returnPathOrigin('.agent-memory/activity-count',' D')).toBe('generated');
    expect(returnPathOrigin('.claude/skills/project-session-end/SKILL.md',' M')).toBe('person');// only its deletion is the app's
    expect(returnPathOrigin('.agent-memory/CORE.md',' M')).toBe('memory');
    expect(returnPathOrigin('CLAUDE.md',' M')).toBe('needs-proof');
    expect(returnPathOrigin('.codex/hooks.json','??')).toBe('needs-proof');
    expect(returnPathOrigin('.agentstoz/scenarios/common/json-valid.json','??')).toBe('needs-proof');
    expect(returnPathOrigin('.agentstoz/maintainer.json','??')).toBe('person');// the project's own checks
    expect(returnPathOrigin('src/index.ts',' M')).toBe('person');
    expect(returnPathOrigin('sub/CLAUDE.md',' M')).toBe('person');// exact paths, no globs
    for(const xy of ['UU','AA','DD','AU','UD'])expect(returnPathOrigin('.claude/skills/project-memory/SKILL.md',xy)).toBe('person');
  });

  test('only the app\'s changes, with the memory in the cloud: not a ⚠️ line but a quiet group that says why',()=>{
    const quiet=project('quiet',[changed(true,APP_ONLY)]);
    expect(quiet.changes).toEqual({user:[],userCount:0,unproven:[],unprovenCount:0,memory:2,generated:11});
    const data={...clean(),work:{projects:[clean().work.projects[0]!,quiet],truncated:false},memories:memoriesFor(true,'quiet')};
    const r=deviceReturnSections(data,{state:'none'},browser,{catalog:DECIDED});
    const work=r.sections.find(s=>s.id==='work')!;
    expect(work.ok).toBe(true);expect(work.lines).toEqual([]);
    expect(work.quiet).toEqual({title:RETURN_QUIET_TITLE,note:RETURN_QUIET_NOTE,names:['quiet']});
    expect(work.summary).toBe(`프로젝트 2개 — 옮길 작업은 모두 원격에 있음 · ${RETURN_QUIET_TITLE} 1개는 할 일 없음`);
    expect(RETURN_QUIET_NOTE).toContain('새 컴퓨터에서 AgentsToZ가 다시 만들');
    expect(r.ready).toBe(true);
    const end=deviceReturnEndState(r,data,browser,{catalog:DECIDED,seat:{state:'none'}});
    expect(end.ready&&end.notMoved).toContain(`${RETURN_QUIET_TITLE} 1개의 바뀐 설정 파일 — 새 컴퓨터에서 AgentsToZ가 다시 만듦`);
    // Only regenerated files and no memory row for it (no long-term memory): still nothing to do.
    const tools=project('tools',[changed(true,[['.agents/skills/agentstoz-mentions/SKILL.md','??'],['.claude/settings.json',' M',true]])]);
    expect(returnWorkQuiet(tools,null)).toBe(true);
  });

  test('the memory backup decides: not current, or not known, keeps the project on the list with what to do',()=>{
    const p=project('p',[changed(true,APP_ONLY)]);
    expect(returnProjectMemoryBacked(p,memoriesFor(false,'p'))).toBe(false);
    expect(returnWorkQuiet(p,false)).toBe(false);
    expect(returnWorkProblem(p,false)).toBe('장기기억 클라우드 백업이 최신이 아님 (바뀐 장기기억 파일 2개) — 장기기억 패널에서 Push');
    expect(returnWorkProblem(p,null)).toBe('장기기억 파일 2개가 바뀌었는데 클라우드 백업을 확인하지 못함 — 장기기억 패널에서 확인하세요');
    // Unknown: the memory half unread, no row for the project, or an older sidecar's rows without port ids.
    expect(returnProjectMemoryBacked(p,null)).toBeNull();
    expect(returnProjectMemoryBacked(p,memoriesFor(true,'other'))).toBeNull();
    expect(returnProjectMemoryBacked(p,{items:[{name:'p',cloudBacked:true,hasGithub:true}],unreadable:0})).toBeNull();
    // Regenerated files alone but a memory not in the cloud: the app's files need nothing, the memory does.
    const generatedOnly=project('g',[changed(true,[['CLAUDE.md',' M',true]])]);
    expect(returnWorkProblem(generatedOnly,false)).toBe('장기기억 클라우드 백업이 최신이 아님 — 장기기억 패널에서 Push');
    const r=deviceReturnSections({...clean(),work:{projects:[p],truncated:false},memories:memoriesFor(false,'p')},{state:'none'},browser,{catalog:DECIDED});
    expect(r.ready).toBe(false);expect(r.sections.find(s=>s.id==='work')!.quiet).toBeUndefined();
  });

  test('a mixed project names the person\'s files only — never the app\'s, never hidden',()=>{
    const mixed=project('mixed',[changed(true,[...APP_ONLY,['src/app.ts',' M'],['docs/plan.md','??']])]);
    expect(returnWorkProblem(mixed,true)).toBe('아직 커밋하지 않은 변경 파일 2개 (src/app.ts, docs/plan.md)');
    const r=deviceReturnSections({...clean(),work:{projects:[mixed],truncated:false},memories:memoriesFor(true,'mixed')},{state:'none'},browser,{catalog:DECIDED});
    const work=r.sections.find(s=>s.id==='work')!;
    expect(work.ok).toBe(false);expect(work.lines).toEqual(['mixed: 아직 커밋하지 않은 변경 파일 2개 (src/app.ts, docs/plan.md)']);
    expect(work.lines.join('')).not.toContain('CLAUDE.md');expect(work.quiet).toBeUndefined();
    // Many files: the first five by name and how many more.
    const many=project('many',[changed(true,['a','b','c','d','e','f','g'].map(n=>[`src/${n}.ts`,' M'] as Change))]);
    expect(returnWorkProblem(many,null)).toBe('아직 커밋하지 않은 변경 파일 7개 (src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts 외 2개)');
  });

  test('never hidden: unproven app files, conflicts, linked-worktree memory, a cut or missing list, other unbacked work',()=>{
    // An app file the scan could not prove (the person's text may be in it) is named, with what to do.
    const unproven=project('u',[changed(true,[['CLAUDE.md',' M',false],['AGENTS.md',' M'],['.claude/skills/project-memory/SKILL.md',' M']])]);
    expect(returnWorkProblem(unproven,true)).toBe('직접 고친 내용이 있을 수 있는 AgentsToZ 설정 파일 2개 (CLAUDE.md, AGENTS.md) — 고쳤다면 커밋하세요');
    // A conflict in a generated file is the person's to settle.
    expect(returnWorkProblem(project('c',[changed(true,[['.claude/skills/project-memory/SKILL.md','UU']])]),true)).toBe('아직 커밋하지 않은 변경 파일 1개 (.claude/skills/project-memory/SKILL.md)');
    // Memory files in a linked worktree are not where the memory lives: not carried by its backup.
    expect(returnWorkProblem(project('l',[changed(false,[['.agent-memory/CORE.md',' M']])]),true)).toContain('AgentsToZ 설정 파일 1개 (.agent-memory/CORE.md)');
    // One path that is the person's in one worktree is never also counted as the app's.
    const both=project('b',[changed(true,[['.agentstoz/tester-agent.json',' M',true]]),changed(false,[['.agentstoz/tester-agent.json',' M',false]])]);
    expect(both.changes).toMatchObject({unprovenCount:1,generated:0});
    // No list, a list cut at its limit, an empty list: the count rule, nothing hidden.
    const countRule='커밋하지 않은 변경 (워크트리 1곳)';
    expect(returnWorkProblem(project('t',[changed(true,APP_ONLY,{truncated:true})]),true)).toBe(countRule);
    expect(returnWorkProblem(project('e',[changed(true,[])]),true)).toBe(countRule);
    expect(returnWorkProblem(summarizeReturnWork({...READ,name:'old',state:'ok',branches:[branch('main','origin/main',0)],worktrees:[worktree(true,true)]}),true)).toBe(countRule);
    // A dirty worktree without a list beside one with a list: the whole project keeps the count rule.
    expect(project('m',[changed(true,APP_ONLY),{...worktree(false,true),key:'wt-2'}]).changes).toBeUndefined();
    // Only app files, but a commit not on the remote: that alone is the line; the project is not quiet.
    const ahead=project('ahead',[changed(true,APP_ONLY)],{branches:[branch('main','origin/main',1)]});
    expect(returnWorkQuiet(ahead,true)).toBe(false);
    expect(returnWorkProblem(ahead,true)).toBe('원격에 안 올린 커밋이 있는 브랜치 1개');
  });

  test('the byte proofs the scan runs for what 팀 작전\'s classifier does not decide',()=>{
    // Runner and shared packs: the sha256 the tester recorded when it wrote them (the shipped text's hash).
    const runnerText='#!/usr/bin/env python3\nVERSION = "1.10.3"\n',pack='{"schemaVersion":1,"id":"common.json-valid"}\n';
    const meta=JSON.stringify({schemaVersion:1,managedRunnerHash:sha(runnerText),scenarioPack:{version:'1.10.3',hashes:{'.agentstoz/scenarios/common/json-valid.json':sha(pack)}},
      personaPack:{version:1,hashes:{'.agentstoz/personas/common/first-time-user.json':sha('persona')}}});
    for(const xy of ['??',' M'])expect(returnChangeAppWritten('scripts/agentstoz-maintainer.py',xy,read({workingSha256:sha(runnerText),testerMeta:meta}))).toBe(true);
    expect(returnChangeAppWritten('scripts/agentstoz-maintainer.py',' M',read({workingSha256:sha(runnerText+'# mine\n'),testerMeta:meta}))).toBe(false);
    expect(returnChangeAppWritten('scripts/agentstoz-maintainer.py','??',read({workingSha256:sha(runnerText)}))).toBe(false);
    expect(returnChangeAppWritten('scripts/agentstoz-maintainer.py','??',read({workingSha256:sha(runnerText),testerMeta:meta.replace('"schemaVersion":1','"schemaVersion":2')}))).toBe(false);
    expect(returnChangeAppWritten('.agentstoz/scenarios/common/json-valid.json','??',read({workingSha256:sha(pack),testerMeta:meta}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/personas/common/first-time-user.json','??',read({workingSha256:sha('persona'),testerMeta:meta}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/scenarios/common/python-syntax.json','??',read({workingSha256:sha(pack),testerMeta:meta}))).toBe(false);
    // A new tester metadata file: only the keys the tester writes.
    const fresh={schemaVersion:1,templateVersion:'1.10.3',instructionVersion:2,minimumRunnerVersion:'1.10.3',managedRunnerHash:'ab',defaultProfile:'quick',scenarioPack:{},personaPack:{}};
    expect(returnChangeAppWritten('.agentstoz/tester-agent.json','??',read({working:JSON.stringify(fresh)}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/tester-agent.json','??',read({working:JSON.stringify({...fresh,owner:'me'})}))).toBe(false);
    expect(returnChangeAppWritten('.agentstoz/tester-agent.json','??',read({working:JSON.stringify({...fresh,defaultProfile:'full'})}))).toBe(false);
    expect(returnChangeAppWritten('.agentstoz/tester-agent.json',' M',read({working:JSON.stringify(fresh)}))).toBeNull();
    // .agentstoz/.gitignore: only the lines the tester and the project goal add; nothing of the old file removed.
    expect(returnChangeAppWritten('.agentstoz/.gitignore','??',read({working:'/maintainer/\n'}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/.gitignore','??',read({working:'\nproject-intent.json\n'}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/.gitignore','??',read({working:'/maintainer/\nsecret.json\n'}))).toBe(false);
    expect(returnChangeAppWritten('.agentstoz/.gitignore',' M',read({head:'cache/\n',working:'cache/\n/maintainer/\n'}))).toBe(true);
    expect(returnChangeAppWritten('.agentstoz/.gitignore',' M',read({head:'cache/\nlogs/\n',working:'cache/\n/maintainer/\n'}))).toBe(false);
    // A new marker file: the installers' own output only (the real shared-style installer from an empty file).
    const style=withSharedOutputStyle('');
    for(const path of ['CLAUDE.md','AGENTS.md'])expect(returnChangeAppWritten(path,'??',read({working:style}))).toBe(true);
    expect(returnChangeAppWritten('GEMINI.md','??',read({working:'<!-- AgentsToZ tester:start -->\nx\n<!-- AgentsToZ tester:end -->\n'}))).toBe(true);
    expect(returnChangeAppWritten('CLAUDE.md','??',read({working:`${style}\n# My rules\n`}))).toBe(false);
    expect(returnChangeAppWritten('CLAUDE.md','??',read({working:'<!-- AgentsToZ tester:end -->\n<!-- AgentsToZ tester:start -->\n'}))).toBe(false);
    expect(returnChangeAppWritten('CLAUDE.md','??',read({working:`${style}${style}`}))).toBe(false);
    expect(returnChangeAppWritten('CLAUDE.md','??',read({}))).toBe(false);
    // Left to src/appGeneratedChanges.ts (the scan asks it): tracked marker, hook and metadata changes, and new hook files.
    expect(returnChangeAppWritten('CLAUDE.md',' M',read({working:style,head:''}))).toBeNull();
    expect(returnChangeAppWritten('.codex/hooks.json','??',read({working:'{}'}))).toBeNull();
    // Never the app's alone: staged or deleted app files, and anything that is not an app file.
    expect(returnChangeAppWritten('CLAUDE.md','M ',read({working:style}))).toBe(false);
    expect(returnChangeAppWritten('scripts/agentstoz-maintainer.py',' D',read({testerMeta:meta}))).toBe(false);
    expect(returnChangeAppWritten('src/index.ts',' M',read({working:'x'}))).toBe(false);
    expect(returnChangeAppWritten('.claude/skills/project-memory/SKILL.md',' M',read({}))).toBe(false);
  });

  test('the screen module stays free of Node imports, and the owner wording names the Mac password too (P1-8)',()=>{
    const source=root('src/deviceReturnCheck.ts');
    expect([...source.matchAll(/^import (?!type)[^;]* from '([^']+)'/gm)].map(m=>m[1])).toEqual(['./deviceKeyBackupCatalog']);
    expect(WINDOWS_KEY_FILE_TEXT).toContain('Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로만');
    expect(source).not.toMatch(/Touch ID 전용|Touch ID로만|\(Mac Touch ID\)/);
    const seated=deviceReturnSections(clean(),{state:'seated',seatLabel:'3호',seat:'3호',candidate:false},browser,{catalog:DECIDED});
    expect(seated.sections.find(s=>s.id==='seat')!.lines[0]).toContain('Touch ID나 Mac 암호로 확인');
  });
});

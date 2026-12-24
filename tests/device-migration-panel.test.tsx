import {expect,test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import DeviceBackupPanel,{deviceBackupOpenTab,type DeviceBackupPanelTab} from '../src/DeviceBackupPanel';
import DeviceKeyBackupSection from '../src/DeviceKeyBackupSection';
import DeviceRestoreSection,{DEVICE_RESTORE_CLONE_AUTH_HINT,DEVICE_RESTORE_GITHUB_TEXT} from '../src/DeviceRestoreSection';
import DeviceReturnCheckSection,{type ReturnCheckRequest} from '../src/DeviceReturnCheckSection';
import {deviceKeySeatNote} from '../src/DeviceKeyBackupSection';
import {DEVICE_CREDENTIAL_ROWS,deviceDecideAckText,LOCAL_DATA_KEY_GROUPS,LOCAL_DATA_KEYS_NOT_MOVED_TEXT} from '../src/deviceKeyBackupCatalog';
import {deviceReturnEndState,deviceReturnSections,RETURN_QUIET_NOTE,RETURN_QUIET_TITLE,summarizeReturnWork,type DeviceReturnCheckData,type DeviceReturnSeat} from '../src/deviceReturnCheck';
import {confirmExportedKeyFile,DEVICE_KEY_SAVE_WORDS,DeviceKeyBackupOutcomeUnknown,DeviceKeyBackupRefusal,deviceKeyBackupRequest,deviceKeyImportHeadline,deviceKeyImportOutcomeLabel,
  deviceKeyImportReadBack,deviceKeyOwnerConfirmNote,deviceKeyPassphraseWeakness,deviceKeySourceNotes,saveExportedKeyFile,type DeviceKeyBackupInvoke,type DeviceKeyExport,
  type DeviceKeyImportScreen} from '../src/deviceKeyBackupClient';

const read=(file:string)=>readFileSync(join(import.meta.dir,'..',file),'utf8');
const SEATED:DeviceReturnSeat={state:'seated',seatLabel:'3호',seat:'3호',candidate:false};
const noRequest=(async()=>{throw new Error('no request in a static render');}) as ReturnCheckRequest;
const branch=(name:string)=>({name,sha:'a'.repeat(40),upstream:`origin/${name}`,ahead:0,behind:0});
function returnData(over:Partial<DeviceReturnCheckData>={}):DeviceReturnCheckData{
  return {scannedAt:'2026-12-12T00:00:00.000Z',
    work:{projects:[summarizeReturnWork({name:'AgentsToZ',state:'ok',branches:[branch('main')],worktrees:[{key:'k',main:true,rootKey:null,relPath:null,branch:'main',head:null,detached:false,changes:null,dirty:false}] as never,
      ignoredSecretNames:[],ignoredSecretCount:0,ignoredScanComplete:true,branchesTruncated:false,worktreesTruncated:false,detachedUnpushed:0,stashCount:0})],truncated:false},
    memories:{items:[{name:'AgentsToZ',cloudBacked:true,hasGithub:true}],unreadable:0},
    credentials:{rows:[{id:'ext-ai.tavily',present:true},{id:'voice.openai',present:true}],lastExport:{createdAt:'2026-12-12T00:30:00.000Z',coversAll:true},needsFile:false,ownerConfirm:'available'},
    ...over};
}
const API=DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='agentstoz-api')!;
const browserOk={state:'ok' as const,profiles:[{label:'기본 프로필',count:3}]};

test('반납 점검 opens first, with separate GitHub sync and encrypted backup tabs',()=>{
  const html=renderToStaticMarkup(<DeviceBackupPanel/>);
  const order=['반납 점검','인증키 파일','GitHub 커밋 동기화','암호화 백업·복원','이식','새 기기 복원'].map(label=>html.indexOf(`>${label}</button>`));
  expect(order.every(i=>i>0)).toBe(true);
  expect([...order].sort((a,b)=>a-b)).toEqual(order);
  expect(html).toContain('data-testid="device-backup-tab-return"');
  expect(html).toContain('data-testid="device-return-check"');
  // Nothing has been read yet: never 「반납 준비 완료」.
  expect(html).not.toContain('반납 준비 완료');
});

test('the key file section starts disabled until the passphrase is set and the owner can confirm; it names what never moves',()=>{
  const html=renderToStaticMarkup(<DeviceKeyBackupSection seat={SEATED}/>);
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="device-key-export"/);
  expect(html).toContain('기기 신원 키·Claude·Codex 로그인·브라우저 프로필 로그인은 넣지 않습니다');
  expect(html).toContain('autoComplete="new-password"');
  expect(html).toContain('「3호에서 만듦」');
});

test('새 기기 복원: the key file and the GitHub sign-in come before any clone; the 이식 gate stays as it is',()=>{
  // Changed 2026-12-18 (P0-2/E17): the import clones without asking (GIT_TERMINAL_PROMPT=0), so a private repository cloned
  // before this computer is signed in to GitHub failed. The order is now key file → GitHub → memories → 이식 → other logins → seat.
  const html=renderToStaticMarkup(<DeviceRestoreSection onOpenMemoryImport={()=>{}} onOpenKeys={()=>{}} onOpenTransplant={()=>{}}/>);
  const steps=['device-restore-keys','device-restore-github','device-restore-memories','device-restore-transplant','device-restore-relogin','device-restore-seat']
    .map(id=>html.indexOf(`data-testid="${id}"`));
  expect(steps.every(i=>i>0)).toBe(true);expect([...steps].sort((a,b)=>a-b)).toEqual(steps);
  expect(html).toContain('장기기억에서 가져오기 열기');
  // The GitHub step says where to sign in, and the import step what its failure means and what to do.
  expect(html).toContain(esc(DEVICE_RESTORE_GITHUB_TEXT));expect(DEVICE_RESTORE_GITHUB_TEXT).toContain('「앱 설정 → 계정 → 서비스 계정」');
  const memories=html.slice(html.indexOf('data-testid="device-restore-memories"'),html.indexOf('data-testid="device-restore-transplant"'));
  expect(memories).toContain(esc(DEVICE_RESTORE_CLONE_AUTH_HINT));
  // The hint quotes the server's own words for a failed clone (api-server.ts `clone`), so the person recognises it.
  expect(read('api-server.ts')).toContain("'COMMON_MEMORY_CLONE_FAILED','GitHub 접근 권한·연결을 확인한 뒤 같은 추가 요청으로 다시 시도하세요.'");
  expect(read('api-server.ts')).toContain("GIT_TERMINAL_PROMPT:'0'");
  expect(DEVICE_RESTORE_CLONE_AUTH_HINT).toContain('「GitHub 접근 권한·연결을 확인한 뒤 …」');
  // A GitHub button only when the host can open the sign-in; the step says where it is either way.
  expect(html).not.toContain('device-restore-open-github');
  expect(renderToStaticMarkup(<DeviceRestoreSection onOpenKeys={()=>{}} onOpenTransplant={()=>{}} onOpenGithubSignIn={()=>{}}/>)).toContain('data-testid="device-restore-open-github"');
  // The other logins come after the projects; the GitHub login is not listed twice.
  const relogin=html.slice(html.indexOf('data-testid="device-restore-relogin"'),html.indexOf('data-testid="device-restore-seat"'));
  expect(relogin).toContain('Claude·Codex 로그인');expect(relogin).not.toContain('gh CLI 로그인');
  const gate=read('src/deviceBackupGate.ts');
  expect(gate).toContain('DEVICE_BACKUP_GITHUB_REFS_MEASURED:boolean=false');
  expect(gate).toContain('DEVICE_TRANSPLANT_OPEN:boolean=DEVICE_BACKUP_GITHUB_REFS_MEASURED');
  expect(html).not.toContain('device-restore-open-transplant');
});

test('the packaged bridge: its own commands are registered in Main, and the screen keeps 「보내지 못함」 apart from 「결과 모름」',async()=>{
  const lib=read('src-tauri/src/lib.rs');
  for(const command of ['device_key_backup::device_key_backup_request','device_return_check::browser_profile_login_counts'])expect(lib).toContain(`        ${command},`);
  const reject=(value:unknown):DeviceKeyBackupInvoke=>(async()=>{throw value;}) as DeviceKeyBackupInvoke;
  const notSent=await deviceKeyBackupRequest('import',{},{packaged:true,invoke:reject('인증키 백업 요청을 보내지 못했습니다 — 소유자 확인(Touch ID·Mac 암호)을 취소해 실행하지 않았습니다.')}).catch((e:any)=>e) as any;
  expect(notSent).toBeInstanceOf(Error);expect(notSent).not.toBeInstanceOf(DeviceKeyBackupOutcomeUnknown);
  expect(notSent.message).toContain('소유자 확인(Touch ID·Mac 암호)을 취소해');
  for(const value of ['인증키 백업 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「결과 다시 읽기」로 확인하세요.','',undefined,new Error('')]){
    const unknown=await deviceKeyBackupRequest('import',{},{packaged:true,invoke:reject(value)}).catch((e:any)=>e) as any;
    expect(unknown).toBeInstanceOf(DeviceKeyBackupOutcomeUnknown);expect(unknown.message).toContain('다시 보내지 말고');
  }
  const clash=await deviceKeyBackupRequest('import',{},{packaged:true,invoke:(async()=>({status:409,body:{success:false,code:'KEY_BACKUP_DECISION_REQUIRED',error:'키 2개가…',undecided:[1,3]}})) as DeviceKeyBackupInvoke}).catch((e:any)=>e) as any;
  expect(clash).toBeInstanceOf(DeviceKeyBackupRefusal);expect(clash.undecided).toEqual([1,3]);
  // The dev proxy sends the arguments as one JSON string, the form the owner proof signs.
  let sent:Record<string,unknown>={};
  await deviceKeyBackupRequest('status',{a:1},{packaged:false,fetcher:async(_p,init)=>{sent=JSON.parse(String(init.body));return Response.json({success:true});}});
  expect(sent).toEqual({op:'status',argsJson:'{"a":1}'});
});

test('Windows and the dev server say why export/import cannot run there (owner confirmation is Mac-only)',()=>{
  expect(deviceKeyOwnerConfirmNote('available')).toBeNull();
  expect(deviceKeyOwnerConfirmNote('mac-only')).toContain('Windows');
  expect(deviceKeyOwnerConfirmNote('mac-only')).toContain('Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로만');
  expect(deviceKeyOwnerConfirmNote('app-only')).toContain('설치한 Mac의 AgentsToZ 앱');
});

test('the new screens: no always-loaded import, no stored or logged passphrase, tokens only',()=>{
  const app=read('src/App.tsx');
  for(const name of ['DeviceReturnCheckSection','DeviceKeyBackupSection','DeviceRestoreSection','deviceKeyBackupClient'])expect(app).not.toMatch(new RegExp(`from\\s+['"]\\./${name}['"]`));
  for(const file of ['src/DeviceReturnCheckSection.tsx','src/DeviceKeyBackupSection.tsx','src/DeviceRestoreSection.tsx','src/deviceKeyBackupClient.ts']){
    const source=read(file);
    expect(source).not.toMatch(/console\.(log|warn|error|info|debug)|localStorage|sessionStorage/);
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    expect(source).not.toMatch(/draggable|onDrop|onDragStart/);
  }
  // The route never logs either.
  for(const file of ['src/deviceKeyBackupHost.ts','src/deviceKeyBackupCrypto.ts','src/deviceKeyBackupSources.ts','src/deviceKeyBackupProof.ts'])
    expect(read(file)).not.toMatch(/console\.|process\.std(out|err)/);
});

test('A1: the screen records an export only after the file is written — a cancelled sheet or failed write records nothing',async()=>{
  const r:DeviceKeyExport={fileName:'agentstoz-keys.json',text:'{"enc":"…"}',total:3,exportId:'7b0c2f0e-6a3b-4e55-9d0e-3f1f6c1b2a44'};
  const run=async(o:{path:string|null;writeFails?:boolean;confirmFails?:boolean})=>{
    const calls:string[]=[];
    const outcome=await saveExportedKeyFile(r,{
      pick:async name=>{calls.push(`pick:${name}`);return o.path;},
      write:async(path,text)=>{calls.push(`write:${path}:${text===r.text}`);if(o.writeFails)throw new Error('disk full');},
      confirm:async id=>{calls.push(`confirm:${id}`);if(o.confirmFails)throw new Error('lost');},
    });
    return {outcome,calls};
  };
  expect(await run({path:'/tmp/x.json'})).toEqual({outcome:'saved',calls:['pick:agentstoz-keys.json','write:/tmp/x.json:true',`confirm:${r.exportId}`]});
  expect(await run({path:null})).toEqual({outcome:'cancelled',calls:['pick:agentstoz-keys.json']});
  expect(await run({path:'/tmp/x.json',writeFails:true})).toEqual({outcome:'write-failed',calls:['pick:agentstoz-keys.json','write:/tmp/x.json:true']});
  expect((await run({path:'/tmp/x.json',confirmFails:true})).outcome).toBe('saved-not-recorded');
  for(const k of ['cancelled','write-failed'] as const)expect(DEVICE_KEY_SAVE_WORDS[k]).toContain('반납 점검에는 반영하지 않았습니다');
  // Without a save sheet (download / copy box) the person says when it is saved; the confirm goes with the same id.
  const screen=read('src/DeviceKeyBackupSection.tsx');
  expect(screen).toContain('data-testid="device-key-mark-saved"');
  expect(screen).toContain("deviceKeyBackupRequest('export-saved',{exportId})");
  expect(screen).not.toMatch(/'export-saved',\{exportId:crypto/);
});

test('J: a weak passphrase is warned about, never blocked',()=>{
  for(const weak of ['aaaaaaaaaaaa','abcabcabcabc','1234567890','qwertyuiop','abcdefghijkl','0101010199','password1234','비밀번호비밀번호비밀번호'])
    expect(deviceKeyPassphraseWeakness(weak)).not.toBeNull();
  for(const fine of ['bright-kettle-07-harbor','Tq9!mangoRiver','파란 우산 7개 들고 가기'])expect(deviceKeyPassphraseWeakness(fine)).toBeNull();
  expect(deviceKeyPassphraseWeakness('short')).toBeNull();
  const screen=read('src/DeviceKeyBackupSection.tsx');
  expect(screen).toContain('data-testid="device-key-pass-weak"');
  // The export button's disabled rule: length + match + owner, and (S4, C-8) a seat read that has answered — never the warning.
  expect(screen).toContain('disabled={!!busy||!canOwner||!seat||pass.length<10||pass!==pass2}');
  expect(screen).not.toMatch(/disabled=\{[^}]*passWeak/);
});

test('E/A2: per-source notes name missing keychain values and changed or unverifiable keys',()=>{
  expect(deviceKeySourceNotes({id:'kat',present:true,count:1,missing:1} as any)).toEqual(['1개는 키체인에 값이 없음 · 이 항목은 옮길 수 없음']);
  expect(deviceKeySourceNotes({id:'external-ai',present:true,count:3,changed:1,unverifiable:2,added:1} as any))
    .toEqual(['1개는 마지막 파일 뒤에 값이 바뀜','2개는 값이 바뀌었는지 확인할 수 없음','1개는 마지막 파일에 없음']);
  expect(deviceKeySourceNotes({id:'kat',present:true,count:1} as any)).toEqual([]);
});

test('H: an interrupted or unanswered import is read back with its original requestId — never resent under a new one',()=>{
  const screen=read('src/DeviceKeyBackupSection.tsx');
  expect(screen).toContain("deviceKeyBackupRequest<{imports:ImportView[]}>('imports',{})");
  expect(screen).toContain('data-testid="device-key-past-read"');
  expect(screen).toContain("deviceKeyBackupRequest<ImportView>('import-status',{requestId})");
  expect(screen).toContain("if(r.state==='running'){setPending({requestId,unknown:true})");
  // A fresh id is minted only on the plain 「가져오기」 button, never in the read-back paths.
  expect(screen.match(/crypto\.randomUUID\(\)/g)?.length).toBe(1);
  expect(screen).toMatch(/runImport\(crypto\.randomUUID\(\)\)\}\s*data-testid="device-key-import"/);
});

test('L/K: Windows gets words instead of dead buttons; only managed GitHub tokens move; browser site logins are not in the file',()=>{
  const screen=read('src/DeviceKeyBackupSection.tsx');
  expect(screen).toContain('Windows에서는 아직 인증키 파일을 만들 수 없습니다');
  expect(screen).toContain('Windows에서는 아직 인증키 파일을 가져올 수 없습니다');
  expect(screen).toMatch(/windows\s*\?<p[^>]*device-key-export-windows/);
  const html=renderToStaticMarkup(<DeviceKeyBackupSection seat={SEATED}/>);
  expect(html).toContain('AgentsToZ가 관리하는 계정만');
  expect(html).toContain('gh CLI 자체 로그인과 「이 Mac 로그인」 기본 GitHub 계정도 넣지 않습니다');
  const restore=renderToStaticMarkup(<DeviceRestoreSection onOpenKeys={()=>{}} onOpenTransplant={()=>{}}/>);
  expect(restore).toContain('AgentsToZ가 관리하는 프로젝트 GitHub 계정 토큰');
  expect(restore).toContain('AgentsToZ 브라우저에 저장한 사이트 로그인(프로필마다)은 이 파일에 들어 있지 않습니다');
  expect(restore).toContain('gh CLI 로그인 · 「이 Mac 로그인」 기본 GitHub 계정');
});

test('verifier: 「저장했음」 after a lost answer reads the last file instead of trusting the single-use refusal; a definite refusal says 「반영하지 않았습니다」',async()=>{
  const r={exportId:'7b0c2f0e-6a3b-4e55-9d0e-3f1f6c1b2a44',createdAt:'2026-12-12T01:00:00.000Z'};
  const refusal=new DeviceKeyBackupRefusal('이 파일 만들기 기록이 없거나 시간이 지났습니다','KEY_BACKUP_EXPORT_UNKNOWN',409,[]);
  const lastIs=(createdAt:string|null)=>async()=>({lastExport:createdAt?{createdAt,coversAll:true}:null});
  let statusReads=0;
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{},status:async()=>{statusReads++;return {lastExport:null};}})).toBe('recorded');
  expect(statusReads).toBe(0);
  // The first press recorded it but its answer was lost; the second press is refused (single use) — yet it is recorded.
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{throw refusal;},status:lastIs(r.createdAt)})).toBe('recorded');
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{throw new DeviceKeyBackupOutcomeUnknown();},status:lastIs(r.createdAt)})).toBe('recorded');
  // Refused and the last file is another one (e.g. the 15 minutes passed): definitely not counted.
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{throw refusal;},status:lastIs('2026-12-11T00:00:00.000Z')})).toBe('refused');
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{throw refusal;},status:async()=>{throw new Error('offline');}})).toBe('refused');
  // No answer and the status cannot say: unknown, never resent.
  let confirms=0;
  expect(await confirmExportedKeyFile(r,{confirm:async()=>{confirms++;throw new DeviceKeyBackupOutcomeUnknown();},status:lastIs(null)})).toBe('unknown');
  expect(confirms).toBe(1);
  // An older sidecar without createdAt can never be matched: refused stays refused, unknown stays unknown.
  expect(await confirmExportedKeyFile({exportId:r.exportId},{confirm:async()=>{throw refusal;},status:lastIs(r.createdAt)})).toBe('refused');
  // The save-sheet path: a refusal after a written file is 「saved-refused」 with its own words.
  const exp:DeviceKeyExport={fileName:'f.json',text:'{}',total:1,exportId:r.exportId,createdAt:r.createdAt};
  expect(await saveExportedKeyFile(exp,{pick:async()=>'/tmp/f.json',write:async()=>{},confirm:async()=>{throw refusal;},status:lastIs(null)})).toBe('saved-refused');
  expect(await saveExportedKeyFile(exp,{pick:async()=>'/tmp/f.json',write:async()=>{},confirm:async()=>{throw new Error('lost');},status:lastIs(r.createdAt)})).toBe('saved');
  expect(DEVICE_KEY_SAVE_WORDS['saved-refused']).toContain('반납 점검에는 반영하지 않았습니다');
  expect(DEVICE_KEY_SAVE_WORDS['saved-not-recorded']).toContain('확인하지 못했습니다');
});

test('verifier: a running import never reads 「가져오기를 마쳤습니다」; a past record never clears the import in progress',()=>{
  expect(deviceKeyImportHeadline({state:'running'},'run')).toContain('아직 진행 중');
  expect(deviceKeyImportHeadline({state:'running'},'record')).toContain('아직 진행 중');
  expect(deviceKeyImportHeadline({state:'done'},'run')).toBe('가져오기를 마쳤습니다.');
  expect(deviceKeyImportHeadline({state:'done',replayed:true},'run')).toBe('이미 끝난 가져오기의 기록입니다.');
  expect(deviceKeyImportHeadline({state:'done'},'record')).toBe('이미 끝난 가져오기의 기록입니다.');
  expect(deviceKeyImportHeadline({state:'interrupted'},'record')).toContain('결과 모름');
  for(const state of ['running','interrupted','absent','weird'])for(const from of ['run','record'] as const)expect(deviceKeyImportHeadline({state},from)).not.toBe('가져오기를 마쳤습니다.');
  expect(deviceKeyImportOutcomeLabel('not-run','running')).toBe('아직 하지 않음');
  expect(deviceKeyImportOutcomeLabel('not-run','done')).toBe('멈춰서 하지 않음');

  const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
  const waiting:DeviceKeyImportScreen={pending:{requestId:A,unknown:true},result:null,pastResult:null,notice:null};
  // 「결과 확인」 on past record B while A's answer is unknown: A's 「결과 다시 읽기」 stays, B shows on its own.
  const b={requestId:B,state:'done',results:[{index:0,source:'ext-ai.tavily',name:'x',outcome:'written',code:null}]};
  const afterPast=deviceKeyImportReadBack(waiting,'past',b);
  expect(afterPast.pending).toEqual({requestId:A,unknown:true});
  expect(afterPast.result).toBeNull();expect(afterPast.pastResult).toEqual(b);
  // 「결과 다시 읽기」 for A while it still runs: the wait stays, the headline says running.
  const running=deviceKeyImportReadBack(waiting,'reread',{requestId:A,state:'running',results:[]});
  expect(running.pending).toEqual({requestId:A,unknown:true});
  expect(deviceKeyImportHeadline(running.result!,running.result!.from)).toContain('아직 진행 중');
  // Done: the wait ends and the answer is shown as a record.
  const done=deviceKeyImportReadBack(running,'reread',{requestId:A,state:'done',results:[]});
  expect(done.pending).toBeNull();expect(done.result?.from).toBe('record');
  // Never reached the sidecar: the same request may be sent again (not a new one).
  const absent=deviceKeyImportReadBack(waiting,'reread',{requestId:A,state:'absent',results:[]});
  expect(absent.pending).toEqual({requestId:A,unknown:false});expect(absent.notice).toContain('같은 요청으로');
  // An answer for another request does not touch A.
  expect(deviceKeyImportReadBack(waiting,'reread',b)).toBe(waiting);
  const screen=read('src/DeviceKeyBackupSection.tsx');
  expect(screen).toContain("applyReadBack('past',r)");expect(screen).toContain("applyReadBack('reread',r)");
  expect(screen).toContain('deviceKeyImportHeadline(result,result.from)');
});

const esc=(t:string)=>t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

test('S4: the 「decide」 row is answered with one tick that names it; unticked → not ready and 「남은 일」 lists what is left, in order',()=>{
  const html=renderToStaticMarkup(<DeviceReturnCheckSection request={noRequest} initial={{data:returnData({acknowledgements:[]}),seat:{state:'none'},browser:browserOk}}/>);
  expect(html).toContain('⚠️ 아직 반납 준비가 끝나지 않았습니다');
  expect(html).not.toContain('✅ 반납 준비 완료');
  const tick=html.match(/<input type="checkbox"[^>]*data-testid="device-return-ack-agentstoz-api"[^>]*\/>/)![0];
  expect(tick).not.toContain('checked');
  expect(html).toContain(esc(deviceDecideAckText(API)));
  expect(html).toContain(esc(API.purpose!));
  expect(html).toContain('체크해도 값은 옮기지 않습니다. 이 기기에 기록만 남깁니다.');
  const left=html.slice(html.indexOf('data-testid="device-return-end-left"'));
  expect(left).toContain('<ol');expect(left).toContain('인증키: 옮길 키는 파일에 있음 · 용도 확인이 필요한 항목이 남음');
  // In the screen's order: 작업 → 장기기억 → 인증키 → 자리.
  const several=deviceReturnEndState(deviceReturnSections(returnData({acknowledgements:[],memories:null}),{state:'unknown',error:'x'},browserOk),returnData(),browserOk);
  expect(several.ready).toBe(false);
  expect(several.ready?[]:several.left.map(l=>l.split(':')[0])).toEqual(['장기기억','인증키','자리']);
});

test('S4: ticked → 「반납 준비 완료」 with what was acknowledged, what is backed up where, what stays, and what to do by hand',()=>{
  const at='2026-12-12T05:07:00.000Z';
  const data=returnData({acknowledgements:[{rowId:'agentstoz-api',text:deviceDecideAckText(API),at}]});
  const html=renderToStaticMarkup(<DeviceReturnCheckSection request={noRequest} initial={{data,seat:{state:'outside'},browser:browserOk,seatOutsideConfirmed:true}}/>);
  expect(html).toContain('✅ 반납 준비 완료');
  expect(html.match(/<input type="checkbox"[^>]*data-testid="device-return-ack-agentstoz-api"[^>]*\/>/)![0]).toContain('checked=""');
  expect(html).toContain('체크를 풀면 되돌립니다');
  const ids=['device-return-end-acknowledged','device-return-end-backed-up','device-return-end-not-moved','device-return-end-by-hand'].map(id=>html.indexOf(`data-testid="${id}"`));
  expect(ids.every(i=>i>0)).toBe(true);expect([...ids].sort((a,b)=>a-b)).toEqual(ids);
  expect(html).toContain(esc(deviceDecideAckText(API)));
  expect(html).toContain('이 화면에서 체크');
  expect(html).toContain('프로젝트 1개: 브랜치와 커밋이 모두 각 프로젝트의 원격 저장소에 있음');
  expect(html).toContain('그 파일과 암호를 새 기기로 가져가세요');
  expect(html).toContain('브라우저 프로필 로그인 (사이트 3곳)');
  expect(html).toContain('다시 로그인합니다: ');expect(html).toContain('Claude·Codex 로그인');
  expect(html).toContain('「바꾸기」로 새 기기를 자리에 앉힙니다');
  // By hand on the new device, in the safe order (2026-12-18): key file, then the GitHub sign-in, then the clones.
  const byHand=html.slice(html.indexOf('data-testid="device-return-end-by-hand"'));
  const order=['인증키 파일 → 가져오기','GitHub에 로그인합니다','장기기억에서 가져오기」로 장기기억을 가져옵니다','프로젝트를 각 원격 저장소에서 받습니다'].map(t=>byHand.indexOf(t));
  expect(order.every(i=>i>0)).toBe(true);expect([...order].sort((a,b)=>a-b)).toEqual(order);
  expect(byHand).toContain('Mac의 AgentsToZ 앱에서만');
  // Values never appear: the screen has names, counts and times only.
  expect(html).not.toMatch(/tvly-|sk-|ghp_/);
});

test('B-7: every local data key is listed under the table, grouped, with what it protects and that none moves',()=>{
  const html=renderToStaticMarkup(<DeviceReturnCheckSection request={noRequest} initial={{data:returnData(),seat:{state:'none'},browser:browserOk}}/>);
  const list=html.slice(html.indexOf('data-testid="device-return-local-data-keys"'));
  expect(list).toContain(esc(LOCAL_DATA_KEYS_NOT_MOVED_TEXT));
  for(const g of LOCAL_DATA_KEY_GROUPS){expect(list).toContain(g.title);for(const k of g.keys){expect(list).toContain(esc(k.protects));expect(list).toContain(k.service);}}
});

test('C-8: the key file waits for the seat read and says what seat it will name; the panel owns the seat read',()=>{
  const waiting=renderToStaticMarkup(<DeviceKeyBackupSection seat={null}/>);
  expect(waiting).toContain('자리를 확인하는 중입니다');
  expect(waiting).toMatch(/<button[^>]*disabled=""[^>]*data-testid="device-key-export"/);
  expect(deviceKeySeatNote(SEATED)).toBe('파일에 「3호에서 만듦」이 적힙니다.');
  expect(deviceKeySeatNote({state:'none'})).toContain('적지 않습니다');
  expect(deviceKeySeatNote({state:'outside'})).toContain('커뮤니티 밖');
  expect(deviceKeySeatNote({state:'unknown',error:'x'})).toContain('확인하지 못해');
  for(const seat of [SEATED,{state:'none'} as const,{state:'outside'} as const,{state:'unknown',error:'x'} as const])expect(deviceKeySeatNote(seat)).not.toContain('device');
  const panel=read('src/DeviceBackupPanel.tsx');
  expect(panel).toContain('readSeat={readSeat}');expect(panel).toContain('<DeviceKeyBackupSection seat={seat}');
  expect(panel).not.toContain('onSeat={setSeat}');
});

test('Contract 2: initialTab opens the requested device action and keeps 반납 점검 as the default',()=>{
  const restore=renderToStaticMarkup(<DeviceBackupPanel initialTab="restore"/>);
  expect(restore).toContain('data-testid="device-restore"');expect(restore).not.toContain('data-testid="device-return-check"');
  expect(restore).toMatch(/aria-selected="true"[^>]*data-testid="device-backup-tab-restore"/);
  const keys=renderToStaticMarkup(<DeviceBackupPanel initialTab="keys"/>);
  expect(keys).toMatch(/aria-selected="true"[^>]*data-testid="device-backup-tab-keys"/);
  const plain=renderToStaticMarkup(<DeviceBackupPanel/>);
  expect(plain).toContain('data-testid="device-return-check"');
  expect(plain).toMatch(/aria-selected="true"[^>]*data-testid="device-backup-tab-return"/);
  // A tab that cannot open (이식 behind its gate) or an unknown value opens the default.
  const tabs:DeviceBackupPanelTab[]=['return','keys','github-sync','backup','transplant','restore'];
  expect(tabs.map(deviceBackupOpenTab)).toEqual(['return','keys','github-sync','backup','return','restore']);
  expect(deviceBackupOpenTab(undefined)).toBe('return');expect(deviceBackupOpenTab('bogus' as DeviceBackupPanelTab)).toBe('return');
  for(const target of ['github-sync','backup'] as const){
    const html=renderToStaticMarkup(<DeviceBackupPanel initialTab={target}/>);
    expect(html).toMatch(new RegExp('aria-selected="true"[^>]*data-testid="device-backup-tab-'+target+'"'));
  }
});

test('P1-7: a project whose only changes are AgentsToZ\'s sits in a folded quiet group, not on the ⚠️ list',()=>{
  const wt={key:'main',main:true,rootKey:null,relPath:null,branch:'main',head:null,detached:false,changes:null,dirty:true,path:'/never/shown',
    changedPaths:[{path:'CLAUDE.md',xy:' M',appWritten:true},{path:'.claude/skills/project-memory/SKILL.md',xy:'??'},{path:'.agent-memory/CORE.md',xy:' M'}]};
  const appOnly=summarizeReturnWork({name:'앱만 바뀐 프로젝트',state:'ok',portId:'p-quiet',branches:[branch('main')],worktrees:[wt],ignoredSecretNames:[],ignoredSecretCount:0,
    ignoredScanComplete:true,branchesTruncated:false,worktreesTruncated:false,detachedUnpushed:0,stashCount:0});
  const base=returnData();
  const data=returnData({work:{projects:[...base.work.projects,appOnly],truncated:false},
    memories:{items:[{name:'AgentsToZ',cloudBacked:true,hasGithub:true},{name:'앱만 바뀐 프로젝트',cloudBacked:true,hasGithub:true,portIds:['p-quiet']}],unreadable:0}});
  const html=renderToStaticMarkup(<DeviceReturnCheckSection request={noRequest} initial={{data,seat:{state:'none'},browser:browserOk}}/>);
  const work=html.slice(html.indexOf('data-testid="device-return-work"'),html.indexOf('data-testid="device-return-memories"'));
  expect(work).toContain('<details');expect(work).toContain('data-testid="device-return-work-quiet"');
  expect(work).toContain(`${RETURN_QUIET_TITLE} 1개 — 할 일 없음`);expect(work).toContain(esc(RETURN_QUIET_NOTE));expect(work).toContain('앱만 바뀐 프로젝트');
  expect(work).not.toContain('커밋하지 않은');expect(work).toContain('✅');
});

test('P1-8: owner-confirmation words match the policy each command really asks macOS for',()=>{
  // The device-owner policy takes Touch ID, an Apple Watch or the Mac password; the biometric one takes no password.
  const bridge=read('src-tauri/native/owner-auth/OwnerAuthBridge.m');
  expect(bridge).toMatch(/agentstoz_owner_authenticate\(const char \*reason_utf8, uint32_t timeout_seconds\) \{\s*return owner_authenticate\(reason_utf8, timeout_seconds, LAPolicyDeviceOwnerAuthentication, NO\);/);
  expect(bridge).toContain('kLAPolicyDeviceOwnerAuthenticationWithBiometricsOrWatch');
  const strings=(file:string)=>[...read(file).matchAll(/"([^"\n]*[가-힣][^"\n]*)"/g)].map(m=>m[1]!);
  for(const file of ['src-tauri/src/community_seat_write.rs','src-tauri/src/device_key_backup.rs']){
    expect(read(file)).toContain('fn agentstoz_owner_authenticate(reason');
    const words=strings(file);
    expect(words.filter(w=>/Touch ID로만|Touch ID 확인을|Touch ID 확인 시간|Touch ID 전용/.test(w))).toEqual([]);
    expect(words.filter(w=>w.includes('Touch ID')).every(w=>w.includes('암호'))).toBe(true);
  }
  // Biometrics only (no password): these keep their Touch ID words on purpose.
  for(const file of ['src-tauri/src/screen_workroom_scope.rs','src-tauri/src/cross_device_approver.rs']){
    expect(read(file)).toContain('fn agentstoz_owner_authenticate_biometric(reason');expect(read(file)).not.toContain('fn agentstoz_owner_authenticate(reason');
  }
  for(const file of ['src/DeviceKeyBackupSection.tsx','src/DeviceRestoreSection.tsx','src/deviceReturnCheck.ts','src/DeviceReturnCheckSection.tsx','src/DeviceBackupPanel.tsx'])
    expect(read(file)).not.toMatch(/Touch ID 전용|Touch ID로만|Touch ID only|\(Mac Touch ID\)|Touch ID로 확인하고/);
  const keys=renderToStaticMarkup(<DeviceKeyBackupSection seat={SEATED}/>);
  expect(keys).toContain('Touch ID나 Mac 암호로 확인하고 파일 만들기');
});

import {expect,test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import DeviceBackupPanel,{DeviceBackupPlanView,DEVICE_BACKUP_EXPORT_NO_ANSWER,DEVICE_BACKUP_OUTCOME_UNKNOWN,DEVICE_BACKUP_REASONS,deviceBackupErrorMessage,deviceBackupExportErrorMessage,deviceBackupInvoke} from '../src/DeviceBackupPanel';
import {DeviceTransplantBridgeError,deviceTransplantInvoke} from '../src/DeviceTransplantSection';

const src=(file:string)=>readFileSync(join(import.meta.dir,'..','src',file),'utf8');

test('the panel renders its title and promise without touching the network on the server', () => {
  const html=renderToStaticMarkup(<DeviceBackupPanel/>);
  expect(html).toContain('data-testid="device-backup-panel"');
  expect(html).toContain('기기 백업·이식');
  expect(html).toContain('GitHub 백업은 프로젝트의 브랜치와 작업 중 변경을 암호화합니다');
  expect(html).toContain('백업 파일과 비밀번호');
});

test('it is loaded lazily: no always-loaded module imports it statically', () => {
  for(const file of ['App.tsx','main.tsx'])expect(src(file)).not.toMatch(/import\s+[^;]*from\s+['"]\.\/DeviceBackupPanel['"]/);
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).not.toMatch(/draggable|onDrop|onDragStart/);
  expect(panel).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test('every code the backend can report has a screen label', () => {
  const backend=['deviceBackupRun.ts','deviceBackupPush.ts','deviceBackupSnapshot.ts'].map(src).join('\n');
  const codes=new Set<string>();
  for(const m of backend.matchAll(/'((?:WIP|REMOTE|PUSH|REF|SECRET|OBJECT|SCAN|NOTHING|WORKTREE|RETRY|LOCK|BACKUP|DUPLICATE|EXCLUDED|FOLDER|NOT|NESTED|NO|PUBLIC|VISIBILITY|DEVICE_BACKUP_PUSH)_?[A-Z_]*)'/g))codes.add(m[1]!);
  for(const code of ['GITHUB_ACCOUNT_UNAVAILABLE','REMOTE_UNSUPPORTED'])codes.add(code);// resolveRemote in api-server.ts
  // Not result codes: a visibility value and prefixes the pattern also matches.
  const ignore=new Set(['DEVICE_BACKUP_PUSH_ERROR','REMOTE','PUBLIC','PRIVATE','LOCAL']);
  const missing=[...codes].filter(code=>!ignore.has(code)&&!/_(INVALID|NOT_FOUND|MISMATCH)$/.test(code)&&!(code in DEVICE_BACKUP_REASONS));
  expect(missing).toEqual([]);
});

test('the packaged app uses its own bridge command, not the 4KB / 10s management bridge', () => {
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).toContain("invoke<{status?:unknown;body?:unknown}>('device_backup_request',{body})");
  expect(panel).not.toContain("'remote_control_management_request'");
});

test('the screen states the public-branch rule, marks an interrupted backup and labels a resend exactly (FB-2·FB-5·FB-11)', () => {
  expect(renderToStaticMarkup(<DeviceBackupPanel/>)).toContain('공개 저장소에는 원격에 아직 없는 브랜치도 올리지 않습니다');
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).toContain("h.interrupted?'멈춤 — 이어서 실행 가능'");
  expect(panel).toContain("status?.interrupted?'고른 항목을 다시 보내고 이어서 실행':'고른 항목만 다시 보내기'");
});

test('the packaged bridge keeps its own words: a rejected invoke (a plain string) is shown as it is (integration review F1)', async () => {
  // Tauri's invoke rejects with the command's Err String. Both outcomes must reach the screen word for word: 「보내지 못했습니다」
  // means pressing again is safe, 「결과를 확인하지 못했습니다」 means a run may have started.
  const notSent='기기 백업 요청을 보내지 못했습니다 — AgentsToZ 로컬 API 연결 실패: Connection refused';
  const unknown='기기 백업 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「다시 확인」으로 상태를 확인하세요. (AgentsToZ 로컬 API가 제때 답하지 않았습니다.)';
  for(const words of [notSent,unknown]){
    const failure=await deviceBackupInvoke({op:'run'},async()=>{throw words;}).then(()=>null,(error:unknown)=>error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(words);
    expect(deviceBackupErrorMessage(failure,'기기 백업 요청에 실패했습니다.')).toBe(words);
    expect(deviceBackupErrorMessage(words,'기기 백업 요청에 실패했습니다.')).toBe(words);
  }
  // A rejection with no words cannot say nothing was sent: it reads as outcome unknown, never «safe to press again».
  const wordless=await deviceBackupInvoke({op:'run'},async()=>{throw {code:1};}).then(()=>null,(error:unknown)=>error);
  expect((wordless as Error).message).toBe(DEVICE_BACKUP_OUTCOME_UNKNOWN);
  expect(DEVICE_BACKUP_OUTCOME_UNKNOWN).toContain('다시 보내지 말고');
  expect(deviceBackupErrorMessage(undefined,'백업 상태를 확인하지 못했습니다.')).toBe('백업 상태를 확인하지 못했습니다.');
  // An answer passes through as status and body; the command and its argument are exactly the bridge's.
  const answer=await deviceBackupInvoke({op:'list'},async<R,>(command:string,args:{body:Record<string,unknown>})=>{
    expect(command).toBe('device_backup_request');expect(args).toEqual({body:{op:'list'}});
    return {status:200,body:{backups:[],running:null}} as R;});
  expect(answer).toEqual({status:200,payload:{backups:[],running:null}});
  // Both places that show a failure go through it — no `e instanceof Error ? e.message : <generic>` left.
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).not.toMatch(/instanceof Error\?e\.message/);
  expect(panel).toContain("setError(deviceBackupErrorMessage(e,'기기 백업 요청에 실패했습니다.'))");
  expect(panel).toContain("setError(deviceBackupErrorMessage(e,'백업 상태를 확인하지 못했습니다.'))");
});

test('「다시 확인」 follows a run again after a failed status read, and stays on screen while the last status says 진행 중 (F1)', () => {
  const panel=src('DeviceBackupPanel.tsx');
  // The status loop marks the loss; the list read restarts the loop instead of only filling an empty backupId.
  expect(panel).toContain('markStatusLost(true);setError(');
  expect(panel).toContain('if(statusLostRef.current){markStatusLost(false);if(r.running)setBackupId(r.running);setFollow(n=>n+1);return;}');
  expect(panel).toContain('if(r.running)setBackupId(current=>current??r.running);');
  // The list is read before the slow preview, so a failed preview does not stop following the run.
  expect(panel.indexOf('await loadHistory();\n    const r=await deviceBackupRequest<{preview:')).toBeGreaterThan(0);
  expect(panel).toContain('{(!running||statusLost)&&<div className="flex flex-wrap gap-2">');
  expect(panel).toContain('{!running&&<button type="button" className={button} disabled={!!busy||!preview?.length} onClick={()=>void makePlan()} data-testid="device-backup-plan">');
});

test('GitHub remotes are named as waiting for the step-0 measurement on the screen and in the AI preview (F2)', () => {
  expect(DEVICE_BACKUP_REASONS.GITHUB_REFS_UNMEASURED).toBe('GitHub 저장소는 숨은 백업을 먼저 실측해야 해서 아직 올리지 않음');
  expect(renderToStaticMarkup(<DeviceBackupPanel/>)).toContain('지금은 로컬 저장소 원격만 올립니다');
  expect(src('deviceBackupScan.ts')).toContain('GitHub 원격은 숨은 백업 실측 전이라 지금은 건너뛰고 로컬 저장소 원격만 올립니다.');
});

test('「내보내기」 only reads: when the bridge cannot say what happened it says to press 「내보내기」 again, never a button of the 「이식」 tab (F2)', async () => {
  // The 「이식」 tab's bridge words (src-tauri/src/lib.rs device_transplant_failure_message) name 「기록 다시 읽기」, which is not on
  // the backup tab, and tell the person not to resend — wrong for a read-only export.
  const notSent='기기 이식 요청을 보내지 못했습니다 — AgentsToZ 로컬 API 연결 실패: Connection refused';
  const unknown='기기 이식 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「기록 다시 읽기」로 상태를 확인하세요. (AgentsToZ 로컬 API가 제때 답하지 않았습니다.)';
  for(const words of [notSent,unknown,{code:1}]){
    const failure=await deviceTransplantInvoke({op:'export'},async()=>{throw words;}).then(()=>null,(error:unknown)=>error);
    expect(failure).toBeInstanceOf(DeviceTransplantBridgeError);
    expect(deviceBackupExportErrorMessage(failure)).toBe(DEVICE_BACKUP_EXPORT_NO_ANSWER);
  }
  expect(DEVICE_BACKUP_EXPORT_NO_ANSWER).toBe('백업 기록을 내보내지 못했습니다 — AgentsToZ 로컬 API에서 답을 받지 못했습니다. 내보내기는 기록을 읽기만 하니 「내보내기」를 다시 눌러도 됩니다.');
  expect(DEVICE_BACKUP_EXPORT_NO_ANSWER).not.toMatch(/기록 다시 읽기|다시 보내지 말고/);
  // The route's own refusal (an answer, not a bridge failure) keeps its words; so does the 「이식」 tab's bridge message.
  const refused=new Error('다른 기기에서 읽을 수 없는 백업 기록이라 내보내지 않았습니다.');
  expect(deviceBackupExportErrorMessage(refused)).toBe(refused.message);
  expect(deviceBackupExportErrorMessage(undefined)).toBe('백업 기록을 내보내지 못했습니다.');
  expect(new DeviceTransplantBridgeError(unknown).message).toBe(unknown);
  // The export path goes through it; the mutating 「이식」 ops keep their 「다시 보내지 말고」 words.
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).toContain("try{r=await deviceTransplantRequest<{fileName:string;text:string}>({op:'export',backupId:id});}\n    catch(e){throw new Error(deviceBackupExportErrorMessage(e));}");
  const lib=readFileSync(join(import.meta.dir,'..','src-tauri','src','lib.rs'),'utf8');
  expect(lib).toContain('"기기 이식 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「기록 다시 읽기」로 상태를 확인하세요. ({})"');
});

test('the plan shows an actionable summary before project details and explains a plan with no eligible projects',()=>{
  const item={itemKey:'git',portId:'git',name:'GitHub 프로젝트',action:'skip' as const,reason:'GITHUB_REFS_UNMEASURED',wip:false};
  const plan={planId:'plan',planHash:'1234567890123456',seat:'local',expiresAt:'2026-12-21T12:00:00Z',items:[item]};
  const empty=renderToStaticMarkup(<DeviceBackupPlanView plan={plan} busy={false} onStart={()=>{}} onClose={()=>{}}/>);
  expect(empty).toContain('백업할 수 있는 프로젝트가 없습니다.');
  expect(empty).not.toContain('device-backup-start');
  expect(empty).toContain('건너뛸 프로젝트와 이유');
  expect(empty).toContain(DEVICE_BACKUP_REASONS.GITHUB_REFS_UNMEASURED!);
  const ready=renderToStaticMarkup(<DeviceBackupPlanView plan={{...plan,items:[item,
    {itemKey:'local',portId:'local',name:'로컬 프로젝트',action:'backup',reason:null,wip:true}]}} busy={false} onStart={()=>{}} onClose={()=>{}}/>);
  expect(ready).toContain('백업할 프로젝트 1개');
  expect(ready.indexOf('device-backup-start')).toBeLessThan(ready.indexOf('로컬 프로젝트'));
  expect(ready).toContain('브랜치와 작업 중 변경');
});

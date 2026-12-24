import {expect,test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import DeviceBackupPanel from '../src/DeviceBackupPanel';
import DeviceTransplantSection,{DEVICE_TRANSPLANT_OUTCOME_UNKNOWN,deviceTransplantErrorMessage,deviceTransplantInvoke,notRegisteredText,transplantCodeText} from '../src/DeviceTransplantSection';
import {
  DEVICE_TRANSPLANT_CODE_TEXT,DEVICE_TRANSPLANT_FILE_MAX_BYTES,DEVICE_TRANSPLANT_FOLDER_TEXT,DEVICE_TRANSPLANT_ITEM_STATUS_TEXT,
  DEVICE_TRANSPLANT_MEMORY_TEXT,DEVICE_TRANSPLANT_MODE_TEXT,DEVICE_TRANSPLANT_PORT_TEXT,DEVICE_TRANSPLANT_STATUS_TEXT,DEVICE_TRANSPLANT_VERIFY_TEXT,
} from '../src/deviceTransplantText';
import {DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES} from '../src/deviceTransplantManifestImport';

/** 기기 백업·이식 패널의 「이식」 탭 (src/DeviceTransplantSection.tsx). Rendered on the server: nothing touches the network. */
const src=(file:string)=>readFileSync(join(import.meta.dir,'..','src',file),'utf8');

test('commit sync and encrypted backup open their own controls and preserve the legacy transplant gate',()=>{
  const html=renderToStaticMarkup(<DeviceBackupPanel/>);
  expect(html).toContain('data-testid="device-backup-tab-backup"');
  expect(html).toContain('data-testid="device-backup-tab-transplant"');
  expect(html).toContain('data-testid="device-backup-tab-github-sync">GitHub 커밋 동기화</button>');
  expect(html).toContain('data-testid="device-backup-tab-backup">암호화 백업·복원</button>');
  const sync=renderToStaticMarkup(<DeviceBackupPanel initialTab="github-sync"/>);
  expect(sync).toContain('푸시 전 프로젝트 확인');
  expect(sync).not.toContain('백업 파일 비밀번호');
  const backup=renderToStaticMarkup(<DeviceBackupPanel initialTab="backup"/>);
  expect(backup).toContain('백업 파일 비밀번호');
  expect(backup).toContain('>복원하기</button>');
  expect(backup).not.toContain('푸시 전 프로젝트 확인');
  expect(html).toContain('>이식</button>');
  expect(html).not.toContain('data-testid="device-transplant-section"');
});

test('the transplant section states its promise: no overwrite, the current branch kept, uncommitted work never applied',()=>{
  const html=renderToStaticMarkup(<DeviceTransplantSection/>);
  expect(html).toContain('data-testid="device-transplant-section"');
  expect(html).toContain('백업 기록 파일 가져오기');
  expect(html).toContain('내용이 있는 폴더는 덮어쓰지 않습니다');
  expect(html).toContain('현재 브랜치와 작업 파일을 그대로 두고 브랜치만 더합니다');
  expect(html).toContain('적용하지 않습니다');
  expect(html).toContain('accept="application/json,.json"');
});

test('pointer events only, colour tokens only, loaded only through the lazy backup panel',()=>{
  for(const file of ['DeviceTransplantSection.tsx','deviceTransplantText.ts','DeviceBackupPanel.tsx']){
    const text=src(file);
    expect(text).not.toMatch(/draggable|onDrop|onDragStart|onDragOver/);
    expect(text).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  }
  for(const file of ['App.tsx','main.tsx'])expect(src(file)).not.toMatch(/from\s+['"]\.\/DeviceTransplantSection['"]/);
  // The screen imports no Node module at run time (types only).
  const section=src('DeviceTransplantSection.tsx');
  for(const line of section.split('\n').filter(l=>l.startsWith('import ')&&/deviceTransplant(Routes|PathMap|Checklist|Receipts)'/.test(l)))expect(line).toMatch(/^import type /);
  expect(src('deviceTransplantText.ts')).not.toMatch(/^import /m);
});

test('the packaged app uses its own bridge command, not the 4KB / 10s management bridge, and runs no tester',()=>{
  const section=src('DeviceTransplantSection.tsx');
  expect(section).toContain("invoke<{status?:unknown;body?:unknown}>('device_transplant_request',{body})");
  expect(section).not.toContain("'remote_control_management_request'");
  expect(section).not.toMatch(/api\/project-tester|start_tester|agentstoz-maintainer/);
  // A run needs the plan's own hash: the one confirmation the person gave.
  expect(section).toContain("{op:'run',planId:plan.planId,planHash:plan.planHash");
});

test('every item code the engine and route can report has a plain Korean label',()=>{
  const backend=['deviceTransplant.ts','deviceTransplantRoutes.ts'].map(src).join('\n');
  const codes=new Set([...backend.matchAll(/'([A-Z][A-Z0-9_]{3,})'/g)].map(m=>m[1]!));
  // Request/route errors carry their own sentence; the rest are not item codes.
  const missing=[...codes].filter(code=>!code.startsWith('DEVICE_')&&!['ENOENT','HEAD','WORKSPACE_LEASE_BUSY'].includes(code)&&!(code in DEVICE_TRANSPLANT_CODE_TEXT));
  expect(missing).toEqual([]);
  expect(transplantCodeText('TARGET_NOT_EMPTY')).toBe(DEVICE_TRANSPLANT_CODE_TEXT.TARGET_NOT_EMPTY!);
  expect(transplantCodeText('SOMETHING_NEW')).toBe('SOMETHING_NEW');
  expect(transplantCodeText(null)).toBe('');
});

test('every folder state, item status, registration and verify outcome has words on the screen',()=>{
  for(const state of ['absent','empty','same-repo','other','not-folder','unreadable','unknown'])expect(DEVICE_TRANSPLANT_FOLDER_TEXT[state]).toBeTruthy();
  for(const status of ['done','partial','skipped','failed','unknown'])expect(DEVICE_TRANSPLANT_ITEM_STATUS_TEXT[status]).toBeTruthy();
  for(const status of ['running','complete','partial','failed'])expect(DEVICE_TRANSPLANT_STATUS_TEXT[status]).toBeTruthy();
  for(const mode of ['clone','fetch'])expect(DEVICE_TRANSPLANT_MODE_TEXT[mode]).toBeTruthy();
  for(const port of ['created','existing','failed'])expect(DEVICE_TRANSPLANT_PORT_TEXT[port]).toBeTruthy();
  for(const memory of ['linked','tracked','other','none','existing-repository','failed'])expect(DEVICE_TRANSPLANT_MEMORY_TEXT[memory]).toBeTruthy();
  for(const memory of ['match','other','absent','left'])expect(DEVICE_TRANSPLANT_VERIFY_TEXT.memory[memory]).toBeTruthy();
  for(const port of ['pending','notOpened'])expect(DEVICE_TRANSPLANT_PORT_TEXT[port]).toContain('이어서 실행');
  // Step 4 never pushes: the screen sends the person to the existing Push button.
  expect(DEVICE_TRANSPLANT_PORT_TEXT.created).toContain('「Push」');
  // Step 5: a fresh link reports «pull needed», and the first 「원격 백업 없음」 is normal.
  expect(DEVICE_TRANSPLANT_MEMORY_TEXT.linked).toContain('Pull');
  expect(DEVICE_TRANSPLANT_MEMORY_TEXT.linked).toContain('원격 백업 없음');
});

test('the file size the screen refuses up front is exactly the importer\'s limit',()=>{
  expect(DEVICE_TRANSPLANT_FILE_MAX_BYTES).toBe(DEVICE_TRANSPLANT_MANIFEST_MAX_BYTES);
});

test('a finished backup can be exported from the backup tab for the new device to import',()=>{
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).toContain("deviceTransplantRequest<{fileName:string;text:string}>({op:'export',backupId:id})");
  expect(panel).toContain('data-testid="device-backup-export"');
  // On the opened backup, finished, and only when the new device could read it (integration review F1).
  expect(panel).toContain("{manifest&&!running&&manifest.status!=='running'&&deviceBackupExportable(manifest.items)&&(");
  expect(panel.match(/data-testid="device-backup-export"/g)?.length).toBe(1);
});

test('every Tauri command these panels call is registered in the app, allowed only for its own route',()=>{
  const lib=readFileSync(join(import.meta.dir,'..','src-tauri','src','lib.rs'),'utf8');
  const handler=lib.slice(lib.indexOf('tauri::generate_handler!['));
  const names=new Set<string>();
  for(const file of ['DeviceBackupPanel.tsx','DeviceTransplantSection.tsx'])for(const m of src(file).matchAll(/invoke(?:<[^>]*>)?\('([a-z_]+)'/g))names.add(m[1]!);
  expect([...names].sort()).toEqual(['device_backup_request','device_transplant_request']);
  for(const name of names){
    expect(handler).toMatch(new RegExp(`\\b${name},`));
    expect(lib).toMatch(new RegExp(`#\\[tauri::command\\]\\s*async fn ${name}\\(window: tauri::WebviewWindow`));
  }
  for(const path of ['/api/device-backup','/api/device-transplant'])expect(lib).toContain(`"${path}"`);
});

test('the panels survive React StrictMode: the mount effect turns `mounted` back on after its dev-only cleanup',()=>{
  for(const file of ['DeviceBackupPanel.tsx','DeviceTransplantSection.tsx']){
    const text=src(file);
    expect(text).toContain('useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);');
    expect(text).not.toContain('useEffect(()=>()=>{mounted.current=false;},[]);');
  }
});

test('a moved project with no entry says why and what to do; a run clears the stale preview',()=>{
  expect(notRegisteredText({code:'CHECKOUT_MISSING',head:null})).toBe(DEVICE_TRANSPLANT_PORT_TEXT.notOpened!);
  expect(notRegisteredText({code:null,head:{code:'CHECKOUT_FAILED'}})).toBe(DEVICE_TRANSPLANT_PORT_TEXT.notOpened!);
  expect(notRegisteredText({code:'BACKUP_REF_MISSING',head:null})).toBe(DEVICE_TRANSPLANT_PORT_TEXT.pending!);
  const section=src('DeviceTransplantSection.tsx');
  expect(section).toContain('setPlan(null);setPreview(null);');
  // Only one 「다시 확인」 (the read-only verify); the preview's own button says what it does.
  expect(section.match(/>다시 확인</g)?.length).toBe(1);
  expect(section).toContain('미리보기 새로고침');
});

test('the transplant bridge keeps its own words, like the backup tab: a rejected invoke (a plain string) is shown as it is',async()=>{
  // device_transplant_request answers through the same staged path as device_backup_request (src-tauri/src/lib.rs):
  // 「보내지 못했습니다」 means pressing again is safe, 「결과를 확인하지 못했습니다」 means a run may have started.
  const notSent='기기 이식 요청을 보내지 못했습니다 — AgentsToZ 로컬 API 연결 실패: Connection refused';
  const unknown='기기 이식 요청의 결과를 확인하지 못했습니다 — 다시 보내지 말고 「기록 다시 읽기」로 상태를 확인하세요. (AgentsToZ 로컬 API가 제때 답하지 않았습니다.)';
  for(const words of [notSent,unknown]){
    const failure=await deviceTransplantInvoke({op:'run'},async()=>{throw words;}).then(()=>null,(error:unknown)=>error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(words);
    expect(deviceTransplantErrorMessage(failure,'기기 이식 요청에 실패했습니다.')).toBe(words);
    expect(deviceTransplantErrorMessage(words,'기기 이식 요청에 실패했습니다.')).toBe(words);
  }
  // A rejection with no words cannot say nothing was sent: it reads as outcome unknown, never «safe to press again».
  const wordless=await deviceTransplantInvoke({op:'run'},async()=>{throw {code:1};}).then(()=>null,(error:unknown)=>error);
  expect((wordless as Error).message).toBe(DEVICE_TRANSPLANT_OUTCOME_UNKNOWN);
  expect(DEVICE_TRANSPLANT_OUTCOME_UNKNOWN).toContain('다시 보내지 말고');
  const answer=await deviceTransplantInvoke({op:'list'},async<R,>(command:string,args:{body:Record<string,unknown>})=>{
    expect(command).toBe('device_transplant_request');expect(args).toEqual({body:{op:'list'}});
    return {status:200,body:{transplants:[],running:null,imports:[]}} as R;});
  expect(answer).toEqual({status:200,payload:{transplants:[],running:null,imports:[]}});
  const section=src('DeviceTransplantSection.tsx');
  expect(section).not.toMatch(/instanceof Error\?e\.message/);
  expect(section).toContain("setError(deviceTransplantErrorMessage(e,'기기 이식 요청에 실패했습니다.'))");
  expect(section).toContain("setError(deviceTransplantErrorMessage(e,'이식 상태를 확인하지 못했습니다.'))");
  // The unknown outcome names a button that exists, is read-only and stays on screen while a run shows.
  const html=renderToStaticMarkup(<DeviceTransplantSection/>);
  expect(html).toContain('data-testid="device-transplant-reload"');
  expect(html).toContain('기록 다시 읽기');
  expect(section).toContain("const reload=()=>act('기록 확인 중',async()=>{\n    await loadList();");
});

// Integration review F1 (2026-12-07): while the step-0 GitHub hidden-ref measurement is not recorded, backups send only local
// (file:) remotes and the transplant takes only GitHub repositories — so every 「내보내기」 failed and the 「이식」 tab could never
// receive a file. Both follow the backup gate now: closed with one sentence, opened by flipping that constant alone.
test('F1: while the GitHub gate is closed the 「이식」 tab is disabled and one sentence says why; nothing offers 「내보내기」',async()=>{
  const gate=await import('../src/deviceBackupGate');
  const run=await import('../src/deviceBackupRun');
  // One constant: the backup run reads the same one the screen reads.
  expect(run.DEVICE_BACKUP_GITHUB_REFS_MEASURED).toBe(gate.DEVICE_BACKUP_GITHUB_REFS_MEASURED);
  expect(gate.DEVICE_TRANSPLANT_OPEN).toBe(gate.DEVICE_BACKUP_GITHUB_REFS_MEASURED);
  expect(gate.DEVICE_TRANSPLANT_OPEN).toBe(false);
  // Explain why the legacy button is disabled and direct the user to encrypted GitHub restore.
  expect(gate.DEVICE_TRANSPLANT_CLOSED_TEXT.match(/[.!?。]/g)).toEqual(['.']);
  expect(gate.DEVICE_TRANSPLANT_CLOSED_TEXT).toEndWith('.');
  expect(gate.DEVICE_TRANSPLANT_CLOSED_TEXT).not.toMatch(/실측|설계|단계|숨은|ref|§/);
  for(const part of ['이전 방식','닫혀 있으니','GitHub','「새 기기 복원」'])expect(gate.DEVICE_TRANSPLANT_CLOSED_TEXT).toContain(part);
  const html=renderToStaticMarkup(<DeviceBackupPanel/>);
  const tab=html.slice(html.lastIndexOf('<button',html.indexOf('data-testid="device-backup-tab-transplant"')),html.indexOf('>이식</button>'));
  expect(tab).toContain('disabled=""');
  expect(tab).toContain('aria-describedby="device-transplant-closed"');
  expect(html).toContain(`id="device-transplant-closed"`);
  expect(html).toContain(gate.DEVICE_TRANSPLANT_CLOSED_TEXT);
  // The backup tab stays usable.
  const backup=html.match(/<button\b[^>]*data-testid="device-backup-tab-backup"[^>]*>/)?.[0];
  expect(backup).toBeDefined();
  expect(backup).not.toContain('disabled=""');
  // The screen reads the gate module, which a browser can load (no Node import), never the Node-only backup run.
  expect(src('deviceBackupGate.ts')).not.toMatch(/^import /m);
  expect(src('DeviceBackupPanel.tsx')).not.toMatch(/from '\.\/deviceBackupRun'/);
  expect(src('DeviceBackupPanel.tsx')).toContain("{tab==='transplant'&&DEVICE_TRANSPLANT_OPEN&&<DeviceTransplantSection/>}");
});

test('F1: 「내보내기」 is offered only for a finished backup the new device can read — never one that sent only local remotes',async()=>{
  const {deviceBackupExportable}=await import('../src/deviceBackupGate');
  const item=(status:'pushed'|'skipped'|'failed'|'unknown',repoKey:string|null)=>({repoKey,result:{status}});
  const github=item('pushed','github.com/owner/app'),local=item('pushed','file:app');
  // Closed gate (today): nothing is exportable, whatever it holds.
  for(const items of [[github],[local],[github,item('skipped','file:other')]])expect(deviceBackupExportable(items)).toBe(false);
  // Open gate (after step 0): exactly what the importer (src/deviceTransplantManifestImport.ts) takes from another device.
  expect(deviceBackupExportable([github],true)).toBe(true);
  expect(deviceBackupExportable([github,item('skipped','file:other'),item('skipped',null)],true)).toBe(true);
  expect(deviceBackupExportable([local],true)).toBe(false);
  expect(deviceBackupExportable([local,item('pushed','file:two')],true)).toBe(false);
  // A local repository that was sent to (or may have been) refuses the whole file on the new device.
  for(const status of ['pushed','failed','unknown'] as const)expect(deviceBackupExportable([github,item(status,'file:app')],true)).toBe(false);
  // Nothing moved to GitHub: nothing to transplant.
  expect(deviceBackupExportable([item('failed','github.com/owner/app'),item('skipped','github.com/o/r')],true)).toBe(false);
  expect(deviceBackupExportable([],true)).toBe(false);
  // The panel asks it about the opened backup's own items, not the history counts.
  const panel=src('DeviceBackupPanel.tsx');
  expect(panel).toContain('deviceBackupExportable(manifest.items)');
  expect(panel).not.toContain("h.status!=='running'&&!h.interrupted&&(h.counts.pushed??0)>0");
});

/** The App shell's wiring of the 2026-12-06 packages: 「자동화」, 「워크트리 정리 검토」, 「기기 백업·이식」, the rail's branch and Vooy. */
import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {AiLoginAccountsSettings} from '../src/AiLoginAccounts';
import {DeviceBackupDialog} from '../src/DeviceBackupDialog';
import {AUTOMATIONS_OPEN_EVENT} from '../src/automationsOpenRequest';
import {claimAutomationsEscape} from '../src/AutomationsPanel';

const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const app=read('src/App.tsx');
const valueImportOf=(text:string,module:string)=>new RegExp(`^import\\s+(?!type\\b)[^;]*from\\s+['"]\\./${module}['"]`,'m').test(text);

describe('lazy panels',()=>{
  test('the three panels are their own lazy chunks; no always-loaded module imports them',()=>{
    expect(app).toContain("const AutomationsPanel = lazy(() => import('./AutomationsPanel'));");
    expect(app).toContain("const WorktreeCleanupReview = lazy(() => import('./WorktreeCleanupReview'));");
    expect(app).toContain("const DeviceBackupPanel = lazy(() => import('./DeviceBackupPanel'));");
    for(const module of ['AutomationsPanel','WorktreeCleanupReview','DeviceBackupPanel'])
      for(const file of ['src/App.tsx','src/main.tsx','src/DeviceBackupDialog.tsx','src/automationsOpenRequest.ts','src/AiTerminalPanel.tsx'])expect(valueImportOf(read(file),module)).toBe(false);
  });
});

describe('「자동화」',()=>{
  test('도구 및 설정 opens it (not on the deployed web); a session card and the bots window ask for it too',()=>{
    expect(app).toContain(`{!isDeployedWeb()&&<button type="button" data-testid="automations-open"`);
    expect(app).toContain('window.addEventListener(AUTOMATIONS_OPEN_EVENT, open);');
    expect(AUTOMATIONS_OPEN_EVENT).toBe('agentstoz:automations-open');
    // Only the main window's card offers 「모든 자동화」: a pop-out has no App to open the panel.
    expect(read('src/AiTerminalPanel.tsx')).toContain('onShowAll={mainWindow?requestAutomationsOpen:undefined}');
    expect(read('src/AgentsToZBotChatApp.tsx')).toContain("requestAgentstozBotsAction({kind:'automations',bot:BOT_KEY_NONE})");
  });
  test('Escape closes the panel and is claimed, so the session dialog underneath does not take the same key (F6)',()=>{
    let closed=0,prevented=0;
    const key=(name:string)=>({key:name,preventDefault:()=>{prevented++;}});
    expect(claimAutomationsEscape(key('Enter'),()=>{closed++;})).toBe(false);
    expect([closed,prevented]).toEqual([0,0]);
    expect(claimAutomationsEscape(key('Escape'),()=>{closed++;})).toBe(true);
    expect([closed,prevented]).toEqual([1,1]);
    // Both paths — focus in the panel, and focus fallen to the page — go through it.
    const panel=read('src/AutomationsPanel.tsx');
    expect(panel).toContain('onKeyDown={event=>{if(claimAutomationsEscape(event,onClose))event.stopPropagation();}}');
    expect(panel).toContain('if(event.target===document.body||event.target===document.documentElement)claimAutomationsEscape(event,closeLatest.current);');
    // The browser check: tests/automations-panel.e2e.mjs 'in-dialog' (Chromium and WebKit, focus in the panel and on the page).
    expect(read('tests/automations-panel.e2e.mjs')).toContain("await open(page,'in-dialog');");
  });
  test('opened from the session dialog it sits in that top layer and keeps Escape to itself; App\'s chain stops there',()=>{
    expect(app).toContain('const automationsHost = useOverlayHost(showAutomations);');
    expect(app).toContain('<div data-workroom-local-escape="">');
    expect(app).toContain('automationsHost ?? document.body,');
    expect(read('src/WorkroomSessionDirectory.tsx')).toContain("closest('[data-workroom-local-escape]')");
    expect(app).toContain('if (showAutomations || worktreeCleanupProjects) return;');
  });
  test('편집 opens that session\'s 예약 관리 card through the 대화 세션 tab; a bot opens its own window',()=>{
    expect(app).toContain('setTerminalEntry({ nonce: ++runtimeEntryNonceRef.current, targetId, sessionId, openSchedule: true });');
    // Tauri may reject with a Rust string. Keep its reason in the warning without coupling the test to the label.
    expect(app).toMatch(/openAgentstozBotsWindow\(botId\)\.catch\(error\s*=>\s*showToastRef\.current\?\.\(`[^`]*\$\{errorText\(error\)\}`,\s*'warning'\)\)/);
    const panel=read('src/AiTerminalPanel.tsx');
    expect(panel).toContain('openSchedule?:boolean}');
    expect(panel).toContain('if(entry.sessionId&&entry.openSchedule&&!remote)setScheduleSession(entry.sessionId);');
  });
});

describe('「워크트리 정리 검토」',()=>{
  test('the worktree panel opens it for that project; closing re-reads an open panel\'s list',()=>{
    expect(app).toContain('data-testid="worktree-cleanup-review-open"');
    expect(app).toContain('setWorktreeCleanupProjects([{ id: portItem.id, name: sharedProjectNames.get(portItem.id) ?? portItem.name, folderPath: portItem.folderPath }]);');
    expect(app).toContain('<WorktreeCleanupReview projects={worktreeCleanupProjects} onClose={closeWorktreeCleanupReview} />');
    expect(app).toContain("if (expandedWorktreeIdsRef.current.has(project.id)) void loadWorktrees(project.id, project.folderPath, { force: true })");
  });
  test('「찾기」 lists every project with linked worktrees, and says why the action is off when there is none',()=>{
    expect(app).toContain('!project.worktreePath && !project.worktreeParentId && project.folderPath && (currentWorktreeOverview.countByParentId[project.id] ?? 0) > 0');
    expect(app).toContain("'연결된 워크트리가 있는 프로젝트를 찾지 못했습니다 — 프로젝트의 워크트리 패널에서 확인하세요'");
  });
});

describe('「기기 백업·이식」',()=>{
  test('도구 및 설정 opens the lazy panel in the App\'s dialog; Escape closes it; the packaged app has its own bridge',()=>{
    expect(app).toContain('data-testid="device-backup-open"');
    expect(app).toContain('<DeviceBackupDialog onClose={() => setShowDeviceBackup(false)}>');
    expect(app).toContain('if (showDeviceBackup) { setShowDeviceBackup(false); return; }');
    const lib=read('src-tauri/src/lib.rs');
    expect(lib).toContain('        device_backup_request,\n');
    expect(lib).toContain('| ("POST", DEVICE_BACKUP_PATH)');
    expect(lib).toContain('const DEVICE_BACKUP_PATH: &str = "/api/device-backup";');
  });
  test('the shell is labelled, takes focus at its close button and draws no literal colours',()=>{
    const html=renderToStaticMarkup(<DeviceBackupDialog onClose={()=>{}}><p>panel</p></DeviceBackupDialog>);
    expect(html).toContain('role="dialog"');expect(html).toContain('aria-modal="true"');expect(html).toContain('aria-label="기기 백업·이식"');
    expect(html).toContain('data-testid="device-backup-close"');expect(html).toContain('<p>panel</p>');
    expect(read('src/DeviceBackupDialog.tsx')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|zinc-/);
  });
});

describe('the rail\'s branch (#8)',()=>{
  test('AiTerminalPanel passes the project list\'s current branch to the session tabs',()=>{
    const panel=read('src/AiTerminalPanel.tsx');
    expect(panel).toContain('const sessionBranch=useCallback((targetId:string)=>sessionProjects.get(targetId)?.branch,[sessionProjects]);');
    expect(panel).toContain('branchOf={sessionBranch}');
  });
});

describe('Vooy 연결',()=>{
  test('a short row beside Grok Bot opens 아젠투지 설정 — the token is shown only when issued, and 재발급·해제 disconnects Vooy',()=>{
    const html=renderToStaticMarkup(<AiLoginAccountsSettings onOpenVooy={()=>{}}/>);
    expect(html).toContain('data-testid="ai-login-vooy"');
    expect(html).toContain('Vooy 연결');
    expect(html).toContain('data-testid="app-settings-open-external-mcp"');
    expect(html).toContain('아젠투지 설정에서 열기');
    expect(html).toContain('토큰은 발급할 때만 보이고, 「토큰 다시 발급」이나 「연결 해제」를 하면 Vooy 연결이 끊깁니다.');
    expect(renderToStaticMarkup(<AiLoginAccountsSettings/>)).not.toContain('ai-login-vooy');
  });
  test('the row keeps English for the English app, as the bilingual button it replaced did (F9)',()=>{
    const english=renderToStaticMarkup(<AiLoginAccountsSettings onOpenVooy={()=>{}} language="en"/>);
    expect(english).toContain('Connect Vooy');
    expect(english).toContain('Open in AgentsToZ settings');
    expect(english).toContain('The token is shown only when it is issued.');
    expect(english).not.toContain('아젠투지 설정에서 열기');
    expect(renderToStaticMarkup(<AiLoginAccountsSettings onOpenVooy={()=>{}} language="ko"/>)).toContain('아젠투지 설정에서 열기');
    expect(read('src/AppearanceSettings.tsx')).toContain('onOpenVooy={onOpenExternalMcp} language={language}/>');
  });
  test('앱 설정 → 계정 reuses the App\'s path (close settings, reveal external-mcp) and keeps no second copy of the button',()=>{
    const settings=read('src/AppearanceSettings.tsx');
    expect(settings).toContain('onOpenVooy={onOpenExternalMcp}');
    expect(settings).toContain('closeSettings();onOpenExternalMcp();');
    expect(settings).not.toContain('Vooy 등 외부 앱 연결');
    expect(settings.match(/app-settings-open-external-mcp/g)).toBeNull();
    expect(app).toContain("setControlProfileReveal(value=>({detail:'external-mcp',nonce:(value?.nonce??0)+1}));");
    // ExternalOpsMcpSettings stays the one place that issues, reissues and disconnects.
    expect(valueImportOf(read('src/AiLoginAccounts.tsx'),'ExternalOpsMcpSettings')).toBe(false);
    expect(read('src/AiLoginAccounts.tsx')).not.toMatch(/<ExternalOpsMcpSettings\b/);
  });
});

describe('기기·동기화 (2026-12-18)',()=>{
  const handler=app.slice(app.indexOf('const handleCloudConnected = useCallback('),app.indexOf('}, [refreshMemoryPortalCredentials, cachePortalConfig]);'));
  test('the helpdesk and the hub share one handler that starts sync without a restart',()=>{
    expect(handler.length).toBeGreaterThan(0);
    expect(app).toContain('onCloudConnected={handleCloudConnected}');
    expect(app).toContain('onSyncConnected={handleCloudConnected}');
    // It refreshes this computer's saved connection as before, then reruns the startup load (and its required Pull)
    // when the upload gate is closed or bound to another storage; an upload in flight keeps its own gate.
    expect(handler).toContain('void refreshMemoryPortalCredentials().then(config => {');
    expect(handler).toContain('cachePortalConfig(config);');
    expect(handler).toContain('const target = portAutoUploadTargetKey(config);');
    expect(handler).toContain('target && !autoPushInFlight.current');
    expect(handler).toContain('(!autopushReady.current || autoPushInitialPullTarget.current !== target)) setStartupPullRun(run => run + 1);');
    expect(app).not.toContain('onCloudConnected={()=>{void refreshMemoryPortalCredentials()');
  });
  test('the hub opens 기기 백업·이식 on the Contract 2 tab; the toolbar button keeps the panel default',()=>{
    expect(app).toContain('<DeviceBackupPanel initialTab={deviceBackupInitialTab} ');
    expect(app).toContain('onOpenDeviceBackup={isDeployedWeb()?undefined:tab=>{setDeviceBackupInitialTab(tab);setShowDeviceBackup(true);}}');
    expect(app).toContain('setDeviceBackupInitialTab(undefined); setShowDeviceBackup(true);');
    // The panel stays a lazy chunk: App only takes the tab type from the hub.
    expect(app).toContain("import type { DeviceSyncBackupTab } from './DeviceSyncHub';");
    expect(valueImportOf(app,'DeviceSyncHub')).toBe(false);
  });
  test('「고급」 keeps the old board, 직접 설정 and 개인 웹 포털 open their wizard pages, and settings mounts the hub',()=>{
    expect(app).toContain("onOpenData={()=>{setSetupInitialPage('infrastructure');setShowSetupWizard(true);}}");
    expect(app).toContain('onOpenSyncSetup={page=>{setSetupInitialPage(page);setShowSetupWizard(true);}}');
    const settings=read('src/AppearanceSettings.tsx');
    expect(settings).toContain('<DeviceSyncHub language={language} onConnected={onSyncConnected}');
    for(const handoff of ['onOpenBoard={onOpenData?()=>{closeSettings();onOpenData();}:undefined}','onOpenSetup={onOpenSyncSetup?page=>{closeSettings();onOpenSyncSetup(page);}:undefined}',
      'onOpenDeviceBackup={onOpenDeviceBackup?tab=>{closeSettings();onOpenDeviceBackup(tab);}:undefined}'])expect(settings).toContain(handoff);
    expect(valueImportOf(settings,'OnboardingAppDataSection')).toBe(false);
  });
  test('the project list says it is loading, not empty, until the startup load ends',()=>{
    expect(app).toContain("v3Ports.length === 0 && isLoading && !searchQuery.trim() && sidebarSection === 'all' ? (");
    expect(app).toContain('data-testid="sidebar-projects-loading" role="status"');
    expect(app).toContain("{t(lang,'loading')}");
  });
});

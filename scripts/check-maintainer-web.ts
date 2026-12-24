/** Owned Vite + synthetic API/browser fixtures only. Never use the running app's API. */
import {mkdtempSync, mkdirSync, realpathSync, rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer as createHttpServer, type Server as HttpServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build, createServer, type InlineConfig, type ViteDevServer} from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const suite = process.argv[2] ?? 'workroom';
if (!['workroom', 'orchestration', 'tester', 'mobile', 'mobile-terminal', 'mobile-terminal-full', 'performance', 'memory-status', 'memory-journey', 'first-project', 'app-language', 'appearance-settings', 'prompt-origin', 'user-memory', 'computer-use', 'click-sweep', 'developer-report'].includes(suite)) throw Error('Unknown web suite');
const mobileTerminal = suite === 'mobile-terminal' || suite === 'mobile-terminal-full';
const temporary = mkdtempSync(join(tmpdir(), 'agentstoz-maintainer-web-'));
const evidence = join(root, '.agentstoz/maintainer');
mkdirSync(evidence, {recursive:true, mode:0o700});
// Never compile a developer's .env into test pages or contact their Supabase.
for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
process.env.VITE_SUPABASE_URL = 'https://workspace-fixture.supabase.co';
process.env.VITE_SUPABASE_ANON_KEY = 'fixture-anon-key';
// The encrypted relay/layout fixture routes this exact synthetic host and seeds its auth storage key.
if (mobileTerminal) relayFixtureEnvironment();
const envDir = join(temporary, 'empty-env'); mkdirSync(envDir);
let vite: ViteDevServer | undefined;
// Every fixture process still running: one at a time, except while runSideBySide runs independent ones together.
const children = new Set<ChildProcess>();
let staticServer: HttpServer | undefined;
const results: {id:string; passed:boolean; durationSeconds:number; exitCode?:number; error?:string}[] = [];
let stopping = false;
const close = async () => {
  if (stopping) return; stopping = true;
  for (const running of children) running.kill('SIGTERM');
  await vite?.close();
  if (staticServer) {
    staticServer.closeAllConnections();
    await new Promise<void>(resolve => staticServer!.close(() => resolve()));
  }
  rmSync(temporary, {recursive:true, force:true});
};
process.once('SIGTERM', () => { void close().finally(() => process.exit(143)); });
process.once('SIGINT', () => { void close().finally(() => process.exit(130)); });
// `labelled` puts the run's id in front of each output line, for runs that share the terminal (runSideBySide).
async function run(id:string, args:string[], extra:Record<string,string> = {}, timeoutMs=240_000, labelled=false) {
  const start=performance.now(); console.log('Fixture start: '+id);
  const [command, ...commandArgs]=args;
  const output=labelled?'pipe':'inherit';
  const fixture=spawn(command!, commandArgs, {cwd:root, env:{...process.env, ...extra}, stdio:['ignore',output,output]});
  children.add(fixture);
  const drained=labelled?Promise.all([labelLines(fixture.stdout!,process.stdout,id),labelLines(fixture.stderr!,process.stderr,id)]):Promise.resolve();
  let timedOut=false;
  const timeout=setTimeout(()=>{timedOut=true;fixture.kill('SIGTERM');},timeoutMs);
  try {
    const exitCode=await new Promise<number>(resolve => {
      fixture.once('error', () => resolve(127));
      fixture.once('exit', code => resolve(code ?? 1));
    });
    // A leftover grandchild can hold a pipe open after the run has exited; its last lines are not worth waiting on.
    await Promise.race([drained, new Promise(resolve=>setTimeout(resolve,5_000))]);
    results.push({id,passed:exitCode===0&&!timedOut,exitCode,durationSeconds:Math.round((performance.now()-start)/100)/10,...(timedOut?{error:'timeout'}:{})});
  } finally {clearTimeout(timeout);children.delete(fixture);}
}
function labelLines(from:NodeJS.ReadableStream, to:NodeJS.WritableStream, label:string) {
  return new Promise<void>(resolve => {
    let rest='';
    from.setEncoding('utf8');
    from.on('data', (chunk:string) => {
      const lines=(rest+chunk).split('\n'); rest=lines.pop()!;
      for (const line of lines) to.write(`[${label}] ${line}\n`);
    });
    from.once('end', () => { if (rest) to.write(`[${label}] ${rest}\n`); resolve(); });
    from.once('error', () => resolve());
  });
}
// Fixture runs that share nothing (each opens its own browsers, routes its own requests, writes its own evidence folder and
// keeps its own time limit) at the same time. Each is still recorded as its own result.
async function runSideBySide(runs:Parameters<typeof run>[]) {
  await Promise.all(runs.map(([id,args,extra,timeoutMs]) => run(id,args,extra,timeoutMs,true)));
}

const contentTypes: Record<string,string> = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json',
};
async function portalBuild() {
  const dist=join(temporary,'portal');
  // The phone page's checks take a plain `vite build --config vite.portal.config.ts`; mobile-terminal starts the dev server first.
  await shippedAppBuild({configFile:join(root,'vite.portal.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
    build:{outDir:dist,emptyOutDir:true},logLevel:'warn'});
  return dist;
}
// Vite's dev server (ownedViteOrigin) sets NODE_ENV=development when it is unset, and a build() later in this process keeps
// it — that build is React's development bundle, where StrictMode runs each effect twice (two requests where the App sends
// one). A check of the shipped App build, which a plain `vite build` makes, builds as production here and puts NODE_ENV back
// before the next check starts. Unset stays what a plain build leaves (production), so a build before any dev server changes
// nothing. Every build in this file goes through here; a build that wants the dev bundle on purpose calls build() directly
// with a `// development build on purpose:` comment on the line above (tests/check-maintainer-web-shipped-build.test.ts).
async function shippedAppBuild(options: InlineConfig) {
  const previous=process.env.NODE_ENV;
  process.env.NODE_ENV='production';
  try { await build(options); }
  finally { if(previous!==undefined) process.env.NODE_ENV=previous; }
}
function relayFixtureEnvironment() {
  process.env.VITE_SUPABASE_URL = 'https://fixture-offline.supabase.co';
  process.env.VITE_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6ImZpeHR1cmUiLCJpYXQiOjAsImV4cCI6OTk5OTk5OTk5OX0.fixture-signature';
}
async function ownedViteOrigin() {
  if (!vite) {
    vite=await createServer({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
      // Keep Vite's dependency URL shape for the fixtures and Babel's vendor
      // exclusion, while owning a different cache from the user's dev server.
      cacheDir:join(temporary,'node_modules/.vite'),logLevel:'warn',
      plugins:[{
        name:'maintainer-fixture-boundary',
        configResolved(config){
          if(config.server.watch!==null)throw Error('The fixed test source must have file watching disabled');
        },
        configureServer(server){server.middlewares.use((req,res,next)=>{
          if(req.url?.startsWith('/api/')){res.statusCode=503;res.end('Unmocked fixture API rejected');return;}next();
        });},
      }],
      // A linked checkout may share node_modules. Serve only its resolved dependencies, never the whole primary project.
      server:{host:'127.0.0.1',port:0,strictPort:false,fs:{allow:[root,realpathSync(join(root,'node_modules'))]},hmr:false,ws:false}});
    await vite.listen();
  }
  const address=vite.httpServer!.address(); if(!address||typeof address==='string')throw Error('Missing owned fixture address');
  const origin=`http://127.0.0.1:${address.port}`;
  if([3001,4723,52741].includes(address.port))throw Error('Fixture must not use an installed-app or reserved test port');
  return origin;
}
async function remoteTerminalChecks(full: boolean) {
  relayFixtureEnvironment();
  const dist=await portalBuild(), origin=await ownedViteOrigin();
  // Keep the matrix and the longer recovery journeys independently observable within the same profile.
  const matrix:Record<string,string>=full?{PHONE_LAYOUT_REVIEW:'0'}:{PHONE_LAYOUT_SIZES:'390x844,1180x820',PHONE_LAYOUT_DESKTOP:'0',PHONE_LAYOUT_REVIEW:'0'};
  const phone=(id:string,extra:Record<string,string>):Parameters<typeof run>=>
    [id,['bun','tests/remote-phone-layout.e2e.mjs',dist,join(evidence,id)],extra,900_000];
  // The matrix and each engine's recovery journeys share no browser, route or folder, so the full run puts them side by side.
  // One after another (J5-0, 2026-12-06), the recovery hit its 900 s with 149 of its 188 runs done, after M3 added the
  // progress-strip cases (those 50 runs alone took 227 s), and the mobile bundle took 1645 s against web-mobile's 1500 s.
  // Every case still runs in both WebKit and Chromium.
  if(full) await runSideBySide([phone('remote-phone-layout',matrix),...['webkit','chromium'].map(engine=>
    phone('remote-phone-recovery-'+engine,{PHONE_LAYOUT_ENGINES:engine,PHONE_LAYOUT_SIZES:'none',PHONE_LAYOUT_DESKTOP:'0',PHONE_LAYOUT_REVIEW:''}))]);
  else await run(...phone('remote-phone-layout',matrix));
  await run('remote-workroom-ios-zoom', ['node','tests/remote-workroom-ios-zoom.e2e.mjs',origin]);
  // 「기기 전체 브리핑」: three fake Macs, request counts while closed and open (WebKit — the iPhone engine).
  await run('remote-fleet-card', ['bun','tests/remote-fleet-card.e2e.mjs',dist,'webkit',join(evidence,'remote-fleet-card')]);
  await run('remote-fleet-failed-device', ['bun','tests/remote-fleet-waiting.e2e.mjs',dist,'webkit',join(evidence,'remote-fleet-failed-device'),'320x568'],
    {FLEET_FAILURES_ONLY:'1'});
  await run('remote-fleet-late-session', ['bun','tests/remote-fleet-waiting.e2e.mjs',dist,'webkit',join(evidence,'remote-fleet-late-session'),'320x568'],
    {FLEET_LATE_SESSION:'1'});
  await run('mobile-workroom-files', ['bun','tests/mobile-workroom-files-ui.mjs']);
  // 「에이전트」 (2026-11-21): Workrooms and other apps' agents in one list, in both engines at 390px.
  await run('mobile-agents-list', ['bun','tests/remote-agents-list-ui.mjs']);
  return dist;
}
try {
  if(mobileTerminal) await run('workroom-number-keys', ['node','tests/workroom-number-keys.e2e.mjs']);
  if (suite==='developer-report') {
    await run('desktop-developer-report', ['bun','tests/developer-error-report-ui.mjs']);
    const origin = await ownedViteOrigin();
    for (const browser of ['chromium', 'webkit']) {
      await run('mobile-voc-' + browser, ['bun','tests/remote-voc-hub.e2e.mjs',origin], {VOC_BROWSER: browser});
    }
  } else if (suite==='click-sweep') {
    // 전수 클릭 검사 — 남은 인자(--update, --max-depth …)는 그대로 넘긴다.
    const dist=join(temporary,'desktop');
    await shippedAppBuild({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
      build:{outDir:dist,emptyOutDir:true},logLevel:'warn'});
    await run('desktop-click-sweep', ['bun','tests/click-sweep.e2e.mjs',dist,...process.argv.slice(3)],{},1_500_000);
  } else if (suite==='memory-status'||suite==='first-project') {
    const dist=join(temporary,'desktop');
    await shippedAppBuild({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
      build:{outDir:dist,emptyOutDir:true},logLevel:'warn'});
    if(suite==='first-project') {
      await run('desktop-first-project-and-OPS', ['bun','tests/onboarding-first-project-app-ui.mjs',dist]);
      await run('desktop-settings-navigation', ['bun','tests/projects-tab-ui.e2e.mjs',dist,'--settings-only']);
      await run('desktop-shortcut-sheet', ['bun','tests/projects-tab-ui.e2e.mjs',dist,'--shortcut-sheet-only']);
      // Desktop #3 「찾기」 (⌘K) and #6 the top-bar usage chip, on the same build.
      await run('desktop-command-palette', ['bun','tests/projects-tab-ui.e2e.mjs',dist,'--palette-only']);
      await run('desktop-usage-chip', ['bun','tests/projects-tab-ui.e2e.mjs',dist,'--usage-chip-only']);
      await run('desktop-linked-memory-project-import', ['bun','tests/projects-tab-ui.e2e.mjs',dist,'--linked-memory-import-only']);
      await run('desktop-voice-dock-viewport', ['bun','tests/voice-dock-viewport.e2e.mjs',dist,join(root,'.agentstoz','maintainer','voice-dock-viewport')]);
      // 「아젠투지 대화」 window on the same build: real OPS dispatch and sending ledger, fake receiving devices.
      await run('desktop-agentstoz-rooms', ['bun','tests/agentstoz-rooms.e2e.mjs',dist]);
      await run('desktop-agentstoz-rooms-continuity', ['bun','tests/agentstoz-rooms-continuity.e2e.mjs',dist]);
      // A worktree row's 「외부 터미널」 Hermes caret, clicked: a pick opens that Hermes right away and is remembered.
      await run('desktop-hermes-variant-picker', ['bun','tests/hermes-variant-picker.e2e.mjs',dist]);
      // M4 ⑤·⑦: worktree + session from the project list, and a project's waiting sessions, operations counted.
      await run('desktop-project-workroom-start', ['bun','tests/project-workroom-start.e2e.mjs',dist,'chromium']);
    }
    else await run('desktop-project-memory-status-retry', ['bun','tests/project-memory-hung-sidecar-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
  } else if (suite==='workroom'||suite==='orchestration'||suite==='tester'||suite==='appearance-settings'||suite==='app-language'||suite==='prompt-origin'||suite==='user-memory'||suite==='computer-use'||suite==='memory-journey'||mobileTerminal) {
    const origin=await ownedViteOrigin();
    const environment={WORKROOM_TEST_ORIGIN:origin,WORKROOM_USABILITY_ORIGIN:origin,INTERNET_APPROVAL_TEST_ORIGIN:origin,AI_WORK_REQUEST_ORIGIN:origin};
    if(mobileTerminal) {
      await remoteTerminalChecks(suite==='mobile-terminal-full');
    } else if(suite==='memory-journey') {
      await run('project-memory-first-save-and-recovery', ['node','tests/project-memory-journey-ui.mjs',origin]);
      await run('precompaction-recovery-consent-and-isolation', ['node','tests/recovery-checkpoint-ui.mjs',origin]);
      await run('automatic-compaction-setting', ['node','tests/workroom-usability.e2e.mjs'],
        {...environment,WORKROOM_USABILITY_CASE:'automatic-compaction-is-a-separate-confirmed-workroom-setting'});
    } else if(suite==='computer-use') {
      await run('computer-use-native-approval-panel',['node','tests/computer-use-panel-ui.mjs',origin]);
      await run('hands-allow-list-panel',['node','tests/hands-allow-list-ui.mjs',origin]);
      await run('workroom-schedule-and-desktop-effort',['node','tests/workroom-schedule-effort-ui.mjs',origin]);
      await run('desktop-automations-panel',['node','tests/automations-panel.e2e.mjs',origin]);
      await run('worktree-cleanup-review',['node','tests/worktree-cleanup-review.e2e.mjs',origin]);
    } else if(suite==='user-memory') {
      await run('user-memory-history', ['node','tests/user-memory-ui.mjs',origin]);
      await run('bot-chat-window', ['node','tests/bot-chat-window-ui.mjs',origin]);
      await run('workroom-bot-mention', ['node','tests/workroom-bot-mention-ui.mjs',origin]);
      await run('workroom-default-agent', ['node','tests/workroom-default-agent-ui.mjs',origin]);
      await run('agentstoz-threads-window', ['node','tests/agentstoz-threads-window-ui.mjs',origin]);
    } else if(suite==='prompt-origin') {
      await run('what-i-said-prompt-origin', ['node','tests/what-i-said-origin-ui.mjs',origin]);
    } else if(suite==='app-language') {
      await run('app-language-shell', ['bun','tests/app-language-ui.mjs',origin]);
      await run('language-workspace-tools', ['bun','tests/language-workspace-tools-ui.mjs',origin]);
      // 「AI 대화·도구」: two captioned doors first, the approval count on the header (PLAN 2026-11-28 §4-6).
      await run('workspace-tools-groups', ['bun','tests/workspace-tools-ui.mjs']);
    } else if(suite==='appearance-settings') {
      await run('appearance-settings-return', ['node','tests/appearance-settings-ui.mjs',origin]);
    } else if(suite==='tester') {
      await run('project-tester', ['node','tests/project-tester.e2e.mjs'],environment);
      // After the owned dev server: these checks take the same plain `vite build` the first-project suite gives them.
      const dist=join(temporary,'desktop');
      await shippedAppBuild({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
        build:{outDir:dist,emptyOutDir:true},logLevel:'warn'});
      await run('memory-tester-upgrade', ['bun','tests/project-tester-memory-ui.mjs',dist]);
      await run('project-tester-sets', ['bun','tests/project-tester-sets-ui.mjs',dist]);
    } else if(suite==='workroom') {
      await run('project-conversation-session-directory', ['node','tests/workroom-session-directory.e2e.mjs'],environment);
      await run('workroom-conversation-history', ['node','tests/workroom-conversation-history.e2e.mjs'],environment);
      await run('workroom-conversation-history-webkit', ['node','tests/workroom-conversation-history.e2e.mjs'],{...environment,WORKROOM_HISTORY_BROWSER:'webkit'});
      await run('terminal-keyboard', ['node','tests/workroom-input-lifecycle.e2e.mjs'],environment);
      await run('terminal-touch', ['node','tests/workroom-input-lifecycle.e2e.mjs'],{...environment,WORKROOM_TOUCH_TEST:'1'});
      await run('save-before-close', ['node','tests/workroom-session-footer.e2e.mjs'],environment);
      await run('workroom-usability', ['node','tests/workroom-usability.e2e.mjs'],environment,660_000);
      await run('terminal-rendering', ['node','tests/workroom-rendering.e2e.mjs'],environment);
      await run('workroom-browser-layout', ['bun','tests/workroom-browser-layout.mjs']);
      await run('workroom-browser-sign-in-choice', ['bun','tests/workroom-browser-sign-in-choice.e2e.mjs']);
      await run('workroom-browser-craft', ['bun','tests/workroom-browser-craft.mjs'],{},480_000);
      // The rail layout of a wide pop-out (grouping, state shapes, ⌘1–9/⌘J, no page scroll, the 800px strip kept).
      // These checks are of the shipped App build (each test's own command is a plain `vite build`), not the dev bundle.
      const railDist=join(temporary,'workroom-rail');
      await shippedAppBuild({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
        build:{outDir:railDist,emptyOutDir:true},logLevel:'warn'});
      await run('workroom-rail-layout', ['bun','tests/workroom-rail.e2e.mjs',railDist]);
      // wr-type: three type steps, one title bar in the session dialog, 4pt heights (same build, same check).
      await run('workroom-type-scale', ['bun','tests/workroom-type-scale.e2e.mjs',railDist]);
      // 「이번 턴 변경」 (M4 ⑥): an ended turn's files over the terminal with no click, one click to a file's diff, no resize (both engines).
      await run('workroom-turn-end-strip', ['bun','tests/workroom-turn-end-strip.e2e.mjs',railDist,'both']);
      // M5 (⑧): the rail's 「지난 대화」 view and ⌘K actions, a session opened from its saved name, the restart offer, and ⌘K
      // past conversations before the actions. These ran in no check before (M5 critique M8).
      await run('workroom-finder-actions', ['bun','tests/workroom-finder-actions.e2e.mjs',railDist]);
      await run('workroom-open-conversation', ['bun','tests/workroom-open-conversation.e2e.mjs',railDist]);
      await run('workroom-restart-banner', ['bun','tests/workroom-restart-banner.e2e.mjs']);
      await run('workroom-footer-memory-chip', ['bun','tests/workroom-footer-memory-chip.e2e.mjs']);
      // The diff review and git flow (turn diff, stage/commit/push, a lost pull not re-sent, [스테이지] on one line beside a long name).
      await run('workroom-git-review', ['bun','tests/workroom-git-review.e2e.mjs']);
      // The installed app's Finder drop path (Tauri drag events, the pop-out's workroom_take_drop, FolderDropZone deferral and
      // the 「지난 대화 보기」 refusal) on a stand-in bridge, in both engines (~20 s each).
      for(const engine of ['chromium','webkit']) await run('workroom-attachments-tauri-'+engine, ['node','tests/workroom-attachments-tauri.e2e.mjs',origin],{WORKROOM_ATTACH_ENGINE:engine});
      await run('internet-grant-dialog', ['node','tests/internet-workroom-approval.e2e.mjs'],environment);
    } else {
      await run('ai-orchestration', ['node','tests/ai-work-request.e2e.mjs'],environment);
      await run('buzz-agent-status-race', ['bun','tests/buzz-agent-status-race.e2e.mjs']);
      // After the owned dev server: onboarding-first-project-app-ui also runs in the first-project suite on a plain `vite build`.
      const dist=join(temporary,'desktop');
      await shippedAppBuild({configFile:join(root,'vite.config.ts'),configLoader:'runner',root,envDir,mode:'maintainer-test',
        build:{outDir:dist,emptyOutDir:true},logLevel:'warn'});
      await run('desktop-onboarding-control', ['bun','tests/onboarding-first-project-app-ui.mjs',dist]);
      await run('desktop-project-detail-workroom-entry', ['bun','tests/project-detail-workroom-entry-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
      await run('desktop-project-memory-hung-sidecar', ['bun','tests/project-memory-hung-sidecar-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
      await run('desktop-project-memory-command-chips', ['bun','tests/project-memory-command-chips-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
      await run('desktop-project-port-clearing', ['bun','tests/project-port-clearing-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
      await run('desktop-project-folder-move-picker', ['bun','tests/project-folder-move-picker-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
      await run('desktop-project-legacy-delete', ['bun','tests/project-legacy-delete-ui.mjs',dist,
        join(root,'.agentstoz','maintainer','ui-evidence')]);
    }
  } else {
    const dist=await portalBuild();
    if(suite==='mobile') {
      const environment={NAV_FIXTURE_DIST:dist};
      await run('mobile-navigation', ['bun','tests/mobile-workspace-ui.mjs'],environment);
      await run('mobile-auth-inventory', ['bun','tests/mobile-navigation-auth-ui.mjs'],environment);
      await run('mobile-login-recovery', ['bun','tests/mobile-login-recovery-ui.mjs'],environment);
      await run('mobile-memory-panel', ['bun','tests/mobile-workspace-panel-ui.mjs'],environment);
      await run('mobile-original-ops-receipt', ['bun','tests/voice-owned-ops-receipt.e2e.mjs']);
      await run('mobile-project-create', ['node','tests/remote-project-create-lan.e2e.mjs'],environment);
      await run('mobile-connection-safety', ['bun','tests/remote-connection-settings-ui.mjs'],
        {SCREENSHOT_DIR:join(evidence,'connection-safety-ui')});
      const relayDist=await remoteTerminalChecks(true);
      // M5 (⑧): the phone's restart offer, 「지난 대화」 (recent list, past turns, resume with the earlier sessions above) and an
      // older Mac's quiet fallback, on the real portal bundle in WebKit and Chromium.
      await run('remote-workroom-restart', ['bun','tests/remote-workroom-restart.e2e.mjs',relayDist,join(evidence,'remote-workroom-restart')],{},600_000);
      // Journey ④ (2026-12-07): a tapped Workroom notice opens exactly that session, cold or warm, and wins over 「앱을 열면 보던
      // 세션으로」, on the same relay portal build (about 30 s). Chromium only: the WebKit leg needs a WebCrypto master key in the
      // login keychain, so it stays a hand run on 2호/3호/CI (maintainer.json `limits`).
      await run('remote-workroom-push-tap', ['bun','tests/remote-workroom-push-tap.e2e.mjs',relayDist,'chromium',join(evidence,'remote-workroom-push-tap')]);
      await run('remote-mobile-bot-chat-chromium', ['bun','tests/remote-copy-states.e2e.mjs',relayDist,'chromium','mobile-bot-chat']);
      // The phone's 「전체방 + 기기별 방」 (2026-11-08) from the same closed DTO, in both engines (WebKit is the iPhone's).
      // `agents-saved-first` (2026-11-24): the real bundle draws a Mac's saved 「에이전트」 list first and forgets it on disconnect.
      // `cold-path-timeline` (2026-12-05): the cold open's five performance marks and request order (times printed only).
      // `rooms-ask-all` / `rooms-post-router` (2026-11-29, P3): 전체방 from the phone — an older Mac's fallback, and @ routing on a new one.
      for(const engine of ['chromium','webkit']) {
        await run('mobile-deferred-panels-'+engine, ['bun','tests/remote-host-link.e2e.mjs',relayDist,engine],{MODE:'lazy-panels'});
        for(const scenario of ['community-rooms','device-room-keeps-original-task','device-room-follows-renamed-ref','device-room-requires-replacement-selection','device-room-uses-attested-message-sender','rooms-ask-all','rooms-post-router','rooms-catalog-refresh-keeps-draft','rooms-next-task-receipt','rooms-question-receipt-after-lost-ack','rooms-original-question-after-reload','project-catalog-retry','workroom-threads-entry','native-remote-work-entry','dock-opens-native-fleet','project-form-clears-dock','agents-saved-first','cold-path-timeline','automation-workroom','status-connection-recovery','no-mac-next-step','home-saved-workspace-recovery','screen-mac-registration','workroom-community-only'])
          await run(`remote-${scenario}-${engine}`, ['bun','tests/remote-copy-states.e2e.mjs',relayDist,engine,scenario]);
      }
    } else {
      staticServer=createHttpServer(async (request,response)=>{
        const pathname=new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
        const filePath=resolve(dist,'.'+(pathname==='/remote/'?'/remote/index.html':pathname));
        if(!filePath.startsWith(dist+sep)){response.writeHead(404).end();return;}
        try {
          const body=await readFile(filePath);
          response.writeHead(200,{'Content-Type':contentTypes[extname(filePath)] ?? 'application/octet-stream'}).end(body);
        } catch {response.writeHead(404).end();}
      });
      await new Promise<void>((resolve,reject)=>{
        staticServer!.once('error',reject);
        staticServer!.listen(0,'127.0.0.1',()=>resolve());
      });
      const address=staticServer.address();
      if(!address||typeof address==='string')throw Error('Missing owned static fixture address');
      await run('mobile-initial-render-cold-warm', ['node','tests/perf-measure.mjs','--url',`http://127.0.0.1:${address.port}/remote/`,
        '--runs','5','--enforce','--offline','--output',join(evidence,'web-performance.json'),'--screenshot',join(evidence,'web-performance.png')]);
    }
  }
} catch(error) {
  results.push({id:'fixture-setup',passed:false,durationSeconds:0,error:error instanceof Error?error.message:'Fixture setup failed'});
} finally { await close(); }
console.log(JSON.stringify({suite,fixtureOnly:true,actualIPhone:false,realAI:false,results},null,2));
if(!results.length||results.some(result=>!result.passed))process.exitCode=1;

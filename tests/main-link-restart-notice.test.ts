import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {MAIN_LINK_RESTART_ACTION,MAIN_LINK_RESTART_POLL_MS,mainLinkRestartText,readMainLinkRestart,readMainLinkRestartNotice} from '../src/mainLinkRestartNotice';
import {roomRestartBanner} from '../src/agentstozRooms';
import {mainLinkHealth,mainLinkRestartReason} from '../src/deviceHealth';
import {windowsOpsSelfWhy} from '../src/windowsOpsReceiver';

// 2026-12-06 (F3 rest): only the 「아젠투지 대화」 window said this Mac had to be reopened after its Main link closed; a person who
// never opened that window did not know other devices' work had stopped arriving. The voice dock now says it too.

const read=(path:string)=>readFileSync(join(import.meta.dir,'..',path),'utf8');

test('one sentence for the window and the dock: why, what it costs, and 「앱 다시 열기」 — nothing relinks by itself',()=>{
  for(const reason of ['app-updated','link-lost','protocol'] as const){
    const text=mainLinkRestartText(reason);
    expect(roomRestartBanner(reason)).toBe(text);
    expect(text).toStartWith('이 Mac의 AgentsToZ를 다시 열어야 합니다 — ');
    expect(text).toContain(`「${MAIN_LINK_RESTART_ACTION}」: AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 여세요.`);
    expect(text).toContain('저절로 다시 연결되지는 않습니다.');
  }
  expect(MAIN_LINK_RESTART_ACTION).toBe('앱 다시 열기');
  expect(MAIN_LINK_RESTART_POLL_MS).toBe(30_000);
});

test('the dock reads its reason from /api/device-health; an unreadable answer keeps what it showed',async()=>{
  const calls:string[]=[];
  const answer=(body:unknown,status=200)=>async(url:string)=>{calls.push(url);return new Response(JSON.stringify(body),{status});};
  expect(await readMainLinkRestart(answer({mainLink:'needs-restart:app-updated'}),'http://127.0.0.1:3001')).toBe('app-updated');
  // A reopening is needed: what desktop effort loses is read too (2026-12-12). Nothing else is asked.
  expect(calls).toEqual(['http://127.0.0.1:3001/api/device-health','http://127.0.0.1:3001/api/desktop-effort-health']);
  calls.length=0;await readMainLinkRestart(answer({mainLink:'ready'}),'');expect(calls).toEqual(['/api/device-health']);
  expect(await readMainLinkRestart(answer({mainLink:'needs-restart:protocol'}),'')).toBe('protocol');
  for(const mainLink of ['ready','absent','shutting-down'])expect(await readMainLinkRestart(answer({mainLink}),'')).toBeNull();
  for(const odd of [answer({}),answer(null),answer({mainLink:3}),answer({mainLink:'needs-restart:app-updated'},503),
    async()=>{throw new TypeError('offline');},async()=>new Response('not json')])
    expect(await readMainLinkRestart(odd as (url:string)=>Promise<Response>,'')).toBeUndefined();
});

test('review F5: the dock says it only for a Mac inside a community; one that never entered has no other devices\' work to miss',async()=>{
  const answer=(inbox:unknown)=>async()=>new Response(JSON.stringify({mainLink:'needs-restart:link-lost',...(inbox===undefined?{}:{inbox})}));
  expect(await readMainLinkRestart(answer({state:'inside',via:'relay',failed:['agent']}),'')).toBe('link-lost');
  // Outside a community, or with no shared profile (the poll never reads a state): no banner.
  for(const state of ['off','outside','unknown'])expect(await readMainLinkRestart(answer({state,via:'relay',failed:[]}),'')).toBeNull();
  // An older sidecar's answer with no inbox keeps the banner, as before.
  expect(await readMainLinkRestart(answer(undefined),'')).toBe('link-lost');
  expect(await readMainLinkRestart(answer(null),'')).toBe('link-lost');
  // A link that needs no reopening stays null whatever the inbox says.
  expect(await readMainLinkRestart(async()=>new Response(JSON.stringify({mainLink:'ready',inbox:{state:'inside'}})),'')).toBeNull();
});

test('the dock shows it on this Mac only (not the phone, not a browser), beside its other alerts, and stays React-free in the rooms model',()=>{
  const dock=read('src/components/AgentsToZVoiceDock.tsx');
  expect(dock).toContain('const restart=useMainLinkRestart(!remote&&isTauri());');
  expect(dock).toContain('{restart&&<p className="az-voice-dock__error" role="alert" data-testid="voice-dock-restart-needed">{mainLinkRestartText(restart)}</p>}');
  expect(dock.indexOf('data-testid="voice-dock-restart-needed"')).toBeLessThan(dock.indexOf('    {errorLine}\n    {botReceiptLine}'));
  // The sidecar imports the rooms model; the sentence module must not pull React in.
  const notice=read('src/mainLinkRestartNotice.ts');
  expect(notice).not.toMatch(/from 'react'|from "react"/);
  const hook=read('src/useMainLinkRestart.ts');
  expect(hook).toContain("if(reading)return;");
  expect(hook).toContain("document.visibilityState==='visible'");
  // No automatic relink anywhere in the banner path (that is C21).
  for(const source of [notice,hook])expect(source).not.toMatch(/relink\(|reconnect\(|restartApp|process\.exit/);
});

test('RC review F3: only a Mac can show it, so its 「이 Mac」 and ⌘Q stay — a Windows install never reports a restart reason',async()=>{
  // The reason comes from the Main link, which only the bundled macOS sidecar inherits; anywhere else the link is absent.
  expect(read('src/computerUseMainLink.ts')).toContain("if(process.platform!=='darwin'||process.env.PORTMGR_BUNDLED_SIDECAR!=='1'||primary===undefined)return {main,community};");
  // Both answers that carry it — device health (the dock) and the devices answer (the rooms window) — read that link and no other.
  expect(read('api-server.ts').match(/mainLink:mainLinkHealth\([A-Za-z]+,/g)).toEqual(['mainLink:mainLinkHealth(inheritedComputerUseMainLink,','mainLink:mainLinkHealth(inheritedComputerUseMainLink,']);
  expect(mainLinkHealth(null,false)).toBe('absent');
  expect(mainLinkRestartReason('absent')).toBeUndefined();
  expect(await readMainLinkRestart(async()=>new Response(JSON.stringify({mainLink:'absent',inbox:{state:'inside',via:'relay',failed:[]}})),'')).toBeNull();
  // A Windows install says its own link loss elsewhere, in its own words.
  expect(windowsOpsSelfWhy('link-lost')).toBe('본 앱과의 비공개 연결이 닫혔습니다. AgentsToZ를 완전히 종료한 뒤 다시 열면 다시 연결합니다.');
  expect(read('src/mainLinkRestartNotice.ts')).toContain('Mac-only by construction');
});

// Effort coverage audit slice 1 (2026-12-12): the owner watched a Paseo picker that never moved because the Main link had
// closed after an update; the Mac was outside a community, so the dock said nothing. Desktop effort auto on is something to
// lose too — this reverses the F5 default for such a Mac only (the owner may veto: see the notDone of that change).
test('outside a community the banner shows when desktop effort auto is on, says what effort loses, and an off Mac stays quiet',async()=>{
  const answer=(inbox:unknown,effort:unknown,status=200)=>async(url:string)=>url.endsWith('/api/desktop-effort-health')
    ?new Response(JSON.stringify(effort),{status}):new Response(JSON.stringify({mainLink:'needs-restart:app-updated',...(inbox===undefined?{}:{inbox})}));
  for(const state of ['off','outside','unknown']){
    expect(await readMainLinkRestartNotice(answer({state},{desktopEffortAuto:true}),'')).toEqual({reason:'app-updated',community:false,desktopEffort:true});
    expect(await readMainLinkRestart(answer({state},{desktopEffortAuto:true}),'')).toBe('app-updated');
    // Effort auto off, unreadable, or an older sidecar without the route: no banner, as F5 decided.
    for(const effort of [{desktopEffortAuto:false},{},null,'x'])expect(await readMainLinkRestartNotice(answer({state},effort),'')).toBeNull();
    expect(await readMainLinkRestartNotice(answer({state},{desktopEffortAuto:true},404),'')).toBeNull();
    expect(await readMainLinkRestartNotice(async(url:string)=>{if(url.endsWith('/api/desktop-effort-health'))throw new TypeError('offline');return answer({state},null)(url);},'')).toBeNull();
  }
  expect(await readMainLinkRestartNotice(answer({state:'inside'},{desktopEffortAuto:true}),'')).toEqual({reason:'app-updated',community:true,desktopEffort:true});
  expect(await readMainLinkRestartNotice(answer({state:'inside'},{desktopEffortAuto:false}),'')).toEqual({reason:'app-updated',community:true,desktopEffort:false});
  const effortOnly=mainLinkRestartText({reason:'app-updated',community:false,desktopEffort:true});
  expect(effortOnly).toBe('이 Mac의 AgentsToZ를 다시 열어야 합니다 — 앱이 업데이트되면서 본 앱과의 연결이 닫혔습니다. 다시 열 때까지 앱 에포트 자동 조절이 멈춰 있습니다. 「앱 다시 열기」: AgentsToZ를 ⌘Q로 완전히 종료한 뒤 다시 여세요. 저절로 다시 연결되지는 않습니다.');
  expect(effortOnly).not.toContain('선임');
  const both=mainLinkRestartText({reason:'link-lost',community:true,desktopEffort:true});
  expect(both).toContain('이 Mac은 선임을 맡지 않으며, 앱 에포트 자동 조절도 멈춰 있습니다.');
  // The community-only notice is word for word the sentence the rooms window shows.
  expect(mainLinkRestartText({reason:'protocol',community:true,desktopEffort:false})).toBe(mainLinkRestartText('protocol'));
  expect(mainLinkRestartText('protocol')).toBe(roomRestartBanner('protocol'));
  // The route is one boolean next to /api/device-health, which itself is unchanged.
  const api=read('api-server.ts');
  const start=api.indexOf('if (url.pathname === "/api/desktop-effort-health" && req.method === "GET") {');
  expect(start).toBeGreaterThan(api.indexOf('if (url.pathname === "/api/device-health" && req.method === "GET") {'));
  expect(api.slice(start,api.indexOf('if (url.pathname === "/api/health" && req.method === "GET") {'))).toContain('desktopEffortAuto: process.platform === \'darwin\' && currentComputerUseRuntime().desktopEffortAutoOn()');
});

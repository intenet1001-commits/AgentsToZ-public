/** 앱 설정 → 「기기·동기화」 (2026-12-18): the state-to-actions table, the local-only status, copy completeness and the jargon guard. */
import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {renderToStaticMarkup} from 'react-dom/server';
import {APP_LANGUAGES,appSettingsCopy,deviceSyncTranslations} from '../src/i18n';
import {
  DEVICE_SYNC_ADVANCED,deviceSyncCloudSnapshot,deviceSyncHubActions,deviceSyncHubState,deviceSyncJargon,deviceSyncJobToAnnounce,deviceSyncPortalSnapshot,
  type DeviceSyncCloudSnapshot,type DeviceSyncHubState,type DeviceSyncReading,type DeviceSyncSurface,
} from '../src/deviceSyncHubState';
import {DEVICE_SYNC_HUB_MARKS,DeviceSyncHub} from '../src/DeviceSyncHub';
import {OnboardingCloudPanel,cloudDiscoveryOutcome,type CloudCandidateView} from '../src/OnboardingCloudPanel';
import {DeviceSyncStart} from '../src/DeviceSyncStart';
import {HELPDESK_DEV_GUIDES,matchHelpdeskDevGuide} from '../src/helpdeskDevGuides';

const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const ready=<T,>(value:T)=>({state:'ready' as const,value});
const saved=(config:unknown)=>ready(deviceSyncPortalSnapshot(config));
const CONNECTED={supabaseUrl:'https://fixture-offline.supabase.co',supabaseAnonKey:'fixture-public-key',deviceId:'fixture-device',deviceName:' 회사 맥북 '};
const cloud=(job:DeviceSyncCloudSnapshot['job'],connected=false):DeviceSyncReading<DeviceSyncCloudSnapshot|null>=>ready({configured:false,connected,job});
const state=(surface:DeviceSyncSurface,portal:DeviceSyncReading<ReturnType<typeof deviceSyncPortalSnapshot>>,cloudReading:DeviceSyncReading<DeviceSyncCloudSnapshot|null>=ready(null))=>
  deviceSyncHubState({surface,portal,cloud:cloudReading});
const ids=(value:DeviceSyncHubState,surface:DeviceSyncSurface)=>deviceSyncHubActions(value,surface).main.map(a=>[a.id,a.primary,a.target]);

describe('status comes from local state only',()=>{
  test('a saved connection needs both its address and public key; the snapshot never carries a key',()=>{
    expect(deviceSyncPortalSnapshot(CONNECTED)).toEqual({configured:true,pendingRegistration:false,deviceName:'회사 맥북'});
    expect(deviceSyncPortalSnapshot({supabaseUrl:CONNECTED.supabaseUrl})).toEqual({configured:false,pendingRegistration:false,deviceName:null});
    expect(deviceSyncPortalSnapshot({...CONNECTED,pendingDeviceRegistration:true}).pendingRegistration).toBe(true);
    for(const value of [null,undefined,'x',[],{}])expect(deviceSyncPortalSnapshot(value).configured).toBe(false);
    expect(JSON.stringify(deviceSyncPortalSnapshot(CONNECTED))).not.toContain('fixture-public-key');
  });
  test('a malformed setup record is a failed read, never 「not connected」',()=>{
    expect(deviceSyncCloudSnapshot({revision:1,configured:false,connected:false,job:null})).toEqual({configured:false,connected:false,job:null});
    expect(deviceSyncCloudSnapshot({configured:false,connected:false,job:{id:'job-1',active:true,stage:'verifying',mode:'join',ref:'x'}}))
      .toEqual({configured:false,connected:false,job:{id:'job-1',active:true,stage:'verifying',mode:'join'}});
    for(const value of [null,{},{configured:'no',connected:false,job:null},{configured:false,connected:false,job:{id:1}},{configured:false,connected:false}])
      expect(deviceSyncCloudSnapshot(value)).toBeNull();
  });
  test('the hub reads portal.json and cloud-status locally and never builds a Supabase client',()=>{
    const hub=read('src/DeviceSyncHub.tsx');
    expect(hub).toContain("invoke('load_portal')");
    expect(hub).toContain("fetch('/api/portal',{cache:'no-store'})");
    expect(hub).toContain("{operation:'cloud-status'}");
    expect(hub).not.toMatch(/supabase-js|getSupabaseClient|createClient|cloud-discover/);
  });
});

describe('state',()=>{
  test('loading, unreadable and saved states',()=>{
    expect(state('mac-app',{state:'loading'})).toEqual({kind:'checking'});
    expect(state('other',{state:'failed'})).toEqual({kind:'unknown'});
    // A saved, registered connection wins on every surface, even before (or without) the setup record.
    expect(state('mac-app',saved(CONNECTED),{state:'loading'})).toEqual({kind:'connected',deviceName:'회사 맥북'});
    expect(state('mac-app',saved(CONNECTED),{state:'failed'})).toEqual({kind:'connected',deviceName:'회사 맥북'});
    expect(state('other',saved({...CONNECTED,deviceName:''}))).toEqual({kind:'connected',deviceName:null});
  });
  test('the Mac app tells a running or stopped automatic setup from a computer that never started',()=>{
    expect(state('mac-app',saved({}),{state:'loading'})).toEqual({kind:'checking'});
    expect(state('mac-app',saved({}),{state:'failed'})).toEqual({kind:'unknown'});
    expect(state('mac-app',saved({}),cloud(null))).toEqual({kind:'not-connected'});
    expect(state('mac-app',saved({}),cloud({id:'j',active:true,stage:'creating'}))).toEqual({kind:'connecting'});
    expect(state('mac-app',saved({}),cloud({id:'j',active:false,stage:'schema'}))).toEqual({kind:'unfinished',via:'cloud'});
    expect(state('mac-app',saved({}),cloud({id:'j',active:false,stage:'saving',mode:'join'}))).toEqual({kind:'unfinished',via:'cloud'});
    // A finished record without a saved connection (the file was changed by hand) is just not connected.
    expect(state('mac-app',saved({}),cloud({id:'j',active:false,stage:'ready'},true))).toEqual({kind:'not-connected'});
  });
  test('a saved but unregistered connection from the setup wizard is unfinished',()=>{
    expect(state('other',saved({...CONNECTED,pendingDeviceRegistration:true}))).toEqual({kind:'unfinished',via:'manual'});
    expect(state('mac-app',saved({...CONNECTED,pendingDeviceRegistration:true}),cloud(null))).toEqual({kind:'unfinished',via:'manual'});
    expect(state('other',saved({}))).toEqual({kind:'not-connected'});
  });
});

describe('state to actions',()=>{
  test('not connected: the Mac app starts the single flow and offers moving in; elsewhere the setup wizard',()=>{
    expect(ids({kind:'not-connected'},'mac-app')).toEqual([['start',true,'start-flow'],['move-in',false,'backup-restore']]);
    expect(ids({kind:'not-connected'},'other')).toEqual([['start',true,'setup-choose']]);
  });
  test('connected: add another computer (an inline card) and move this one (DeviceBackupPanel 「return」)',()=>{
    for(const surface of ['mac-app','other'] as const)
      expect(ids({kind:'connected',deviceName:'회사 맥북'},surface)).toEqual([['add-computer',false,'add-computer-card'],['move-out',false,'backup-return']]);
  });
  test('an unfinished setup offers only 「중단된 연결 이어가기」',()=>{
    expect(ids({kind:'unfinished',via:'cloud'},'mac-app')).toEqual([['resume',true,'start-flow']]);
    expect(ids({kind:'unfinished',via:'manual'},'mac-app')).toEqual([['resume',true,'setup-choose']]);
    expect(ids({kind:'unfinished',via:'cloud'},'other')).toEqual([['resume',true,'setup-choose']]);
  });
  test('checking shows nothing to press; unknown offers 다시 확인; a running setup shows its progress',()=>{
    expect(ids({kind:'checking'},'mac-app')).toEqual([]);
    expect(ids({kind:'unknown'},'other')).toEqual([['recheck',true,'recheck']]);
    expect(ids({kind:'connecting'},'mac-app')).toEqual([['view-progress',true,'start-flow']]);
  });
  test('「고급」 is always the board, the manual wizard and the web portal; at most one primary button',()=>{
    const states:DeviceSyncHubState[]=[{kind:'checking'},{kind:'unknown'},{kind:'not-connected'},{kind:'connecting'},{kind:'unfinished',via:'cloud'},{kind:'unfinished',via:'manual'},{kind:'connected',deviceName:null}];
    for(const surface of ['mac-app','other'] as const)for(const value of states){
      const actions=deviceSyncHubActions(value,surface);
      expect(actions.advanced).toEqual(['board','manual-setup','web-portal']);
      expect(actions.main.filter(a=>a.primary).length).toBeLessThanOrEqual(1);
      expect(actions.main.length).toBeLessThanOrEqual(3);
    }
    expect(DEVICE_SYNC_ADVANCED).toEqual(['board','manual-setup','web-portal']);
  });
  test('a setup that finished while nobody watched starts sync once per finished job',()=>{
    const done={configured:true,connected:true,job:{id:'job-7',active:false,stage:'ready'}};
    expect(deviceSyncJobToAnnounce(done,null)).toBe('job-7');
    expect(deviceSyncJobToAnnounce(done,'job-7')).toBeNull();
    expect(deviceSyncJobToAnnounce({...done,connected:false},null)).toBeNull();
    expect(deviceSyncJobToAnnounce({...done,job:{...done.job,active:true}},null)).toBeNull();
    expect(deviceSyncJobToAnnounce({...done,job:{...done.job,stage:'saving'}},null)).toBeNull();
    expect(deviceSyncJobToAnnounce(null,null)).toBeNull();
  });
});

describe('discovery decides join or create',()=>{
  const candidate=(over:Partial<CloudCandidateView>):CloudCandidateView=>({ref:'a'.repeat(20),name:'AgentsToZ-0123456789abcdef',region:'ap-northeast-2',status:'active',createdAt:null,deviceCount:2,lastActivityAt:null,joinable:true,...over});
  test('an existing storage always wins over creating a second one',()=>{
    expect(cloudDiscoveryOutcome([]).kind).toBe('create');
    expect(cloudDiscoveryOutcome([candidate({}),candidate({ref:'b'.repeat(20),joinable:false,reason:'paused',status:'paused'})]).kind).toBe('join');
    expect(cloudDiscoveryOutcome([candidate({joinable:false,reason:'paused',status:'paused'}),candidate({ref:'c'.repeat(20),joinable:false,reason:'schema-incomplete'})]).kind).toBe('paused');
    expect(cloudDiscoveryOutcome([candidate({joinable:false,reason:'unreadable'})]).kind).toBe('blocked');
    expect(cloudDiscoveryOutcome([candidate({joinable:false,reason:'schema-incomplete'})]).blocked.length).toBe(1);
  });
  test('the panel joins with consent, a fresh request id and the revision it decided on; Seoul, not Japan',()=>{
    const panel=read('src/OnboardingCloudPanel.tsx');
    expect(panel).toContain("{operation:'cloud-join',accountId,ref:joinRef,requestId,expectedRevision:view.revision,consent:true}");
    expect(panel).toContain("{operation:'cloud-reset',requestId,expectedRevision:view.revision}");
    expect(panel).toContain('const requestId=crypto.randomUUID();');
    expect(panel).toContain("{operation:'cloud-discover',accountId}");
    expect(panel).toContain("https://supabase.com/dashboard/project/${encodeURIComponent(ref)}");
    expect(panel).toContain('if(!document.hidden)void read()');
    expect(panel).not.toMatch(/일본|Japan|ap-northeast-1/);
    expect(deviceSyncTranslations.ko.createHelp).toContain('서울');
    expect(deviceSyncTranslations.en.createHelp).toContain('Seoul');
  });
});

describe('copy',()=>{
  const ko=deviceSyncTranslations.ko;
  test('every language has every key, non-empty, with the same placeholders',()=>{
    const keys=Object.keys(ko).sort();
    for(const {id} of APP_LANGUAGES){
      const copy=deviceSyncTranslations[id] as Record<string,string>;
      expect(Object.keys(copy).sort()).toEqual(keys);
      for(const key of keys){
        expect(copy[key]!.trim().length).toBeGreaterThan(0);
        const tokens=(text:string)=>(text.match(/\{\w+\}/g)??[]).sort();
        expect([id,key,tokens(copy[key]!)]).toEqual([id,key,tokens((ko as Record<string,string>)[key]!)]);
      }
    }
  });
  test('the settings tab is 「기기·동기화」 in every language and names the hub',()=>{
    expect(appSettingsCopy('ko').data).toBe('기기·동기화');
    for(const {id} of APP_LANGUAGES)expect(appSettingsCopy(id).data).toBe(deviceSyncTranslations[id].title);
  });
  test('jargon guard: no anon, service_role, SQL, CLI, UUID, ref or RLS in Korean outside 「고급」',()=>{
    const plain=Object.entries(ko).filter(([key])=>!key.startsWith('advanced')&&!key.endsWith('Advanced'));
    expect(plain.length).toBeGreaterThan(80);
    expect(plain.filter(([,value])=>deviceSyncJargon(value)!==null)).toEqual([]);
    // The guard itself catches each word, even glued to Korean particles, and leaves ordinary words alone.
    for(const word of ['anon key','service_role','SQL을','CLI 설치','UUID','프로젝트 ref','RLS'])expect(deviceSyncJargon(word)).not.toBeNull();
    for(const word of ['Supabase 계정','서울 지역','prefer','reference'])expect(deviceSyncJargon(word)).toBeNull();
    // The advanced text may name them; it sits inside the closed 「고급」.
    expect(deviceSyncJargon(ko.manualSetupAdvanced)).not.toBeNull();
  });
  test('the hub, the start flow and the storage panel show only that copy: no Korean is hard-coded in them',()=>{
    for(const path of ['src/DeviceSyncHub.tsx','src/DeviceSyncStart.tsx','src/OnboardingCloudPanel.tsx']){
      const code=read(path).replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
      expect([path,code.match(/[\uAC00-\uD7A3]+/g)]).toEqual([path,null]);
    }
  });
});

describe('render',()=>{
  const never=()=>new Promise<unknown>(()=>{});
  test('the hub keeps the section root testid and opens on 「확인 중」 without reading anything during render',()=>{
    const html=renderToStaticMarkup(<DeviceSyncHub language="ko" surface="mac-app" readPortal={never} readCloud={never}/>);
    expect(html).toContain('data-testid="app-data-connection"');
    expect(html).toContain('aria-label="기기·동기화"');
    expect(html).toContain('data-state="checking"');
    expect(html).toContain(deviceSyncTranslations.ko.checking);
    expect(html).not.toContain('device-sync-advanced');
  });
  test('「고급」 is a closed details element with the board, the manual wizard and the web portal',()=>{
    const html=renderToStaticMarkup(<DeviceSyncHub language="en" surface="other" readPortal={never} onOpenBoard={()=>{}} onOpenSetup={()=>{}}/>);
    expect(html).toContain('aria-label="Devices &amp; sync"');
    expect(html).toMatch(/<details data-testid="device-sync-advanced"[^>]*>/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    for(const id of ['board','manual-setup','web-portal'])expect(html).toContain(`data-testid="device-sync-advanced-${id}"`);
  });
  test('performance marks name the hub opening and its first status',()=>{
    expect(DEVICE_SYNC_HUB_MARKS).toEqual({open:'atz.sync-hub.open',ready:'atz.sync-hub.ready',measure:'atz.sync-hub.open-to-ready'});
  });
});

describe('the start flow and the storage panel',()=>{
  test('「동기화 시작」 first checks sign-in; step 2 waits for it and asks nothing of Supabase while rendering',()=>{
    const html=renderToStaticMarkup(<DeviceSyncStart language="ko" onConnected={()=>{}} onClose={()=>{}}/>);
    expect(html).toContain('data-testid="device-sync-start"');
    expect(html).toContain(deviceSyncTranslations.ko.signInChecking);
    expect(html).toContain(deviceSyncTranslations.ko.connectWaiting);
    expect(html).not.toContain('onboarding-cloud-panel');
  });
  test('the start flow uses the same readiness check as the helpdesk and the app-sync sign-in purpose',()=>{
    const start=read('src/DeviceSyncStart.tsx');
    expect(start).toContain("serviceAccountReady('supabase',setup,accounts)");
    expect(start).toContain('initialProvider="supabase" purpose="app-sync-account"');
    expect(start).toMatch(/<PlatformCliSettings[^>]*\bexpanded newcomer language=\{language\}/);
    expect(read('src/ServiceAccountOnboarding.tsx')).toContain('const ready=(id:string,rows=setup,known=accounts)=>serviceAccountReady(id,rows,known);');
  });
  test('the storage panel speaks the app language and keeps the ARIA region name the helpdesk screen test uses',()=>{
    const ko=renderToStaticMarkup(<OnboardingCloudPanel accounts={[]} onReady={()=>{}} onOpenExisting={()=>{}}/>);
    expect(ko).toContain('aria-label="아젠투지 클라우드 자동 준비"');
    expect(ko).toContain(deviceSyncTranslations.ko.heading);
    const en=renderToStaticMarkup(<OnboardingCloudPanel accounts={[]} language="en" onReady={()=>{}} onOpenExisting={()=>{}}/>);
    expect(en).toContain(deviceSyncTranslations.en.heading);
    expect(en).not.toMatch(/[\uAC00-\uD7A3]/);
  });
});

describe('helpdesk guide',()=>{
  const guide=HELPDESK_DEV_GUIDES.find(entry=>entry.id==='dev-device-sync-same-data');
  test('one public guide: 앱 설정 → 기기·동기화 → 동기화 시작 → the same Supabase account → 동기화 켜짐',()=>{
    expect(guide).toBeDefined();
    for(const part of ['「앱 설정 → 기기·동기화」','「동기화 시작」','브라우저에서 Supabase에 한 번 로그인','같은 Supabase 계정','자동으로 연결','「동기화 켜짐」'])
      expect(guide!.text).toContain(part);
    expect(deviceSyncJargon(guide!.text)).toBeNull();
    expect(deviceSyncJargon(guide!.title+guide!.question)).toBeNull();
  });
  test('questions about the same data on another Mac find it; unrelated device questions do not',()=>{
    for(const question of [guide!.question,'맥 두 대에서 같은 데이터를 쓰려면?','새 Mac을 추가했는데 프로젝트 목록 동기화는 어떻게 해요?','How do I sync the same projects on another Mac?'])
      expect([question,matchHelpdeskDevGuide(question)?.id]).toEqual([question,'dev-device-sync-same-data']);
    for(const question of ['Mac·Windows 여러 대를 함께 쓰려면?','북마크가 다른 Mac과 동기화되지 않아요','워크룸을 다른 Mac에서 이어 쓰려면?'])
      expect(matchHelpdeskDevGuide(question)?.id).not.toBe('dev-device-sync-same-data');
  });
});

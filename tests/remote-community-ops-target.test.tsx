import {describe,expect,test} from 'bun:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {COMMUNITY_OPS_NOT_ALLOWED,communityOpsTarget} from '../src/remoteCommunityOpsTarget';
import {REMOTE_COMMUNITY_OWN_MAC_NOTE,RemoteCommunityPanel,type RemoteCommunityPanelProps} from '../src/RemoteCommunityPanel';

// iPhone QA 2026-11-10 (R1, build 2726): 원격 작업 › 작업 세션 › tapping the 아젠투지2호 or 3호-회사 tab while the tabs were still
// drawn from this phone's cache (M2, src/remoteCommunityDeviceCache.ts) showed 「이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지
// 않았습니다. 다시 시도」 within 50 ms. It stayed after the live list replaced the cache (~9.5 s later) and nothing asked again; a tap
// after the list came showed the real reason. Before the cache the tabs could not exist without the OPS id, so this was unreachable.

const card=(controlId:string,extra:{kind?:'main'|'worktree';role?:'ops'|'dev'|'managed'|'unknown'}={})=>({controlId,kind:extra.kind??'main' as const,role:extra.role});

describe('which OPS project carries a community request, and whether that is known yet', () => {
  test('cached device tabs before the Mac\'s list is in: still receiving, never 「not allowed」', () => {
    // A restored connection is online with nothing loaded until the first page answers.
    expect(communityOpsTarget({projects:[],projectListReceived:false,nextPage:null})).toEqual({state:'pending'});
  });

  test('an authenticated empty catalog settles as missing', () => {
    expect(communityOpsTarget({projects:[],projectListReceived:true,nextPage:null})).toEqual({state:'missing'});
  });
  test('an exhausted read is stalled until a complete list or an OPS card is received',()=>{
    expect(communityOpsTarget({projects:[],projectListReceived:false,nextPage:null},true)).toEqual({state:'stalled'});
    expect(communityOpsTarget({projects:[],projectListReceived:true,nextPage:2},true)).toEqual({state:'stalled'});
    expect(communityOpsTarget({projects:[],projectListReceived:true,nextPage:null},true)).toEqual({state:'missing'});
    expect(communityOpsTarget({projects:[card('ops',{role:'ops'})],projectListReceived:true,nextPage:2},true)).toEqual({state:'ready',targetId:'ops'});
  });

  test('a first page without OPS while more pages are owed is still receiving — OPS can be on a later page', () => {
    expect(communityOpsTarget({projects:[card('dev-1',{role:'dev'})],projectListReceived:true,nextPage:1})).toEqual({state:'pending'});
  });

  test('the OPS main card on any page received so far is the target', () => {
    expect(communityOpsTarget({projects:[card('dev-1',{role:'dev'}),card('ops-1',{role:'ops'})],projectListReceived:true,nextPage:1}))
      .toEqual({state:'ready',targetId:'ops-1'});
    expect(communityOpsTarget({projects:[card('ops-1',{role:'ops'})],projectListReceived:true,nextPage:null})).toEqual({state:'ready',targetId:'ops-1'});
  });

  test('「not allowed」 only from the whole list without an OPS main card (an OPS worktree is not one)', () => {
    expect(communityOpsTarget({projects:[card('dev-1',{role:'dev'}),card('wt-1',{kind:'worktree',role:'ops'}),card('x')],projectListReceived:true,nextPage:null}))
      .toEqual({state:'missing'});
    expect(COMMUNITY_OPS_NOT_ALLOWED).toBe('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다.');
  });
});

describe('the phone portal waits for the list instead of refusing, then asks again', () => {
  const portal=readFileSync(join(import.meta.dir,'..','src/remote-control-portal-main.tsx'),'utf8');
  const workspace=readFileSync(join(import.meta.dir,'..','src/CommunityWorkspace.tsx'),'utf8');

  test('the OPS id and its pending state come from the helper, as strings', () => {
    expect(portal).toContain('const projectCatalogStalled=!!selectedHostId && stalledProjectHost===selectedHostId && !liveProjectsComplete;');
    expect(portal).toContain('const communityOps=communityOpsTarget(status,projectCatalogStalled);');
    expect(portal).toContain("const opsControlId=communityOps.state==='ready'?communityOps.targetId:undefined;");
    expect(portal).toContain("const communityOpsPending=communityOps.state==='pending';");
    expect(portal).not.toContain("status.projects.find(p=>p.kind==='main'&&p.role==='ops')");
  });

  test('a device tab tapped before the list holds the request and says 「받고 있습니다」; the list re-runs it', () => {
    // The regression: the refusal was put at once whenever the id was missing.
    expect(portal).not.toContain("if(!opsControlId){setCommunityProjectsError('이 기기에 아젠투지 총괄(OPS) 프로젝트가 허용되지 않았습니다.');return;}");
    expect(portal).toContain("if(communityOpsPending){communityProjectsOwed.current={hostId:selectedHostIdRef.current,device,page};setCommunityProjectsError('');setCommunityProjectsLoading(true);return;}");
    expect(portal).toContain('setCommunityProjectsLoading(false);setCommunityProjectsError(COMMUNITY_OPS_NOT_ALLOWED);return;');
    expect(portal).toContain('},[opsControlId,communityOpsPending,communityOpsStalled,workroomTransport,communityDevices]);');
    // Asked again once the list says pending no more — only for the Mac and device still shown.
    expect(portal).toContain("if(communityOpsPending){setCommunityProjectsError('');setCommunityProjectsLoading(true);return;}");
    expect(portal).toContain('if(selectedHostIdRef.current===owed.hostId&&communityDeviceRefNow.current===owed.device.ref)loadCommunityProjects(owed.device,owed.page);');
    expect(portal).toContain('},[communityOpsPending,loadCommunityProjects]);');
    // The re-run clears the error it may find (a real request starts with it), and the waiting tab shows the loading line.
    expect(portal).toContain("let pendingPage=page;\n    setCommunityProjectsError('');\n    setCommunityProjectsLoading(true);");
    expect(portal).toContain('{communityDevice&&!communityProjectsError&&communityProjectsLoading&&<span className="ai-terminal-hint" data-testid="remote-workroom-device-loading">');
    // Another Mac starts with nothing held.
    expect(portal).toContain('mentionOwed.current.clear();communityProjectsOwed.current=null;setMentionProjects({});');
  });

  test('an `@기기` row asked before the list stays 「받고 있습니다」 and is asked again when the list comes', () => {
    expect(portal).toContain('if(communityOpsPending){mentionOwed.current.set(ref,selectedHostIdRef.current);return;}');
    expect(portal).toContain('setMentionProjects(prior=>({...prior,[ref]:{error:COMMUNITY_OPS_NOT_ALLOWED}}));return;');
    expect(portal).toContain('for(const [ref,hostId] of owed)if(hostId===selectedHostIdRef.current)requestMentionProjects(ref);');
    expect(portal).toContain('},[communityOpsPending,requestMentionProjects]);');
  });

  test('a cached device\'s 업무 스레드 channel checks instead of failing, and asks once the list is in', () => {
    expect(portal).toContain('projectsPending:communityOpsPending,');
    expect(workspace).toContain('projectsPending?:boolean;');
    expect(workspace).toContain('if(channel.projectsPending)return;');
    expect(workspace).toContain('},[channel?.id,channel?.projectRevision,channel?.projectsPending,channel?.unavailable,visible,online,retry]);');
  });

  test('the 아젠투지 대화 pane receives the pending list state for the selected Mac', () => {
    expect(portal).toMatch(/<RemoteCommunityPanel\b[^<]*?opsTargetId=\{opsControlId\}\s+opsPending=\{communityOpsPending\}\s+visible=/);
  });
});

describe('the 아젠투지 대화 pane before the Mac\'s list is in', () => {
  const render=(props:Partial<RemoteCommunityPanelProps>)=>renderToStaticMarkup(createElement(RemoteCommunityPanel,{
    opsTargetId:undefined,visible:true,online:true,available:true,
    transport:async()=>{throw new Error('no request expected while rendering');},
    onDriveDevice(){},
    ...props,
  }));

  test('says it is receiving the list, not that OPS is not allowed, and keeps this Mac\'s 「작업 맡기기」', () => {
    const html=render({opsPending:true,onGiveTask(){}});
    expect(html).toContain('data-testid="remote-community-ops-pending"');
    expect(html).toContain('연결한 Mac의 프로젝트 목록을 받고 있습니다…');
    expect(html).not.toContain('remote-community-ops-missing');
    expect(html).not.toContain('허용되지 않았습니다');
    expect(html).toContain('data-testid="remote-community-open-community"');
    expect(html).toContain(REMOTE_COMMUNITY_OWN_MAC_NOTE);
  });

  test('once the whole list is in without OPS, it says so; with OPS, neither line', () => {
    expect(render({opsPending:false})).toContain('data-testid="remote-community-ops-missing"');
    const ready=render({opsTargetId:'ops-control',opsPending:false});
    expect(ready).not.toContain('remote-community-ops-pending');
    expect(ready).not.toContain('remote-community-ops-missing');
  });
  test('an incomplete failed list offers a retry and keeps the local task button',()=>{
    const html=render({opsPending:false,opsListRetry(){},onGiveTask(){}});
    expect(html).toContain('remote-community-ops-stalled');
    expect(html).toContain('다시 시도');
    expect(html).toContain('remote-community-open-community');
    expect(html).not.toContain('remote-community-ops-missing');
  });
});

import {test,expect} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ComputerUseEntryOverview,ComputerUseHelperStatus} from '../src/ComputerUsePanel';
import {computerUseEntryMain,computerUseEntryRows,computerUseStatusCurrent,COMPUTER_USE_STATUS_MAX_AGE_MS} from '../src/computerUseEntryState';
import {computerUseRemotePrepared,computerUseRemoteStateText,computerUseRemoteView} from '../src/ComputerUseScopeControls';

const now=1_800_000_000_000;
function ready(){return {success:true,native:{success:true,accessibility:true,secureInput:false},scoped:{native:{success:true,scopeProtocolVersion:2,accessibility:true,screenRecording:true,secureInput:false,standing:{since:now-1000},operations:['scope-observe','scope-capture','scope-click','scope-key','scope-type-text']},pending:[],grants:[]},access:{enabled:true,scope:{kind:'desktop'},standing:{since:now-1000}},remote:{accepting:true,allowRemote:true,nativeAuthorized:true,profileReady:true,settingsUnreadable:false,noticeShown:true}};}
const remote=(s:Record<string,any>)=>computerUseEntryRows(s,true,now).find(r=>r.id==='remote')!;

test('only a recent complete successful read can display positive readiness',()=>{
 expect(computerUseStatusCurrent('current',now,now)).toBe(true);
 expect(computerUseStatusCurrent('current',now,now+COMPUTER_USE_STATUS_MAX_AGE_MS-1)).toBe(true);
 for(const [phase,at,clock] of [['failed',now,now],['loading',null,now],['current',now,now+COMPUTER_USE_STATUS_MAX_AGE_MS],['current',now+1,now]] as const)expect(computerUseStatusCurrent(phase,at,clock)).toBe(false);
 const html=renderToStaticMarkup(React.createElement(ComputerUseEntryOverview,{rows:computerUseEntryRows(ready(),false,now),busy:false,onNext:()=>{throw Error('render never acts');}}));
 expect(html).toContain('현재 상태 확인 필요');expect(html).not.toContain('받을 준비됨');expect(html).not.toContain('범위 안에서 화면을 쓸 수 있습니다');
 expect(renderToStaticMarkup(React.createElement(ComputerUseHelperStatus,{state:ready(),nativeState:null,statusCurrent:false}))).not.toContain('도우미 연결됨');
});
test('local request readiness, standing allowance and remote readiness are separate facts',()=>{
 const state=ready(),rows=computerUseEntryRows(state,true,now);
 expect(rows.map(r=>r.id)).toEqual(['local','standing','remote','registration']);expect(rows[0]).toMatchObject({label:'켜짐',action:'scope',ready:true});expect(rows[1]).toMatchObject({label:'켜짐',action:'control'});expect(rows[2]).toMatchObject({label:'받을 준비됨',ready:true});
 expect(rows[3]).toMatchObject({label:'확인 안 됨',ready:false,action:'registration'});
 expect(computerUseRemotePrepared(computerUseRemoteView(state,now))).toBe(true);
});
test('a switched-on receiving setting cannot mask missing standing, profile or native authorization',()=>{
 const standing=ready();delete (standing.access as any).standing;standing.scoped.native.standing=null as any;
 expect(remote(standing)).toMatchObject({label:'켜짐 · 받을 준비 필요',ready:false,action:'control'});
 const profile=ready();profile.remote.profileReady=false;expect(remote(profile)).toMatchObject({ready:false,action:'refresh'});expect(remote(profile).detail).toContain('공유 총괄 폴더');
 const native=ready();native.remote.nativeAuthorized=false;expect(remote(native)).toMatchObject({ready:false,action:'registration'});
 const unknown=ready();delete (unknown.remote as any).nativeAuthorized;expect(remote(unknown)).toMatchObject({label:'수신 권한 확인 필요',ready:false});
 const unknownProfile=ready();delete (unknownProfile.remote as any).profileReady;expect(remote(unknownProfile).ready).toBe(false);
});
test('current permission failure, secure input and recovery review never appear as remote ready',()=>{
 const denied=ready();denied.scoped.native.screenRecording=false;expect(remote(denied).ready).toBe(false);
 const secure=ready();secure.scoped.native.secureInput=true;expect(remote(secure)).toMatchObject({label:'보안 입력 중',ready:false});
 const pending=ready();(pending.remote as any).receptionReview={state:'pending'};expect(remote(pending)).toMatchObject({label:'승인 대기',ready:false,action:'control'});
 const unreadable=ready();unreadable.remote.settingsUnreadable=true;expect(remote(unreadable)).toMatchObject({label:'수신 상태 확인 필요',ready:false});
 const unsupported=ready();unsupported.remote.accepting=false;delete (unsupported.remote as any).nativeAuthorized;delete (unsupported.access as any).standing;expect(remote(unsupported).detail).toContain('서명된 Mac 앱');
 const off=ready();off.remote.allowRemote=false;expect(remote(off)).toMatchObject({label:'꺼짐',action:'remote',ready:false});
});
test('after this Mac registers again the remote row points to the receiving switch and its one Control approval (S2)',()=>{
 const again=()=>{const s=ready();Object.assign(s.remote,{allowRemote:false,accepting:false,nativeAuthorized:false,restorationSupported:true,rebindable:true});return s;};
 expect(remote(again())).toMatchObject({label:'다시 켜기 필요',action:'remote',button:'수신 설정 보기',ready:false});
 expect(remote(again()).detail).toBe('이 Mac을 다시 등록해 받기가 멈췄습니다. 아래 「다른 Mac의 AI 받기」를 켜고 Control에서 한 번 인증하세요.');
 const waiting=again();(waiting.remote as any).receptionReview={state:'pending'};expect(remote(waiting)).toMatchObject({label:'승인 대기',action:'control',ready:false});
 // Only a host that can restore says so; an older host without the restoring broker never shows a rebind.
 const older=again();delete (older.remote as any).restorationSupported;expect(remote(older)).toMatchObject({label:'꺼짐',ready:false});
 expect(computerUseRemoteView(older,now)!.rebindable).toBe(false);
});
test('the remote status line distinguishes setting-on from preparation and unknown permissions',()=>{
 const state=ready();expect(computerUseRemoteStateText(computerUseRemoteView(state,now)!)).toContain('받을 준비됨');
 delete (state.remote as any).nativeAuthorized;expect(computerUseRemoteStateText(computerUseRemoteView(state,now)!)).toContain('확인 필요');
 expect(computerUseRemotePrepared(computerUseRemoteView(state,now))).toBe(false);
});
test('a paused standing allowance keeps both local and remote readiness off until its deadline',()=>{
 const state=ready();Object.assign(state.scoped.native,{standingScopes:['desktop','application'],standingPausedUntil:now+1000});
 const rows=computerUseEntryRows(state,true,now),view=computerUseRemoteView(state,now)!;
 expect(computerUseEntryMain(rows)).toMatchObject({label:'켜짐 · 자동 승인 일시 중단',ready:false});
 expect(remote(state)).toMatchObject({label:'켜짐 · 자동 승인 일시 중단',ready:false});
 expect(computerUseRemoteStateText(view)).toContain('다시 맡기기');
 expect(computerUseRemotePrepared(view)).toBe(false);
 expect(computerUseRemotePrepared(computerUseRemoteView(state,now+1000))).toBe(true);
});
test('next-step controls do not claim feature enrollment or external-app effort support',()=>{
 const html=renderToStaticMarkup(React.createElement(ComputerUseEntryOverview,{rows:computerUseEntryRows(ready(),true,now),busy:false,onNext:()=>{}}));
 expect(html).toContain('이 Mac이 등록됐는지');expect(html).toContain('등록 창 보기');expect(html).not.toContain('등록 완료');expect(html).not.toContain('에포트 변경 지원');
 for(const action of ['main','remote','registration'])expect(html).toContain('computer-use-entry-'+action);
 for(const action of ['local','standing'])expect(html).not.toContain('computer-use-entry-'+action);
});
test('one main card says whether computer use is on and where to turn it on or off (2026-11-10)',()=>{
 const main=(s:Record<string,any>|null,current=true,loading=false)=>computerUseEntryMain(computerUseEntryRows(s,current,now,loading));
 // Standing allowance on: on, nothing asked, turned off in Control.
 expect(main(ready())).toMatchObject({label:'켜짐 · 매번 묻지 않음',action:'control',button:'Control에서 끄기',ready:true,secondary:{action:'scope',button:'범위 보기'}});
 // The panel switch on without the standing allowance: on, approved each time; the next step is Control's standing allowance.
 const each=ready();delete (each.access as any).standing;each.scoped.native.standing=null as any;
 expect(main(each)).toMatchObject({label:'켜짐 · 쓸 때마다 승인',action:'control',button:'Control에서 상시 허용 켜기',ready:true});
 // Both off: off, and the button names where it is turned on.
 const off=ready();off.access={enabled:false} as any;off.scoped.native.standing=null as any;
 expect(main(off)).toMatchObject({label:'꺼짐',action:'control',button:'Control에서 켜기',ready:false,secondary:{action:'scope',button:'사용 범위 보기'}});
 expect(main(off).detail).toContain('「상시 허용 켜기…」');expect(main(off).detail).toContain('「컴퓨터 유즈」 스위치');
 // Control did not say whether the standing allowance is on: never shown as standing on.
 const unknown=ready();delete (unknown.access as any).standing;delete (unknown.scoped.native as any).standing;
 expect(main(unknown)).toMatchObject({label:'켜짐 · 상시 허용 확인 필요',action:'control',button:'Control 열기'});
 // An unsettled state is the next step itself: a stale or loading read, a waiting request, missing permissions.
 expect(main(ready(),false)).toMatchObject({label:'현재 상태 확인 필요',action:'refresh',ready:false});
 expect(main(ready(),false,true)).toMatchObject({label:'확인 중',ready:false});
 const pending=ready();pending.scoped.pending=[{approvalId:'a',expiresAt:now+60_000}] as any;
 expect(main(pending)).toMatchObject({label:'승인 대기',action:'review',button:'승인 검토 열기',ready:false});
 const denied=ready();denied.scoped.native.screenRecording=false;
 expect(main(denied)).toMatchObject({label:'권한 준비 필요',action:'control',ready:false});
 expect(computerUseEntryMain([])).toMatchObject({action:'refresh',ready:false});
 // The rendered card: one main button, and its label carries the verb.
 const html=renderToStaticMarkup(React.createElement(ComputerUseEntryOverview,{rows:computerUseEntryRows(off,true,now),busy:false,onNext:()=>{}}));
 expect(html).toContain('이 Mac에서 컴퓨터 유즈');expect(html).toContain('Control에서 켜기');expect(html).toContain('다른 Mac과 함께 쓰기');
 expect(html).not.toContain('지금 무엇을 준비하면 되나요');
});
test('the community registration card says what the sidecar read, and only from a current read (2026-11-06)',()=>{
 const card=(community:unknown,current=true)=>computerUseEntryRows({...ready(),community},current,now).find(r=>r.id==='registration')!;
 expect(card({state:'ready',otherMacs:2})).toMatchObject({title:'커뮤니티 등록',label:'등록됨 · 다른 Mac 2대',ready:true,action:'registration'});
 expect(card({state:'ready',otherMacs:2}).detail).toContain('다른 Mac 2대를 쓸 수 있습니다');
 const none=card({state:'ready',otherMacs:0});expect(none).toMatchObject({label:'등록됨 · 다른 Mac 0대',ready:true});expect(none.detail).toContain('그 Mac의 Viewer에서 등록을 요청');
 const off=card({state:'refused',code:'COMMUNITY_COMPONENT_LOCAL_OFF',message:'이 기기에서 커뮤니티 연결이 꺼졌습니다.'});
 expect(off).toMatchObject({label:'연결 꺼짐',ready:false,detail:'이 기기에서 커뮤니티 연결이 꺼졌습니다.'});
 expect(card({state:'refused',code:'COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED',message:'m'}).label).toBe('등록 안 됨');
 expect(card({state:'refused',code:'COMMUNITY_COMPONENT_FEATURE_NOT_APPROVED',message:'m'}).label).toBe('기능 승인 필요');
 expect(card({state:'unreachable',code:'COMMUNITY_ACCESS_UNAVAILABLE',message:'m'})).toMatchObject({label:'확인하지 못함',ready:false});
 // A stale or failed status read, an older host and malformed evidence never show a registration.
 for(const [community,current] of [[{state:'ready',otherMacs:2},false],[undefined,true],[{state:'unknown'},true],[{state:'ready',otherMacs:-1},true],[{state:'ready',otherMacs:'2'},true],[{state:'refused',code:'X'},true]] as const)
  expect(card(community,current)).toMatchObject({label:'확인 안 됨',ready:false});
});

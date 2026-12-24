import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {COMMUNITY_REGISTRATION_COPY,communityRegistrationEntryState} from '../src/CommunityDeviceRegistration';
import {communityControlSentences} from '../src/communityControlFailureText';
import type {ViewerHelperStatus} from '../src/useViewerHelper';

const ready=(patch:Partial<ViewerHelperStatus>={}):ViewerHelperStatus=>({supported:true,installed:true,bundled:true,running:false,updatePending:false,otherInstanceRunning:false,instanceStatusUnknown:false,...patch});
test('registration entry separates browser, checking and explicit native non-support',()=>{
  expect(communityRegistrationEntryState(false,null)).toBe('browser');
  expect(communityRegistrationEntryState(true,null)).toBe('checking');
  expect(communityRegistrationEntryState(true,ready({supported:false}))).toBe('unsupported');
  expect(communityRegistrationEntryState(true,ready({installed:false,bundled:false}))).toBe('missing');
});
test('a failed, unobserved, malformed or other-path helper never offers opening',()=>{
  expect(communityRegistrationEntryState(true,null,true)).toBe('unknown');
  expect(communityRegistrationEntryState(true,ready(),true)).toBe('unknown');
  expect(communityRegistrationEntryState(true,ready({instanceStatusUnknown:true,otherInstanceRunning:true}))).toBe('unknown');
  expect(communityRegistrationEntryState(true,ready({otherInstanceRunning:true}))).toBe('other-instance');
  for(const key of Object.keys(ready())){
    const malformed={...ready()} as Record<string,unknown>;delete malformed[key];
    expect(communityRegistrationEntryState(true,malformed as unknown as ViewerHelperStatus)).toBe('unknown');
  }
});
test('the copy carried inside the app is named, and opening stays blocked for it as for any other copy',()=>{
  expect(communityRegistrationEntryState(true,ready({otherInstanceRunning:true,embeddedInstanceRunning:true}))).toBe('embedded-instance');
  expect(communityRegistrationEntryState(true,ready({otherInstanceRunning:true,embeddedInstanceRunning:false}))).toBe('other-instance');
  expect(communityRegistrationEntryState(true,ready({embeddedInstanceRunning:true}))).toBe('available');
  expect(communityRegistrationEntryState(true,ready({otherInstanceRunning:true,embeddedInstanceRunning:true,instanceStatusUnknown:true}))).toBe('unknown');
  for(const copy of [COMMUNITY_REGISTRATION_COPY.ko,COMMUNITY_REGISTRATION_COPY.en]){
    for(const text of [copy['embedded-instance'],copy['other-instance']])expect(text).toContain('⌘Q');
    expect(copy['embedded-instance']).not.toBe(copy['other-instance']);
  }
  expect(COMMUNITY_REGISTRATION_COPY.ko['embedded-instance']).toStartWith('앱 안의 AgentsToZ Viewer 사본');
  expect(COMMUNITY_REGISTRATION_COPY.ko['other-instance']).not.toContain('다른 위치의');
});
test('a running old helper waits for the person; a stopped pending helper can use the native guarded update/open path',()=>{
  expect(communityRegistrationEntryState(true,ready({running:true,updatePending:true}))).toBe('update-waiting');
  expect(communityRegistrationEntryState(true,ready({updatePending:true}))).toBe('available');
  expect(communityRegistrationEntryState(true,ready({installed:false,bundled:true}))).toBe('available');
  expect(communityRegistrationEntryState(true,ready({running:true}))).toBe('available');
});
test('the registration entry carries the screen name the failure sentences send people to',()=>{
  // Regression (2026-11-06): the failure sentences say 「커뮤니티 기기 등록·승인」 while this entry said 「기기 등록·기능 승인」
  // and 「등록·승인 안내 열기」, so a first-time user found nothing by the name they were told.
  const screen='커뮤니티 기기 등록·승인';
  const pointing=Object.values(communityControlSentences()).flat().filter(sentence=>sentence.includes(screen));
  expect(pointing.length).toBeGreaterThan(5);
  expect(COMMUNITY_REGISTRATION_COPY.ko.title).toBe(screen);
  expect(COMMUNITY_REGISTRATION_COPY.ko.description).toContain(`「${screen}」`);
  expect(COMMUNITY_REGISTRATION_COPY.ko.next).toContain(`「${screen}…」`);
  // The button opens the Viewer and nothing else (open_viewer_helper), so it says exactly that.
  expect(COMMUNITY_REGISTRATION_COPY.ko.button).toBe('AgentsToZ Viewer 열기');
  expect(COMMUNITY_REGISTRATION_COPY.en.button).toBe('Open AgentsToZ Viewer');
  expect(COMMUNITY_REGISTRATION_COPY.en.description).toContain(`“${screen}”`);
});
test('the card sends people to the one entry button and never says device trust is chosen apart',()=>{
  // Revision 5 put device trust in the one entry request and Revision 9 (2026-11-14) made 「자세히」 start with everything ticked,
  // yet this card still said 「Mac의 기기 신뢰 항목은 별도로 선택해 승인합니다」 — a second step that no longer exists.
  const root=join(import.meta.dir,'..'),viewer=(file:string)=>readFileSync(join(root,'native/screen-control/Sources/AgentsToZViewer',file),'utf8');
  const entry='모든 기능으로 등록 요청';
  expect(viewer('ViewerCommunitySummary.swift')).toContain(`case .requestAll: return "${entry}"`);
  expect(viewer('ViewerUnifiedEnrollment.swift')).toMatch(/private\(set\) var capabilities: \[CommunityCapability\] = Self\.everything\r?\n/);
  expect(viewer('ViewerUnifiedEnrollment.swift')).toContain('static let everything = CommunityCapability.allCases');
  expect(viewer('TargetList.swift')).toContain('PresentationButton(title: "커뮤니티 기기 등록·승인…")');
  const ko=COMMUNITY_REGISTRATION_COPY.ko,en=COMMUNITY_REGISTRATION_COPY.en;
  expect(ko.next).toContain(`「${entry}」`);expect(ko.next).toContain('「자세히」');
  expect(en.next).toContain(`“${entry}”`);expect(en.next).toContain('“자세히”');
  for(const text of [ko.description,ko.next])expect(text).not.toMatch(/별도로|따로 선택|명시적으로/);
  for(const text of [en.description,en.next])expect(text).not.toMatch(/explicitly|separately select|select and approve/i);
  expect(ko.description).toContain('기기 신뢰');expect(en.description).toContain('device trust');
});

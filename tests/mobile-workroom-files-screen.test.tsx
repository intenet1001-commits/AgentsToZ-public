import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MOBILE_FILES_SCREEN_REGISTERED,RemoteWorkroomFilesPanel} from '../src/RemoteWorkroomFilesPanel';
import {SCREEN_WORKROOM_SCOPE_FEATURES} from '../src/screenWorkroomScope';

// iPhone 13, TestFlight 4187 (2026-12-12): a Mac opened by its Screen registration answered 파일·변경 with
// 「Mac에서 … 권한을 허용하세요」, but a Screen-registered device is never offered the per-project files grant.
test('a Screen-registered Mac: files·changes says it is not offered there, asks nothing and reads nothing',()=>{
  expect(SCREEN_WORKROOM_SCOPE_FEATURES).not.toContain('files.read');
  const requests:unknown[]=[];
  const html=renderToStaticMarkup(<RemoteWorkroomFilesPanel targetId="target-1" label="AgentsToZ-OPS" availability="screen" online={true}
    transport={async request=>{requests.push(request);throw Error('must not be asked');}}/>);
  expect(html).toContain(MOBILE_FILES_SCREEN_REGISTERED);
  expect(html).not.toContain('권한을 허용하세요');
  expect(html).not.toContain('업데이트하면');
  for(const label of ['파일','변경'])expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${label}</button>`));
  expect(requests).toEqual([]);
});

test('the portal marks a Screen-registered connection, and only it, as `screen` for files·changes',()=>{
  const portal=readFileSync(new URL('../src/remote-control-portal-main.tsx',import.meta.url),'utf8');
  expect(portal).toContain("const mobileFiles=selectedScreenDirect?'screen' as const:filesAvailability==='update-required'?'unsupported':filesAvailability;");
});

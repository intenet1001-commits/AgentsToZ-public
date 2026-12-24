import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {screenBoundCommunityWorkroomText} from '../src/remoteControlScreenText';
import {SCREEN_BOUND_FORWARD_REFUSED} from '../src/remoteControlInternetAgent';

// iPhone 13, TestFlight 4187 (2026-12-12): on a Mac opened by its Screen registration, choosing 「아젠투지3호-회사」 opened a
// panel the Mac refuses to forward to, shown as a red error with VOC buttons.
test('a community Mac chosen over a Screen registration: a calm note with the ways that work, never the refusal',()=>{
  const said=screenBoundCommunityWorkroomText('아젠투지3호-회사',true);
  expect(said).toBe('화면 등록 연결로는 아젠투지3호-회사의 워크룸을 열 수 없습니다. 아젠투지3호-회사에서 허용한 기능은 「＋ 커뮤니티 Mac · Face ID」에서 쓸 수 있고, 아젠투지3호-회사의 워크룸은 그 Mac을 이 iPhone에 직접 연결하면 열립니다.');
  // A browser without the native sheet does not point at a button it does not have.
  expect(screenBoundCommunityWorkroomText('2호',false)).not.toContain('Face ID');
  expect(said).not.toBe(SCREEN_BOUND_FORWARD_REFUSED);
});

test('the portal neither loads nor opens a community Mac\'s panel over a Screen registration',()=>{
  const portal=readFileSync(new URL('../src/remote-control-portal-main.tsx',import.meta.url),'utf8');
  expect(portal).toContain('if(next&&!selectedScreenDirect)loadCommunityProjects(next,0);');
  const note=portal.indexOf('if(communityDevice&&selectedScreenDirect)return <>{deviceSwitch}<p className="ai-terminal-hint" role="status" data-testid="remote-workroom-device-screen-bound">');
  const panel=portal.indexOf("if(communityDevice)return <AiTerminalPanel key={'community:'+communityDevice.ref}");
  expect(note).toBeGreaterThan(0);expect(panel).toBeGreaterThan(note);
});

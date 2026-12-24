import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REMOTE_COMMUNITY_OWN_MAC_NOTE, REMOTE_COMMUNITY_READ_ONLY_NOTE, REMOTE_ROOMS_TITLE, RemoteCommunityPanel, type RemoteCommunityPanelProps } from '../src/RemoteCommunityPanel';

// Production audit 2026-10-16: the community pane said 「Mac 앱 업데이트 필요」 whenever the Mac's features were merely
// unknown — no Mac paired, the capability probe not answered yet, a closed session — and 「확인하고 있습니다…」 forever
// for a Mac that was not online. And after sending it promised an AI would receive what was only left in the room.
const render = (props: Partial<RemoteCommunityPanelProps>) => renderToStaticMarkup(createElement(RemoteCommunityPanel, {
  opsTargetId: 'ops-control', visible: true, online: true, available: true,
  transport: async () => { throw new Error('no request expected while rendering'); },
  onDriveDevice() {},
  ...props,
}));

describe('the community pane says what it knows', () => {
  test('no Mac connected: connect first — never 「update the Mac」', () => {
    for (const available of [null, false, true] as const) {
      const html = render({ online: false, available });
      expect(html).toContain('data-testid="remote-community-offline"');
      expect(html).not.toContain('remote-community-update-required');
      expect(html).not.toContain('확인하고 있습니다');
    }
  });

  test('connected, features not known yet: checking, not 「update required」', () => {
    const html = render({ online: true, available: null });
    expect(html).toContain('data-testid="remote-community-checking"');
    expect(html).not.toContain('업데이트');
  });

  test('a Mac that answered without the feature is the one that needs updating', () => {
    expect(render({ online: true, available: false })).toContain('data-testid="remote-community-update-required"');
    expect(render({ online: true, available: true })).toContain('data-testid="remote-community"');
  });

  // 2026-11-08, same decision as the Mac 전체방: a line left in the room reached no AI and only the same person on
  // another device, so the phone has no chat line either. The pane says where work is given instead. Its one field is the
  // Mac's 「모든 OPS에 묻기」 (2026-11-09, tests/remote-community-asks.test.ts) — never `community.send`.
  test('no chat line: the room is for reading, and work is given with 「작업 맡기기」', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'src/RemoteCommunityPanel.tsx'), 'utf8');
    for (const gone of ['remote-community-draft', 'remote-community-send', "'community.send'"]) expect(source).not.toContain(gone);
    expect(source.match(/<textarea/g)).toHaveLength(1);
    expect(source).toContain('<textarea className="remote-community-ask-draft" data-testid="remote-community-ask-draft"');
    expect(REMOTE_COMMUNITY_READ_ONLY_NOTE).toContain('「작업 맡기기」');
    expect(REMOTE_COMMUNITY_READ_ONLY_NOTE).not.toMatch(/AI가 받습니다|총괄 AI|「커뮤니티」/);
    expect(source).toContain('data-testid="remote-community-open-community" onClick={()=>onGiveTask(null)}');
  });
});

// Phone audit 2026-11-08: the phone had 「커뮤니티」 and 「아젠투지 단톡방」 side by side for what the Mac calls one
// 「아젠투지 대화」, and a device room offered a chat line nobody could write in (「아직 이 기기와 주고받은 말이 없습니다」).
describe('one 「아젠투지 대화」, named as on the Mac', () => {
  const portal = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  const source = readFileSync(join(import.meta.dir, '..', 'src/RemoteCommunityPanel.tsx'), 'utf8');
  const macWindow = readFileSync(join(import.meta.dir, '..', 'src/AgentsToZRoomsApp.tsx'), 'utf8');

  test('the title is the Mac window\'s, in every state of the pane', () => {
    expect(macWindow).toContain(`<h1>${REMOTE_ROOMS_TITLE}</h1>`);
    for (const props of [{ online: false }, { online: true, available: null }, { online: true, available: false }, { opsTargetId: undefined }, {}] as Partial<RemoteCommunityPanelProps>[]) {
      const html = render(props);
      expect(html).toContain(`${REMOTE_ROOMS_TITLE}</h2>`);
      expect(html).not.toContain('단톡방');
    }
  });

  test('one pane button and one pane: no 「커뮤니티」 or 「아젠투지 단톡방」 toggle beside it', () => {
    expect(portal).toContain('data-testid="remote-rooms-toggle"');
    expect(portal).not.toContain('remote-groupchat-toggle');
    expect(portal).not.toContain('data-testid="remote-community-toggle"');
    expect(portal).not.toContain("remotePane==='groupchat'");
    expect(portal).not.toMatch(/>커뮤니티<\/button>|>아젠투지 단톡방<\/button>|>커뮤니티 · 업무 스레드<\/button>/);
  });

  test('a device room leads with 「<기기>에 작업 맡기기」, opening that device\'s channel; no empty chat line', () => {
    expect(source).toContain('data-testid="remote-community-room-task" onClick={()=>onGiveTask(room.device)}');
    expect(source).toContain('{communityDeviceShortName(room.name)}에게 작업 맡기기');
    expect(source).not.toContain('아직 이 기기와 주고받은 말이 없습니다');
    expect(source).not.toMatch(/맨 앞에 「@\$\{room\.name\}」/);
    expect(portal).toContain("onGiveTask={device=>setRoomsTask({channel:device?.ref??selectedHostId??'unconnected',nonce:++roomsTaskNonce.current})}");
    expect(portal).toContain('focus={roomsTask??undefined}');
  });
});

// Review 2026-11-09: the old 「커뮤니티」 pane always held the connected Mac's own channel (no OPS or community needed). Once
// it became the rooms' 「작업 맡기기」, a Mac without an OPS scope or outside the community left the phone no way in.
describe('the connected Mac\'s own 「작업 맡기기」 stays without OPS or the community', () => {
  const source = readFileSync(join(import.meta.dir, '..', 'src/RemoteCommunityPanel.tsx'), 'utf8');
  test('no OPS scope: the pane still offers 「작업 맡기기」 for this Mac', () => {
    const html = render({ opsTargetId: undefined, onGiveTask() {} });
    expect(html).toContain('data-testid="remote-community-ops-missing"');
    expect(html).toContain('data-testid="remote-community-open-community"');
    expect(html).toContain(REMOTE_COMMUNITY_OWN_MAC_NOTE);
    // Without the handler (no task screen to open) there is no button.
    expect(render({ opsTargetId: undefined })).not.toContain('remote-community-open-community');
  });
  test('outside the community: the same entry once the Mac has said so (the browser case is remote-copy-states rooms-own-mac)', () => {
    expect(source).toContain('{state!==null&&!inside&&ownMacTask}');
    expect(source).toContain('data-testid="remote-community-open-community" onClick={()=>onGiveTask(null)}');
    expect(REMOTE_COMMUNITY_OWN_MAC_NOTE).toContain('「작업 맡기기」');
  });
});

// The phone's 「작업 맡기기」 opens CommunityWorkspace on the room's device; the Mac's hub (no focus, no heading) is unchanged.
describe('CommunityWorkspace focus and heading (phone only)', () => {
  const { CommunityWorkspace } = require('../src/CommunityWorkspace') as typeof import('../src/CommunityWorkspace');
  const channel = (id: string, label: string) => ({ id, label, projects: async () => [], transport: async () => { throw new Error('no request'); } }) as never;
  const channels = [channel('host-1', '테스트 Mac'), channel('0123456789abcdef', '아젠투지3호')];
  const pressed = (html: string) => [...html.matchAll(/aria-label="# ([^"]+)" aria-pressed="true"/g)].map(match => match[1]);
  test('without focus the first channel is chosen and the 「커뮤니티」 header stays (the Mac)', () => {
    const html = renderToStaticMarkup(createElement(CommunityWorkspace, { channels, online: false, onOpenWorkroom() {} }));
    expect(pressed(html)).toEqual(['테스트 Mac']);
    expect(html).toContain('<h2>커뮤니티</h2>');
  });
  test('focus picks the room\'s device and a heading replaces the header', () => {
    const html = renderToStaticMarkup(createElement(CommunityWorkspace, { channels, online: false, onOpenWorkroom() {},
      focus: { channel: '0123456789abcdef', nonce: 1 }, heading: createElement('header', null, createElement('h2', null, '작업 맡기기')) }));
    expect(pressed(html)).toEqual(['아젠투지3호']);
    expect(html).toContain('<h2>작업 맡기기</h2>');
    expect(html).not.toContain('<h2>커뮤니티</h2>');
  });
});

/**
 * 「작업」 / 「이 프로젝트에서 작업」 on a synced project row (phone audit 2026-11-08, finding 4): it switched to 원격 작업 and
 * said 「…작업 기기와 해당 프로젝트를 선택하세요」 — a dead end for what the button promised. Now one match opens that
 * project's 워크룸 on its Mac, and anything else says exactly what to do next with the list filtered to the name.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {remoteWorkTarget, screenWorkroomCardTitle, type RemoteWorkHost} from '../src/remoteControlScreenText';

const project = (controlId: string, name: string, over: {alias?: string | null; kind?: string} = {}) => ({controlId, name, alias: null, kind: 'main', ...over});
const host = (hostId: string, projects: RemoteWorkHost['projects'], over: Partial<RemoteWorkHost> = {}): RemoteWorkHost => ({hostId, online: true, complete: true, projects, ...over});

test('one match opens that project on its Mac, whichever Mac is selected', () => {
  expect(remoteWorkTarget('blog', [host('a', [project('c1', 'shop')]), host('b', [project('c2', 'blog')])]))
    .toEqual({kind: 'open', hostId: 'b', controlId: 'c2'});
});

test('names match as people read them: case, spacing and the AI alias', () => {
  expect(remoteWorkTarget(' Blog ', [host('a', [project('c1', 'blog')])])).toMatchObject({kind: 'open', controlId: 'c1'});
  expect(remoteWorkTarget('블로그', [host('a', [project('c1', 'blog', {alias: '블로그'})])])).toMatchObject({kind: 'open', controlId: 'c1'});
});

test('the main checkout wins over a worktree of the same name', () => {
  expect(remoteWorkTarget('blog', [host('a', [project('w1', 'blog', {kind: 'worktree'}), project('c1', 'blog')])]))
    .toEqual({kind: 'open', hostId: 'a', controlId: 'c1'});
});

test('several matches: the list on that Mac, filtered to the name, and what to tap', () => {
  const one = remoteWorkTarget('blog', [host('a', [project('c1', 'blog'), project('c2', 'Blog')])]);
  expect(one).toMatchObject({kind: 'list', hostId: 'a', query: 'blog'});
  expect(one.kind === 'list' && one.text).toContain('「워크룸에서 작업」');
  const two = remoteWorkTarget('blog', [host('a', [project('c1', 'blog')]), host('b', [project('c2', 'blog')])]);
  expect(two).toMatchObject({kind: 'list', hostId: null});
  expect(two.kind === 'list' && two.text).toContain('Mac 2대');
});

test('not found: a Mac still sending its list is named, with the button that loads the rest', () => {
  const partial = remoteWorkTarget('blog', [host('a', [project('c1', 'shop')]), host('b', [], {complete: false})]);
  expect(partial).toMatchObject({kind: 'list', hostId: 'b', query: 'blog'});
  expect(partial.kind === 'list' && partial.text).toContain('「전체 불러와서 필터링」');
  const none = remoteWorkTarget('blog', [host('a', [project('c1', 'shop')])]);
  expect(none.kind === 'list' && none.text).toContain('그 프로젝트가 있는 Mac을 연결하세요');
});

test('no Mac to work on: say so, never 「다시 고르세요」', () => {
  expect(remoteWorkTarget('blog', [])).toMatchObject({kind: 'no-mac'});
  expect(remoteWorkTarget('blog', [host('a', [project('c1', 'blog')], {online: false})])).toMatchObject({kind: 'no-mac'});
  // An offline Mac's last list is not used to open anything.
  expect(remoteWorkTarget('blog', [host('a', [project('c1', 'blog')], {online: false}), host('b', [])])).toMatchObject({kind: 'list'});
});

// iPhone 13, 2026-12-08 (N2): registered with a Mac for Screen (워크룸 showed 「화면 제어로 등록된 … — 워크룸 열기」), 「작업」
// still said 「연결한 Mac이 없습니다. 홈에서 Mac의 QR을 스캔해…」 — a QR that phone does not need.
test('a Screen-registered Mac and no connection: 워크룸 and its Face ID button, never a QR', () => {
  const one = remoteWorkTarget('blog', [], [{name: '아젠투지 1호'}]);
  expect(one.kind).toBe('screen-mac');
  const text = one.kind === 'screen-mac' ? one.text : '';
  // It names the button as the card draws it, the check it asks for (either biometric: the page cannot tell which), and what to press after.
  expect(text).toContain(`「${screenWorkroomCardTitle('아젠투지 1호')}」`);
  expect(text).toContain('Face ID 또는 Touch ID');
  expect(text).toContain('「blog」의 「작업」을 다시 누르세요');
  expect(text).toContain('QR 없이');
  expect(text).not.toContain('스캔');
  const two = remoteWorkTarget('blog', [], [{name: '1호'}, {name: '3호'}]);
  expect(two.kind === 'screen-mac' && two.text).toContain('Mac 2대');
  expect(two.kind === 'screen-mac' && two.text).not.toContain('스캔');
  // A connected Mac is used as before, and a paired Mac that is only offline is not replaced by the Screen route
  // (the 워크룸 guide does not draw the card then).
  expect(remoteWorkTarget('blog', [host('a', [project('c1', 'blog')])], [{name: '1호'}])).toEqual({kind: 'open', hostId: 'a', controlId: 'c1'});
  expect(remoteWorkTarget('blog', [host('a', [project('c1', 'blog')], {online: false})], [{name: '1호'}])).toMatchObject({kind: 'no-mac'});
  // No Screen registration listed: the QR sentence is still the next step.
  const none = remoteWorkTarget('blog', [], []);
  expect(none.kind === 'no-mac' && none.text).toContain('QR을 스캔해');

  const portal = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  const start = portal.indexOf('const openRemoteWork=');
  const body = portal.slice(start, portal.indexOf('const [workspaceRootFilter', start));
  // The listed Macs are passed only while the guide shows their cards; the page goes to 워크룸 and says the text.
  expect(body).toContain("vaultRead==='complete'&&!hasDirectConnection?screenMacs:[]");
  expect(body).toContain("if(target.kind==='screen-mac'){setRemotePane('workroom');navigateWorkspace('workroom');setNotice(target.text);return;}");
  // Face ID stays with the person: 「작업」 never calls the native open.
  expect(body).not.toContain('openScreenWorkroom');
});

test('the portal routes 「작업」 through the lookup, not the old dead-end notice', () => {
  const portal = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  expect(portal).not.toContain('에서 작업하려면 작업 기기와 해당 프로젝트를 선택하세요.');
  expect(portal).toContain('onRemoteWork={openRemoteWork}');
  expect(portal).toContain('remoteWorkTarget(project.name,');
});

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workroomConnectionInfoDesc, workroomMoreSummary } from '../src/remoteControlScreenText';

// Phone wave 2 (HT-03, 2026-12-07, iPhone 13 Pro Max, no Mac linked): 워크룸's 「더보기」 promised 「대화 기록 · 업무 스레드 · …
// 파일·변경」 that were not inside, and 「연결 정보」 promised the Mac's status, refresh and another-Mac scan it did not have.
// The summary and the description name what the fold holds in that state; the same conditions draw the items.
test('the summary names only the items the fold draws, in their order', () => {
  expect(workroomMoreSummary({ history: true, threads: true, files: true, connection: true }))
    .toBe('대화 기록 · 업무 스레드 · 아젠투지 대화 · 파일·변경 · 연결 정보 · 설정');
  expect(workroomMoreSummary({ history: false, threads: false, files: false, connection: true })).toBe('아젠투지 대화 · 연결 정보 · 설정');
  expect(workroomMoreSummary({ history: true, threads: false, files: false, connection: false })).toBe('대화 기록 · 아젠투지 대화 · 설정');
});

test('연결 정보 says what it holds without a direct Mac', () => {
  expect(workroomConnectionInfoDesc(true)).toBe('연결 정보 — 이 Mac의 응답 상태와 새로고침, 다른 Mac 연결, 보안 안내');
  expect(workroomConnectionInfoDesc(false)).toBe('연결 정보 — 연결 복원과 보안 안내');
});

test('the Workroom fold uses them, with the conditions that draw each item, and a tappable 연결 정보 row', () => {
  const main = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  // 대화 기록 is promised only where RemoteWorkroomHistoryPanel draws something: `available` (the Mac's history feature) and its
  // `visible` (워크룸 tab and pane, the Mac online, not loading every project) — review 2026-12-07. The slot itself stays while
  // this Mac's Workroom is open, so the panel is moved, not remounted; it is hidden while the panel draws nothing.
  expect(main).toContain("const moreHistorySlot=directWorkroomOpen&&!communityDevice;");
  expect(main).toContain("const moreHistoryShown=moreHistorySlot&&historyAvailable&&workspaceTab==='workroom'&&remotePane==='workroom'&&status.state==='online'&&!loadingAll;");
  expect(main).toContain("const visible=workspaceTab==='workroom'&&remotePane==='workroom'&&status.state==='online';");
  expect(main).toContain('<RemoteWorkroomHistoryPanel available={historyAvailable} detail={!!status.supportedFeatures?.includes(WORKROOM_RESTART_REMOTE_FEATURE)} visible={visible&&!loadingAll}');
  const panel = readFileSync(join(import.meta.dir, '..', 'src/RemoteWorkroomHistoryPanel.tsx'), 'utf8');
  expect(panel).toContain('if (!available || !visible) return null;');
  expect(main).toContain("const moreFilesShown=directWorkroomOpen&&!communityDevice&&sessionFullscreen&&status.state==='online';");
  expect(main).toContain('<span className="workspace-more-summary">{workroomMoreSummary({history:moreHistoryShown,threads:!!threadsEntry,files:moreFilesShown,connection:sessionFullscreen&&!liveProjectsTab})}</span>');
  expect(main).toContain('<p className="workspace-more-desc">{workroomConnectionInfoDesc(hasDirectConnection)}</p>');
  expect(main).not.toContain('대화 기록 · 업무 스레드 · 아젠투지 대화 · 파일·변경 · 연결 정보 · 설정</span>');
  // The history slot is drawn only where it can be filled.
  expect(main).toContain('{remotePane===\'workroom\'&&moreHistorySlot&&<div ref={setHistorySlot} className="workspace-more-item workspace-more-history-slot" data-testid="remote-workroom-more-history" hidden={!moreHistoryShown} />}');
  expect(main).toContain('<summary><ShieldCheck aria-hidden="true" />연결 정보<ChevronDown className="workspace-connection-chevron" aria-hidden="true" /></summary>');
  const css = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal.css'), 'utf8');
  expect(css).toContain('.workspace-connection-details summary { min-height:44px; display:flex; align-items:center; gap:8px; font-size:14px; color:var(--ink-2); cursor:pointer; list-style:none; }');
});

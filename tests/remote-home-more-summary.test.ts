import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { remoteHomeMoreSummary, remoteWeeklyUsageCardMayShow } from '../src/RemoteWeeklyUsageCard';
import { homePromptsNote, phoneHomeStatus } from '../src/remoteControlScreenText';

// TestFlight 3921 HT-04: without a Mac, Home's 「더 보기」 promised 「이 Mac의 주간 잔여」 and showed only the prompt chips — the
// weekly card renders nothing without a host. The summary names what the fold actually holds.
test('the summary names the weekly card only when it can be drawn', () => {
  expect(remoteHomeMoreSummary({ available: true, host: 'host-1', controlId: 'ctl-1' })).toBe('이 Mac의 주간 잔여 · 자주 쓰는 프롬프트');
  expect(remoteHomeMoreSummary({ available: true, host: '', controlId: 'ctl-1' })).toBe('자주 쓰는 프롬프트');
  expect(remoteHomeMoreSummary({ available: false, host: 'host-1', controlId: 'ctl-1' })).toBe('자주 쓰는 프롬프트');
  // No project to ask through: the card's reader points nowhere and draws nothing (HT-04 review).
  expect(remoteHomeMoreSummary({ available: true, host: 'host-1', controlId: '' })).toBe('자주 쓰는 프롬프트');
});

test('the card and the summary share one condition', () => {
  expect(remoteWeeklyUsageCardMayShow({ available: true, host: 'host-1', controlId: 'ctl-1' })).toBe(true);
  expect(remoteWeeklyUsageCardMayShow({ available: true, host: 'host-1', controlId: '' })).toBe(false);
  const card = readFileSync(join(import.meta.dir, '..', 'src/RemoteWeeklyUsageCard.tsx'), 'utf8');
  expect(card).toContain('if (!remoteWeeklyUsageCardMayShow({available, host, controlId}) || state.host !== host) return null;');
});

test('Home uses it instead of a fixed literal', () => {
  const main = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  expect(main).toContain('<span className="workspace-more-summary">{remoteHomeMoreSummary({available: status.supportedFeatures?.includes(MOBILE_WORKSPACE_FEATURE)??false, host: selectedHostId??\'\', controlId: status.projects[0]?.controlId??\'\'}, !homePrompts)}</span>');
  expect(main).not.toContain('<span className="workspace-more-summary">이 Mac의 주간 잔여 · 자주 쓰는 프롬프트</span>');
});

// Build 4048 audit, D15: the prompt chips are drawn only for a confirmed member, but the fold always promised them. Signed
// out (or on a Mac opened through its Screen registration without the member sign-in) it opened onto nothing.
test('without the member sign-in the summary does not promise the prompt chips', () => {
  const card = { available: true, host: 'host-1', controlId: 'ctl-1' };
  expect(remoteHomeMoreSummary(card, false)).toBe('이 Mac의 주간 잔여');
  expect(remoteHomeMoreSummary({ ...card, host: '' }, false)).toBe('자주 쓰는 프롬프트 · 로그인 필요');
  // Signed in (the default): unchanged.
  expect(remoteHomeMoreSummary(card, true)).toBe('이 Mac의 주간 잔여 · 자주 쓰는 프롬프트');
  expect(remoteHomeMoreSummary({ ...card, host: '' }, true)).toBe('자주 쓰는 프롬프트');
});

test('the fold says why the chips are missing, in the states where the status line names the next step', () => {
  expect(homePromptsNote('signed-in')).toBeNull();
  // Still checking: nothing is known yet, so nothing is claimed.
  expect(homePromptsNote('checking')).toBeNull();
  const base = { waiting: false, macs: 0, phoneOnline: true, relayUnreachable: false, state: 'idle' as const, macSilent: false, hostName: null };
  for (const auth of ['signed-out', 'denied', 'verification-error', 'unavailable'] as const) {
    const note = homePromptsNote(auth)!;
    expect(note).toContain('자주 쓰는 프롬프트');
    // Home's status line, right above the fold, holds the one next step for exactly these states.
    expect(phoneHomeStatus({ ...base, auth }).action?.kind).toBe('workroom');
    // A missing sign-in tells the phone nothing about the Mac or the network.
    expect(note).not.toMatch(/Mac|네트워크|인터넷/);
  }
  expect(homePromptsNote('signed-out')).toBe('자주 쓰는 프롬프트는 로그인하면 볼 수 있습니다.');
});

test('Home draws that line inside the fold, under the same condition as the chips', () => {
  const main = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  // The chips' portal and the note read the same two facts: a login server and a confirmed sign-in.
  expect(main).toContain("{supabase && authState === 'signed-in' && guideHost && createPortal(<SharedPromptGuideBar key={email} client={supabase}/>, guideHost)}");
  expect(main).toContain("const homePrompts=homePromptsNote(supabase?authState:'unavailable');");
  const fold = main.split('<div id="remote-home-more-content"')[1]!.split('</section>')[0]!;
  expect(fold).toContain('<div ref={setHomeMoreSlot} className="workspace-prompt-guides-slot" />');
  expect(fold).toContain('{homePrompts&&<p className="remote-resume-note" data-testid="remote-home-more-prompts-note">{homePrompts}</p>}');
  // One way to each place on Home (tests/remote-portal-home.test.ts): the fold adds no second button to 원격 작업.
  expect(fold).not.toContain('navigateWorkspace(');
});

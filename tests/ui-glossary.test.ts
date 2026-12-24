import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// docs/ui-glossary.md is the rule; this test keeps the source honest.
// fileURLToPath, not .pathname: on Windows a file URL's pathname keeps a leading
// slash before the drive letter ("/D:/..."), and every read then fails ENOENT.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const read = (path: string) => readFileSync(join(SRC, path), 'utf8');

function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [relative(SRC, full)] : [];
  });
}

// Applied DB definitions are copies of migrations; they change with a migration.
const SQL_COPY = /(^|\/)(schemaSql|[A-Za-z]+Sql)\.ts$/;
const HANGUL = /[가-힣]/;

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
}

/** Runs of literal text (between quotes, JSX tags or braces) that contain a word. */
function visibleSegmentsWith(text: string, word: RegExp): string[] {
  return stripComments(text).split('\n').flatMap(line =>
    (line.match(/[^"'`<>{}()]+/g) ?? []).filter(segment => word.test(segment) && HANGUL.test(segment)),
  );
}

describe('UI glossary', () => {
  // 한 기능을 버튼에서는 「새 터미널」, 목록에서는 「작업 세션」이라 불러서 처음 쓰는 사람이 서로 다른
  // 기능으로 읽었다(VOC 2026-10-05). 시작하는 **버튼 이름**은 「작업」을 쓴다. CLI가 그려지는 화면
  // 영역을 가리키는 말(「하단 터미널 펼치기」·「터미널이 종료되었습니다」)은 그대로 둔다.
  test('a button that starts work is named 작업, not 새 터미널', () => {
    const buttonish = /새 터미널/;
    const offenders = ['AiTerminalPanel.tsx', 'remoteControlMobilePage.ts', 'WorkroomPopoutApp.tsx', 'WorkroomDeviceSwitch.tsx']
      .flatMap(file => visibleSegmentsWith(read(file), buttonish).map(segment => `${file}: ${segment.trim()}`))
      // 설명문에서 「새 터미널을 여세요」처럼 동작을 서술하는 문장은 버튼 이름이 아니다.
      .filter(line => !/여세요|열 수 있습니다|연 뒤/.test(line));
    expect(offenders).toEqual([]);
  });

  // M4 review 2026-12-05: the 「+ 워크트리」 popover, its sidebar button and the worktree row's AI buttons said 「새 세션」,
  // 「AI 세션 시작」 and 「…세션을 엽니다」. Starting is 「작업」; a running one is 「작업 세션」.
  test('the project-list starts name 작업, and a running one 작업 세션', () => {
    const banned = /새 세션|(?<!작업 )세션 시작|(?<!작업 )세션을 (엽니다|여는)|AI 세션/;
    const offenders = ['ProjectQuickWorktreeStart.tsx', 'workroomQuickBranch.ts', 'ProjectLaunchActions.tsx', 'ProjectActivityLine.tsx']
      .flatMap(file => visibleSegmentsWith(read(file), banned).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    expect(read('ProjectQuickWorktreeStart.tsx')).toContain('<span>새 워크트리에서 작업</span>');
    const app = read('App.tsx');
    expect(app).toContain('aria-label={`${item.name} 새 워크트리에서 작업 시작`}');
    expect(app).toContain("title={`새 워크트리를 만들고 워크룸에서 작업을 엽니다 (${attentionJumpMac ? '⌘N' : 'Ctrl+N'})`}");
    const jump = app.slice(app.indexOf('data-testid="workroom-attention-jump"'));
    expect(visibleSegmentsWith(jump.slice(0, jump.indexOf('</button>')), banned)).toEqual([]);
  });

  // 공통기억은 장기기억(memoryId)에 연결한다. 연결 대상·원본을 「프로젝트」라 부르면 워크트리마다 다른 대상처럼 읽힌다.
  test('common memory links and sources are named 장기기억, not 프로젝트', () => {
    const banned = /연결할 프로젝트|원본 프로젝트|등록 프로젝트를 조회|프로젝트 연결을 조회|프로젝트 선택 변경|프로젝트 이름 검색/;
    const offenders = ['MetaCommonMemoryPanel.tsx', 'CommonMemoryPanel.tsx']
      .flatMap(file => visibleSegmentsWith(read(file), banned).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
  });

  test('기기, not 단말, everywhere in the app source', () => {
    const offenders = sourceFiles()
      .filter(file => !SQL_COPY.test(file))
      .flatMap(file => read(file).split('\n').map((line, index) => ({ file, line, index })))
      // A device *name* typed by the user is transliterated for Telegram usernames.
      .filter(({ line }) => line.includes('단말') && !line.includes("replaceAll('단말'"))
      .map(({ file, index }) => `${file}:${index + 1}`);
    expect(offenders).toEqual([]);
  });

  // 2026-11-28: 「기기 간 대화」 (the community entry) and 「아젠투지 대화」 (the rooms) read as one thing, and 「아젠투지 음성 창」
  // and 「아젠투지 호출 열기」 opened the same window at two sizes. The entry is 「커뮤니티 입장·승인」, the large window 「호출 설정」.
  test('the community entry and the large call window keep their one name each', () => {
    const offenders = sourceFiles()
      .filter(file => !SQL_COPY.test(file))
      .flatMap(file => visibleSegmentsWith(read(file), /기기 간 대화|아젠투지 음성 창/).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    const app = read('App.tsx');
    expect(app).toContain('커뮤니티 입장·승인{dialogueApprovals>0');
    expect(app).toMatch(/data-testid="ops-voice-settings-open"[^\n]*>호출 설정<\/button>/);
    expect(read('agentDialogueHost.ts')).toContain('→ 「커뮤니티 입장·승인」 창 맨 위 「승인 대기」');
  });

  // 2026-11-28 P0: one word for handing work to another device, and one name for the profile the 총괄 answers with.
  // AI-facing guidance (opsRequestHost, ceoRole) and the MCP tool keep their names; only what a person reads changes.
  test('handing work over is 작업 맡기기 and the profile is 선임 프로필', () => {
    const offenders = sourceFiles()
      .filter(file => !SQL_COPY.test(file) && !/^(opsRequestHost|ceoRole|agentstozUseControl)\.ts$/.test(file.split('/').pop() ?? ''))
      .flatMap(file => visibleSegmentsWith(read(file), /작업 보내기|CEO 프로필/).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    expect(read('AgentsToZRoomsApp.tsx')).toContain('sendLabel="작업 맡기기"');
    expect(read('agentstozRooms.ts')).toContain('badge:`${platformName(device.platform)} · 작업은 아직 못 받음`');
  });

  // The home-screen manifest is shown by the browser's install prompt; it is a static file outside src/.
  test('the portal manifest and the remote page say 기기, not 단말', () => {
    for (const file of ['../public/site.webmanifest', '../remote/index.html']) {
      expect(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8'), file).not.toContain('단말');
    }
    expect(JSON.parse(readFileSync(fileURLToPath(new URL('../public/site.webmanifest', import.meta.url)), 'utf8')).description)
      .toBe('프로젝트·북마크·장기기억·기기 동기화 워크스페이스');
  });

  test('워크룸, not Workroom, in Korean UI copy', () => {
    const offenders = sourceFiles()
      .filter(file => file.endsWith('.tsx') || file === 'controlProfileSurface.ts')
      .flatMap(file => visibleSegmentsWith(read(file), /(?<![A-Za-z])Workroom(?![A-Za-z])/).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
  });

  test('아젠투지 names the OPS profile, voice and call surfaces', () => {
    const voice = read('VoiceSessionPanel.tsx');
    const profile = read('ControlProfilePanel.tsx');
    const app = read('App.tsx');
    expect(voice).not.toContain("'OPS 음성'");
    expect(voice).not.toContain('총괄과 프로젝트 담당자');
    expect(voice).toContain('아젠투지 호출');
    expect(profile).not.toContain('AgentsToZ OPS · 운영 프로필');
    expect(profile).toContain('아젠투지 설정');
    expect(app).not.toContain('>AgentsToZ OPS · 운영 프로필<');
    expect(app).toContain('label="아젠투지"');
  });

  // UX audit 2026-10-25: channel-health messages sent people to a 「운영 프로필 패널」 that no screen is called.
  test('messages name 도구 및 설정 → AI 대화·도구 → 아젠투지 설정, never a 운영 프로필 패널', () => {
    const offenders = sourceFiles()
      .filter(file => !SQL_COPY.test(file))
      .flatMap(file => visibleSegmentsWith(read(file), /운영 프로필 패널/).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
  });

  test('the voice panel never prints the runtime label «AgentsToZ OPS» raw', () => {
    // The runtime keeps 'AgentsToZ OPS' as its internal target label; every place the
    // panel prints a session or target label must go through voiceTargetDisplayLabel.
    const voice = read('VoiceSessionPanel.tsx');
    expect(voice).not.toMatch(/\{session\.activeTarget\.label\}/);
    expect(voice).not.toMatch(/[:?]session\?\.label\?\?label\}/);
    expect(voice).toContain('voiceTargetDisplayLabel(session.activeTarget.label)');
    expect(voice).toContain('const displayLabel=voiceTargetDisplayLabel(label)');
    expect(voice).toContain('aria-label={displayLabel+');
    expect(voice).toMatch(/className="voice-status"[^\n]+· \{voiceTargetDisplayLabel\(session\?\.label\?\?label\)\}/);
  });

  // Production audit 2026-10-16: the phone still showed 「MAC APPROVAL REQUIRED」, a 「PROJECT」 badge on every card,
  // 「provider 반영 여부」, 「What I Said」 where the phone says 「내가 한 말」, and 「AgentsToZ OPS 운영 프로젝트」.
  test('the phone surfaces say 아젠투지(OPS) and 내가 한 말, not the internal names', () => {
    const banned = /AgentsToZ OPS|What I Said|MAC APPROVAL|provider 반영/;
    const offenders = ['remote-control-portal-main.tsx', 'RemoteControlProjectCard.tsx', 'remoteControlScreenText.ts',
      'remoteControlMobilePage.ts', 'RemoteCommunityPanel.tsx', 'RemoteWorkroomHistoryPanel.tsx', 'RemoteVocHub.tsx']
      .flatMap(file => visibleSegmentsWith(read(file), banned).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    // English badges on a Korean card, and an approval screen that opened in English.
    expect(read('RemoteControlProjectCard.tsx')).not.toMatch(/'(?:PROJECT|WORKTREE)'/);
    expect(read('remote-control-portal-main.tsx')).not.toContain('MAC APPROVAL REQUIRED');
  });

  // Phone audit 2026-11-08: the phone called the sessions pane 「워크룸 이어가기」 (Home: 「원격 작업 이어가기」) where the Mac's
  // tab says 「대화 세션」, and the device rooms were two panes, 「커뮤니티」 and 「아젠투지 단톡방」, where the Mac has one
  // 「아젠투지 대화」 window.
  const PHONE_PORTAL = ['remote-control-portal-main.tsx', 'RemoteCommunityPanel.tsx', 'RemoteFleetCard.tsx', 'remoteControlScreenText.ts',
    'CommunityWorkspace.tsx', 'remoteCommunityRooms.ts', 'RemoteVocHub.tsx', 'RemoteWeeklyUsageCard.tsx', 'components/AgentsToZVoiceDock.tsx'];
  test('the phone names the sessions 대화 세션 and the device rooms 아젠투지 대화, as the Mac does', () => {
    const banned = /워크룸 이어가기|원격 작업 이어가기|아젠투지 단톡방/;
    const offenders = PHONE_PORTAL.flatMap(file => visibleSegmentsWith(read(file), banned).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    const portal = read('remote-control-portal-main.tsx');
    // One i18n key for the Mac's tab and the phone's pane, so the two cannot drift apart again.
    expect(read('App.tsx')).toContain("{t(lang,'sessions')}");
    expect(portal).toContain("setTerminalOpen(true)}}>{t(lang,'sessions')}</button>");
    expect(read('i18n.ts')).toContain('"sessions": "대화 세션"');
    expect(read('RemoteCommunityPanel.tsx')).toContain("export const REMOTE_ROOMS_TITLE='아젠투지 대화'");
    expect(read('AgentsToZRoomsApp.tsx')).toContain('<h1>아젠투지 대화</h1>');
    expect(portal).toContain('data-testid="remote-rooms-toggle"');
    expect(portal).toMatch(/data-testid="remote-rooms-toggle"[^\n]*>아젠투지 대화<\/button>/);
    // A VOC says the screen by the names the person saw.
    expect(portal).not.toContain("projects:'프로젝트 현황'");
    expect(portal).toContain("projects:'프로젝트·폴더'");
  });

  // 2026-11-09: the Mac still said 「아젠투지 단톡방」 on the workroom's folded line, the 「기기 간 대화」 heading and its
  // join/leave button, where the glossary, the Mac's rooms window and the phone say 「아젠투지 대화」.
  test('the device rooms are 아젠투지 대화 on the Mac too, never 단톡방', () => {
    const offenders = sourceFiles()
      .filter(file => !SQL_COPY.test(file))
      .flatMap(file => visibleSegmentsWith(read(file), /단톡방/).map(segment => `${file}: ${segment.trim()}`));
    expect(offenders).toEqual([]);
    expect(read('CommunityChatPanel.tsx')).toContain('<Users size={13}/>아젠투지 대화 · {label}');
    expect(read('AgentDialoguePanel.tsx')).toContain('<h3 className="m-0 font-semibold">아젠투지 대화 · 내 기기·프로젝트 단체방</h3>');
    // 2026-11-09: the same room's loading and error lines said 「커뮤니티」, which names the device group, not the room.
    for (const file of ['CommunityChatPanel.tsx', 'AgentsToZRoomsApp.tsx']) expect(read(file)).not.toMatch(/커뮤니티 대화를 받|커뮤니티에 보내지 못했/);
    expect(read('CommunityChatPanel.tsx')).toContain('아젠투지 대화를 받고 있습니다…');
  });

  // 「Mac 화면」 is the iOS app's sheet button (Swift). The web portal quotes it only in the note that points at that button,
  // and draws the note only inside the app; it never names a web entry 「Mac 화면」.
  test('the web portal says 「Mac 화면」 only when it points at the iOS app\'s button', () => {
    const offenders = PHONE_PORTAL.flatMap(file => visibleSegmentsWith(read(file), /Mac 화면/).map(segment => `${file}: ${segment.trim()}`))
      .filter(line => !line.startsWith('remoteControlScreenText.ts: 관리 기기는 iOS 앱 오른쪽 위 「Mac 화면」의 「승인·중단 바로 가기」에서 등록·승인 대기와 원격 차단을, 다른 기기는 「중단 바로 가기」에서 원격 차단을 엽니다.'));
    expect(offenders).toEqual([]);
    expect(read('RemoteFleetCard.tsx')).toContain('{inApp && <p className="workspace-weekly-note" data-testid="remote-fleet-native-note">{FLEET_NATIVE_LINKS_NOTE}</p>}');
  });

  test('Supabase 올리기/받기 keep Push/Pull only as a parenthetical', () => {
    const app = read('App.tsx');
    expect(app).not.toContain('>Supabase Push</span>');
    expect(app).not.toContain('>Supabase Pull</span>');
    expect(app).not.toContain('<span className="text-xs font-medium">Push</span>');
    expect(app).not.toContain('<span className="text-xs font-medium">Pull</span>');
    expect(app).toContain('올리기 (Push)');
    expect(app).toContain('받기 (Pull)');
  });

  test('승인 없이 실행 (권한 우회), not «Bypass ON», and it is styled as a warning', () => {
    const panel = read('AiTerminalPanel.tsx');
    expect(panel).not.toContain('Bypass {bypassPermissions');
    expect(panel).toContain("승인 없이 실행 (권한 우회) · {bypassUnavailable?'이 기기에서는 꺼짐':bypassPermissions?'켜짐':'꺼짐'}");
    expect(panel).toContain("ai-terminal-btn--warn");
    expect(read('AiTerminalPanel.css')).toContain('.ai-terminal-btn--warn { color: var(--warn);');
  });

  test('프로젝트 코드, not 해시, on copy buttons (the clipboard wire format is unchanged)', () => {
    for (const file of ['App.tsx', 'RemoteControlProjectCard.tsx', 'remoteControlMobilePage.ts']) {
      const source = read(file);
      expect(source).not.toContain('해시 복사');
      expect(source).toContain('#프로젝트명 + 코드 복사');
    }
    expect(read('App.tsx')).not.toContain('>로컬프로젝트해시</span>');
    // Telegram and routing parse this exact label inside the copied text.
    expect(read('projectCode.ts')).toContain('로컬프로젝트해시');
  });
});

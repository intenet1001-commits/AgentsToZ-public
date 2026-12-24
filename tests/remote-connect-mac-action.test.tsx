/**
 * TestFlight 3921 HT-07: with no Mac, 현황's three segments and 기록 → 내가 한 말 said 「Mac에 연결되면 …」 with no next step. Each now
 * offers one action, 「워크룸에서 Mac 연결하기」, which opens the 워크룸 tab, where the Mac connect guide is.
 */
import {expect, test} from 'bun:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {CONNECT_MAC_IN_WORKROOM, openWorkroomTab} from '../src/RemoteConnectMacAction';
import {RemoteUsageTab} from '../src/RemoteUsageTab';
import {RemoteAutomationTab} from '../src/RemoteAutomationView';
import {RemoteStatsTab} from '../src/RemoteStatsView';
import {MobileWorkspacePanel} from '../src/MobileWorkspacePanel';
import {RemoteCommonMemoryPanel} from '../src/RemoteCommonMemoryPanel';
import {RemoteDeviceMemoryPanel} from '../src/RemoteDeviceMemoryPanel';
import {RemoteMetaCommonMemoryPanel} from '../src/RemoteMetaCommonMemoryPanel';

const never = () => new Promise<never>(() => {});
const ACTION = `>${CONNECT_MAC_IN_WORKROOM}</button>`;

test('the action names the tab it opens', () => {
  expect(CONNECT_MAC_IN_WORKROOM).toBe('워크룸에서 Mac 연결하기');
});

test('each 현황 segment without a Mac offers the action', () => {
  const common = {available: false, macOnline: false, phoneOnline: true, host: '', controlId: '', transport: never as never};
  for (const html of [
    renderToStaticMarkup(<RemoteUsageTab {...common} hostName="" />),
    renderToStaticMarkup(<RemoteAutomationTab {...common} />),
    renderToStaticMarkup(<RemoteStatsTab {...common} />),
  ]) {
    expect(html).toContain('Mac에 연결되면');
    expect(html).toContain(ACTION);
  }
});

test('a Mac that is linked but has not confirmed its features gets no connect action', () => {
  const common = {available: false, macOnline: true, phoneOnline: true, host: 'host-1', controlId: 'c1', transport: never as never};
  expect(renderToStaticMarkup(<RemoteUsageTab {...common} hostName="Mac" />)).not.toContain(ACTION);
  expect(renderToStaticMarkup(<RemoteStatsTab {...common} />)).not.toContain(ACTION);
});

test('기록 → 내가 한 말 without a Mac offers it, and its heading does not repeat the selected source button', () => {
  const html = renderToStaticMarkup(<MobileWorkspacePanel mode="records" projects={[]} available={false} online={false} transport={never as never} onDraft={() => {}} />);
  expect(html).toContain(ACTION);
  expect(html).toContain('<h2 class="sr-only">내가 한 말</h2>');
  const manage = renderToStaticMarkup(<MobileWorkspacePanel mode="manage" projects={[]} available={false} online={false} transport={never as never} onDraft={() => {}} />);
  expect(manage).not.toContain(ACTION);
  expect(manage).toContain('<h2>프로젝트 작업 마무리</h2>');
});

test('the action presses the bottom 워크룸 tab, the same navigation a finger uses', () => {
  let clicked = 0;
  const tab = {click: () => { clicked++; }};
  const doc = {querySelector: (selector: string) => selector === 'nav.workspace-navigation [data-workspace-tab="workroom"]' ? tab : null};
  expect(openWorkroomTab(doc as unknown as Document)).toBe(true);
  expect(clicked).toBe(1);
  expect(openWorkroomTab({querySelector: () => null} as unknown as Document)).toBe(false);
});

test('기록 opens on 장기기억 only when no Mac is linked (not merely offline right now), unless the person picked a source', () => {
  const main = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  const effect = main.split('const recordModePicked=useRef(false);')[1]!.split('const [showScanner')[0]!;
  // A paired Mac starts idle/connecting (reload, resume): the transient connection state must not decide it (HT-07 review).
  expect(effect).not.toContain("status.state");
  expect(effect).toContain("if(hasDirectConnection){recordDefaultDecided.current=true;return;}");
  expect(effect).toContain("if(vaultRead!=='complete')return;");
  expect(effect).toContain("if(recordModePicked.current||recordMode!=='said')return;");
  // The fallback is chosen before the first paint after opening the records tab.
  expect(effect).toContain("useLayoutEffect(()=>{");
  expect(effect).toContain("setRecordMode('memories');");
  expect(effect).toContain("},[workspaceTab,hasDirectConnection,vaultRead,recordMode]);");
  // The Workroom's 「내가 한 말」 button is an explicit request: nothing overrides it.
  const openRecords = main.split('const openWorkroomRecords=(targetId?:string)=>{')[1]!.split('};')[0]!;
  expect(openRecords).toContain("setRecordMode('said');recordModePicked.current=true;");
});

// iPhone 13, build 4048 (N5): with no Mac, 기록 → 공통기억 · 아젠투지별 기억 · 이전 로컬 기억 said 「…Mac에 연결하면…」 and offered
// nothing, while 내가 한 말 beside them had the action.
test('기록\'s Mac-backed sources without a Mac say to connect one, and the page offers the action once under them', () => {
  const offline = {visible: true, available: false, online: false, transport: never as never};
  const panels = [
    renderToStaticMarkup(<RemoteCommonMemoryPanel {...offline} />),
    renderToStaticMarkup(<RemoteDeviceMemoryPanel {...offline} />),
    renderToStaticMarkup(<RemoteMetaCommonMemoryPanel {...offline} />),
  ];
  expect(panels[0]).toContain('관리할 Mac에 연결하면 그 Mac과 같은 클라우드의 공통기억을 사용할 수 있습니다.');
  expect(panels[1]).toContain('연결 후 기기 기억을 확인할 수 있습니다.');
  expect(panels[2]).toContain('관리할 Mac에 연결하면 이전 로컬 기억을 조회하고 변경할 수 있습니다.');
  // The panels do not draw it themselves: the page draws one, so it is never doubled.
  for (const html of panels) expect(html).not.toContain(ACTION);
  const main = readFileSync(join(import.meta.dir, '..', 'src/remote-control-portal-main.tsx'), 'utf8');
  const action = "{workspaceTab==='records'&&(recordMode==='common'||recordMode==='device'||recordMode==='local-common')&&status.state!=='online'&&phoneOnline&&<ConnectMacInWorkroomButton />}";
  expect(main.split(action).length - 1).toBe(1);
  // The same condition the panels use for that sentence (`online={status.state==='online'}`), and right after the three of them.
  for (const panel of ['RemoteCommonMemoryPanel', 'RemoteDeviceMemoryPanel', 'RemoteMetaCommonMemoryPanel']) {
    const at = main.indexOf(`<${panel} key=`);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(main.indexOf(action));
    expect(main.slice(at, main.indexOf('/>', at))).toContain("online={status.state==='online'}");
  }
  expect(main.indexOf(action)).toBeLessThan(main.indexOf("{(['records','manage','duty'] as const).map(mode=>{"));
  // An offline phone is told so by those panels; connecting a Mac is not its next step.
  expect(renderToStaticMarkup(<RemoteCommonMemoryPanel {...offline} phoneOnline={false} />)).not.toContain('관리할 Mac에 연결하면');
});

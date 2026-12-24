// 긴 세션 하네스 페이지 — 실제 AiTerminalPanel을 Mac(remote=false) 또는 휴대폰(remote=true) 모양으로 띄운다.
// 터미널 요청은 모두 같은 주소(/api/agent-runtime/terminals)로 가고 Playwright가 가짜 호스트로 답한다.
// 계측: xterm `write` → 그 콜백까지(조각 처리 시간)를 화면 터미널과 휴대폰의 읽기용 사본으로 나눠 모은다.
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Terminal} from '@xterm/xterm';
import '../../../src/index.css';
import '../../../src/workspaceDesign.css';
import {AiTerminalPanel} from '../../../src/AiTerminalPanel';

type Probe = {writes: {screen: number[]; reading: number[]}; terminal: Terminal | null; setVisible?: (value: boolean) => void};
const probe: Probe = {writes: {screen: [], reading: []}, terminal: null};
(window as unknown as {__long: Probe}).__long = probe;

const open = Terminal.prototype.open;
Terminal.prototype.open = function (this: Terminal, ...args: Parameters<Terminal['open']>) { probe.terminal = this; return open.apply(this, args); };
const write = Terminal.prototype.write;
Terminal.prototype.write = function (this: Terminal, data: string | Uint8Array, callback?: () => void) {
  const start = performance.now(), into = this.element ? probe.writes.screen : probe.writes.reading;
  return write.call(this, data, () => { into.push(performance.now() - start); callback?.(); });
};

const params = new URLSearchParams(location.search);
const remote = params.get('remote') === '1';
const session = JSON.parse(params.get('session') ?? '{}');
const projects = [{targetId: session.targetId, label: '긴 세션 성능 프로젝트'}];
if (remote) await import('../../../src/remote-control-portal.css');
document.documentElement.dataset.appTheme = 'gray';

const transport = async (request: unknown) => {
  const response = await fetch('/api/agent-runtime/terminals', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(request)});
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error), {code: body.code});
  return body;
};

function Harness() {
  const [visible, setVisible] = React.useState(true);
  probe.setVisible = setVisible;
  const panel = <AiTerminalPanel visible={visible} remote={remote} deviceName={remote ? '아젠투지 2호' : '아젠투지 1호'} projects={projects}
    entry={{nonce: 1, targetId: session.targetId, sessionId: session.id}} sessionScope="long-session-perf"
    {...(remote ? {transport: transport as never, workspaceTransport: transport as never} : {})} />;
  return remote
    ? <main className="remote-panel remote-workroom-content">{panel}</main>
    : <div className="h-screen flex flex-col overflow-hidden"><div className="workspace-shell flex-1 min-h-0" data-mobile="false">
      <div className="workspace-content"><div id="top-level-terminal-panel" role="tabpanel" className="flex-1 min-h-0 overflow-auto flex flex-col">{panel}</div></div></div></div>;
}
createRoot(document.getElementById('root')!).render(<Harness />);

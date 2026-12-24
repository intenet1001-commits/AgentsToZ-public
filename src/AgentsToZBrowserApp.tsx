import {openBrowserMemoryDraft} from './browserMemoryDraftChannel';
/**
 * The 「브라우저」 window (src/agentstozBrowserWindow.ts): the sidebar 「브라우저」 on its own, in the Workroom pop-out's
 * shell. It reads the same registered projects as a pop-out and shows the same BrowserHubPanel, so the page, the
 * hand-off and its one inline Workroom start behave the same in both windows.
 * When the main window still holds this browser's pages, the panel says so and 「앱 창에서 보기」 brings it forward.
 */
import React, {useEffect, useMemo, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {BrowserHubPanel} from './BrowserHubPanel';
import {isTauri} from './lib/env';
import {AgentRuntimeClient} from './agentRuntimeClient';
import {localAiTerminalStart, localAiTerminalTransport, terminalLocalRequest} from './aiTerminalClient';
import {PROGRAM_PROFILE_PATH} from './programProfileProtocol';
import {BROWSER_WINDOW_PROJECT_KEY, readBrowserWindowProject, showAgentstozMain} from './agentstozBrowserWindow';
import type {BrowserHubAgent} from './browserHub';
import {startBrowserWindowWorkroom} from './browserWindowWorkroomStart';
import {openWorkroomPopout} from './workroomPopoutClient';
import {workroomProjectsFromPorts, type WorkroomRegisteredProject, type WorkroomRegisteredRow} from './workroomProjects';
import './WorkroomPopout.css';
import './BrowserHubPanel.css';

async function loadRegisteredRows(): Promise<WorkroomRegisteredRow[]> {
  if (isTauri()) {
    const [rows,scope]=await Promise.all([invoke<WorkroomRegisteredRow[]>('load_ports'),
      terminalLocalRequest(PROGRAM_PROFILE_PATH,{operation:'scope'}) as Promise<{selected:string|null;projectIds:string[]}>]);
    if (!scope.selected) return rows;
    const linked = new Set(scope.projectIds);
    return rows.filter(row=>linked.has(row.id)||(typeof row.worktreeParentId==='string'&&linked.has(row.worktreeParentId)));
  }
  const response = await fetch('/api/ports');
  if (!response.ok) throw new Error('프로젝트 목록을 불러오지 못했습니다.');
  return response.json();
}

export function AgentsToZBrowserApp() {
  const [rows, setRows] = useState<WorkroomRegisteredRow[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const [projectContext, setProjectContext] = useState(() => readBrowserWindowProject(localStorage));
  const projects = useMemo<WorkroomRegisteredProject[] | null>(() => rows ? workroomProjectsFromPorts(rows) : null, [rows]);
  useEffect(() => { document.title = '브라우저'; }, []);
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => {
    const update = (event?:StorageEvent) => {
      if (!event || event.key===BROWSER_WINDOW_PROJECT_KEY || event.key===null) {
        setProjectContext(readBrowserWindowProject(localStorage));
      }
    };
    window.addEventListener('storage', update);
    update();
    return () => window.removeEventListener('storage', update);
  }, []);
  useEffect(() => {
    let stopped = false;
    setError('');
    loadRegisteredRows()
      .then(loaded => { if (!stopped) setRows(Array.isArray(loaded) ? loaded : []); })
      .catch(e => { if (!stopped) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stopped = true; };
  }, [reload, visible, projectContext]);
  // One start per hand-off. The browser keeps the returned session beside the page.
  const startWorkroom = (projectTargetId: string, agent: BrowserHubAgent, prompt: string) => startBrowserWindowWorkroom(projectTargetId, agent, prompt, {
    targets: () => new AgentRuntimeClient().targets(),
    start: request => localAiTerminalStart(request),
    requestId: () => crypto.randomUUID(),
  });
  return <main className="workroom-popout agentstoz-browser-window" data-testid="agentstoz-browser-window">
    {error&&<div className="workroom-popout-state" role="alert"><p>{error}</p><button type="button" onClick={() => setReload(value => value + 1)}>다시 불러오기</button></div>}
    <BrowserHubPanel visible={visible} projects={projects??[]} ports={rows??[]} startWorkroom={startWorkroom}
      terminal={localAiTerminalTransport} onMemoryDraft={openBrowserMemoryDraft} projectContext={projectContext} openWorkroom={session=>{
        const showMain = () => showAgentstozMain('terminal').catch(() => {});
        if (!session) { void showMain(); return; }
        const {id:sessionId,targetId,agent} = session;
        void openWorkroomPopout({sessionId,targetId,agent,bypassPermissions:false}, '워크룸').catch(showMain);
      }} elsewhereAction="app"/>
  </main>;
}

/**
 * The 「업무 스레드」 window (src/agentstozThreadsWindow.ts): the Workroom's 「커뮤니티 · 업무 스레드」 hub on its own, in
 * the Workroom pop-out's shell. It reads the same registered projects and device name as a pop-out and shows the same
 * WorkroomDeviceSwitch in its threads-only mode, so the channels, sending and thread reading are the main window's own.
 * A local thread's Workroom opens in a Workroom window; another Mac's opens in a dialog here, as in the main window.
 */
import React, {useEffect, useMemo, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {WorkroomDeviceSwitch} from './WorkroomDeviceSwitch';
import {isTauri} from './lib/env';
import {workroomProjectsFromPorts, type WorkroomRegisteredProject, type WorkroomRegisteredRow} from './workroomProjects';
import {resolveControlCenterProject} from './controlCenterProject';
import './WorkroomPopout.css';

const str = (value: unknown) => typeof value === 'string' ? value : undefined;
/** This Mac's OPS project, by the main window's rule (App.tsx `controlCenterProject`): its task reports open first here. */
function opsTargetIdOf(rows: readonly (WorkroomRegisteredRow & {role?: unknown})[]): string | undefined {
  return resolveControlCenterProject(rows.map(row => ({
    id: row.id, role: row.role, name: str(row.name), aiName: str((row as {aiName?: unknown}).aiName), folderPath: str(row.folderPath),
    worktreePath: str(row.worktreePath), worktreeParentId: str(row.worktreeParentId),
  })))?.id;
}

async function loadRegisteredRows(): Promise<WorkroomRegisteredRow[]> {
  if (isTauri()) return invoke<WorkroomRegisteredRow[]>('load_ports');
  const response = await fetch('/api/ports');
  if (!response.ok) throw new Error('프로젝트 목록을 불러오지 못했습니다.');
  return response.json();
}

export function AgentsToZThreadsApp() {
  const [rows, setRows] = useState<WorkroomRegisteredRow[] | null>(null);
  const [deviceName, setDeviceName] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const projects = useMemo<WorkroomRegisteredProject[] | null>(() => rows ? workroomProjectsFromPorts(rows) : null, [rows]);
  const opsTargetId = useMemo(() => {
    const id = rows ? opsTargetIdOf(rows) : undefined;
    return id && projects?.some(project => project.targetId === id) ? id : undefined;
  }, [rows, projects]);
  useEffect(() => { document.title = '업무 스레드'; }, []);
  useEffect(() => {
    let stopped = false;
    setError('');
    loadRegisteredRows()
      .then(loaded => { if (!stopped) setRows(Array.isArray(loaded) ? loaded : []); })
      .catch(e => { if (!stopped) setError(e instanceof Error ? e.message : String(e)); });
    return () => { stopped = true; };
  }, [reload]);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    void invoke<Record<string, unknown>>('load_portal').then(config => {
      if (live && typeof config.deviceName === 'string') setDeviceName(config.deviceName);
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  return <main className="workroom-popout" data-testid="agentstoz-threads-window">
    {projects
      ? <WorkroomDeviceSwitch threadsOnly popout projects={projects} sessionScope="threads-window" deviceName={deviceName} opsTargetId={opsTargetId}/>
      : error
        ? <div className="workroom-popout-state" role="alert"><p>{error}</p><button type="button" onClick={() => setReload(value => value + 1)}>다시 불러오기</button></div>
        : <p className="workroom-popout-state" role="status">업무 스레드를 불러오는 중…</p>}
  </main>;
}

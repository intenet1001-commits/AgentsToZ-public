import { useEffect, useId, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { terminalLocalRequest } from './aiTerminalClient';
import { AI_TERMINAL_PREFIX } from './aiTerminalProtocol';
import { confirmAction } from './confirmAction';
import type { MobileWorkspaceScope } from './mobileWorkspaceProtocol';
import {
  EXTERNAL_SESSION_FOCUS_HINT, EXTERNAL_SESSION_FOCUS_LABEL, externalSessionFocusSave,
  saveExternalSessionAccess, saveWorkroomAccess, toggleExternalSessionFocus, toggleExternalSessionList,
  workroomHistoryDropNotice, type WorkroomAccessScope,
} from './workroomAccessSave';
import './WorkroomDeviceAccess.css';

type Project = { targetId: string; label: string };
type Connection = {
  id: string;
  label: string;
  allowed: boolean;
  durable?: boolean;
  expiresAt?: string | null;
  workspaceScopes?: MobileWorkspaceScope[];
  historyScopes?: string[];
  grantScope?: WorkroomAccessScope | null;
  grantRevision?: number | null;
  externalSessionsTargetId?: string | null;
  externalSessionsFocusTargetId?: string | null;
};

type Inventory = {
  connections: Connection[];
  workspaceRoots: { workspaceRootId: string; name: string }[];
};

const managedFeatures = [
  ['voice.use', '음성 입력·실시간 대화'],
  ['records.read', '내가 한 말 조회'],
  ['memory.save', '세션 기억 저장'],
  ['account.select', 'CLI 계정 선택'],
  ['duty.manage', '승인된 대직 방 관리'],
  ['worktree.manage', '병합된 워크트리 정리'],
  ['tester.read', '테스트 결과 조회'],
  ['tester.run', '테스트 실행·이 기기의 검사 취소'],
] as const satisfies readonly [MobileWorkspaceScope, string][];

function request(body: Record<string, unknown>) {
  return terminalLocalRequest(AI_TERMINAL_PREFIX + '/access', body);
}

function matchingScope(saved: WorkroomAccessScope | null | undefined, scope: WorkroomAccessScope | null): boolean {
  if (!saved || !scope || Object.keys(saved).length !== 1) return false;
  const expected = 'targetIds' in scope ? scope.targetIds : scope.workspaceRootIds;
  const current = 'targetIds' in scope
    ? ('targetIds' in saved ? saved.targetIds : undefined)
    : ('workspaceRootIds' in saved ? saved.workspaceRootIds : undefined);
  return Array.isArray(current) && current.length === expected.length && expected.every(id => current.includes(id));
}

export function WorkroomDeviceAccess({ projects, preferredTarget }: { projects: readonly Project[]; preferredTarget?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="workroom-device-access-trigger" onClick={() => setOpen(true)}>
      <ShieldCheck size={15} aria-hidden="true" />기기 권한 관리
    </button>
    {open && <WorkroomDeviceAccessDialog projects={projects} preferredTarget={preferredTarget} onClose={() => setOpen(false)} />}
  </>;
}

export function WorkroomDeviceAccessDialog({ projects, preferredTarget, onClose }: {
  projects: readonly Project[];
  preferredTarget?: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [device, setDevice] = useState('');
  const [target, setTarget] = useState(() => projects.find(project => project.targetId === preferredTarget)?.targetId ?? projects[0]?.targetId ?? '');
  const [root, setRoot] = useState('');
  const [featureDraft, setFeatureDraft] = useState<MobileWorkspaceScope[] | null>(null);
  const [externalDraft, setExternalDraft] = useState<{ list: boolean; focus: boolean } | null>(null);
  const [busy, setBusy] = useState<'access' | 'external' | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const current = useRef({ device, target, root, epoch: 0, live: true });
  if (current.current.device !== device || current.current.target !== target || current.current.root !== root) {
    current.current = { device, target, root, epoch: current.current.epoch + 1, live: true };
  }

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    current.current.live = true;
    return () => {
      current.current.live = false;
      element?.close();
    };
  }, []);

  async function load() {
    setError('');
    try {
      const next = await request({}) as Inventory;
      if (!current.current.live) return;
      if (!Array.isArray(next?.connections)) throw Error('기기 권한 목록을 확인하지 못했습니다.');
      setInventory({ connections: next.connections, workspaceRoots: Array.isArray(next.workspaceRoots) ? next.workspaceRoots : [] });
      setDevice(previous => next.connections.some(row => row.id === previous) ? previous : next.connections[0]?.id ?? '');
    } catch (reason) {
      if (current.current.live) setError(reason instanceof Error ? reason.message : '기기 권한을 불러오지 못했습니다.');
    }
  }

  useEffect(() => { void load(); }, []);

  const connection = inventory?.connections.find(row => row.id === device);
  const project = projects.find(row => row.targetId === target);
  const scope = root ? { workspaceRootIds: [root] } : project ? { targetIds: [project.targetId] } : null;
  const sameScope = matchingScope(connection?.grantScope, scope);
  const scopes = featureDraft ?? (sameScope && connection?.allowed ? connection.workspaceScopes ?? [] : []);
  const savedList = sameScope && !!project && connection?.externalSessionsTargetId === target;
  const savedFocus = sameScope && !!project && connection?.externalSessionsFocusTargetId === target;
  const external = externalDraft ?? { list: savedList, focus: savedList && savedFocus };
  const externalSupported = !root && !!project && sameScope && !!connection?.allowed && !!connection.durable
    && Number.isSafeInteger(connection.grantRevision) && (connection.grantRevision ?? 0) > 0;

  function resetChoices() {
    setFeatureDraft(null);
    setExternalDraft(null);
    setNotice('');
    setError('');
  }

  function toggleFeature(feature: MobileWorkspaceScope, enabled: boolean) {
    setFeatureDraft(enabled
      ? [...new Set([...scopes, feature, ...(feature === 'tester.run' ? ['tester.read' as const] : [])])]
      : scopes.filter(scope => scope !== feature && (feature !== 'tester.read' || scope !== 'tester.run')));
  }

  async function saveAccess(enabled: boolean, basic = false) {
    if (!connection || busy || (enabled && !scope)) return;
    if (!enabled && !await confirmAction('이 기기의 워크룸 권한을 끌까요? 실행 중인 원격 검사가 중단됩니다.')) return;
    setBusy('access');
    setError('');
    setNotice('');
    try {
      const selected = enabled && basic && project ? { targetIds: [project.targetId] } : scope ?? { targetIds: [] };
      const { result, historyCarried, historyScopeChanged } = await saveWorkroomAccess(request, {
        owner: connection.id, enabled, workspaceScopes: enabled && !basic ? scopes : [], scope: selected,
      });
      if (!current.current.live) return;
      setInventory(previous => previous ? { ...previous, connections: result.connections } : previous);
      setExternalDraft(null);
      setFeatureDraft(null);
      setNotice(enabled ? workroomHistoryDropNotice(connection.historyScopes, historyCarried, historyScopeChanged)
        ?? '워크룸 권한을 저장했습니다.' : '이 기기의 워크룸 권한을 껐습니다.');
    } catch (reason) {
      if (current.current.live) setError(reason instanceof Error ? reason.message : '워크룸 권한을 저장하지 못했습니다.');
    } finally {
      if (current.current.live) setBusy(null);
    }
  }

  async function saveExternal() {
    if (!connection || !externalSupported || !externalDraft || busy) return;
    const epoch = current.current.epoch;
    setBusy('external');
    setError('');
    setNotice('');
    try {
      const result = await saveExternalSessionAccess(request, connection.id, target, external.list,
        () => current.current.live && current.current.epoch === epoch,
        externalSessionFocusSave(external, savedFocus, connection.grantRevision!));
      if (!current.current.live) return;
      setInventory(previous => previous ? { ...previous, connections: result.connections } : previous);
      if (current.current.epoch === epoch) {
        setExternalDraft(null);
        setNotice('외부 AI 세션 권한을 저장했습니다.');
      }
    } catch (reason) {
      if (current.current.live) setError(reason instanceof Error ? reason.message : '외부 AI 세션 권한을 저장하지 못했습니다.');
    } finally {
      if (current.current.live) setBusy(null);
    }
  }

  return <dialog ref={dialog} className="workroom-device-access" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <div><h2 id={titleId}>워크룸 기기 권한</h2><p>이 Mac에 연결한 휴대폰과 iPad의 권한을 관리합니다.</p></div>
      <button type="button" aria-label="기기 권한 닫기" disabled={!!busy} onClick={onClose}><X size={19}/></button>
    </header>
    <div className="workroom-device-access-body">
      {!inventory && !error && <p role="status">연결한 기기를 확인하고 있습니다.</p>}
      {!inventory && error && <button type="button" onClick={() => void load()}>다시 확인</button>}
      {inventory && !inventory.connections.length && <p>연결한 기기가 없습니다. 원격 제어에서 QR로 먼저 연결하세요.</p>}
      {connection && <>
        <label>기기<select aria-label="기기" value={device} disabled={busy === 'access'} onChange={event => {
          setDevice(event.target.value); setRoot(''); resetChoices();
        }}>{inventory?.connections.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}</select></label>
        <label>워크룸 프로젝트<select aria-label="워크룸 프로젝트" value={target} disabled={busy === 'access'} onChange={event => {
          setTarget(event.target.value); setRoot(''); resetChoices();
        }}>
          {!project && <option value="">프로젝트 선택</option>}
          {projects.map(row => <option key={row.targetId} value={row.targetId}>{row.label}</option>)}
        </select></label>
        <section className="workroom-device-access-status">
          <strong>{connection.allowed ? '워크룸 사용 허용됨' : '워크룸 사용 허용 필요'}</strong>
          <p>{connection.expiresAt && connection.durable
            ? '이 연결은 ' + new Date(connection.expiresAt).toLocaleDateString() + '까지 허용됩니다.'
            : '승인한 프로젝트의 터미널 입력과 출력을 이 기기에 연결합니다.'}</p>
          {connection.allowed && !sameScope && !root && <p>현재 허용한 범위와 선택한 프로젝트가 다릅니다.</p>}
          {connection.allowed
            ? <button type="button" disabled={!!busy} onClick={() => void saveAccess(false)}>이 기기 권한 끄기</button>
            : <button type="button" className="workroom-device-access-primary" disabled={!!busy || !project}
                onClick={() => void saveAccess(true, true)}>선택한 프로젝트 허용</button>}
        </section>
        <details className="workroom-device-access-options">
          <summary>프로젝트 범위와 추가 기능</summary>
          <label>허용 범위<select aria-label="허용 범위" value={root} disabled={busy === 'access'} onChange={event => { setRoot(event.target.value); resetChoices(); }}>
            <option value="">선택한 프로젝트</option>
            {inventory?.workspaceRoots.map(row => <option key={row.workspaceRootId} value={row.workspaceRootId}>{row.name}에서 이 기기가 만든 프로젝트</option>)}
          </select></label>
          <fieldset disabled={!!busy || !scope}>
            <legend>함께 허용할 기능</legend>
            {managedFeatures.map(([feature, label]) => <label key={feature}>
              <input type="checkbox" checked={scopes.includes(feature)} onChange={event => toggleFeature(feature, event.target.checked)} />
              <span>{label}</span>
            </label>)}
          </fieldset>
          <button type="button" disabled={!!busy || !scope} onClick={() => void saveAccess(true)}>범위와 기능 권한 저장</button>
        </details>
        <details className="workroom-device-access-options">
          <summary>외부 AI 세션 권한</summary>
          {!externalSupported && <p>이 기기에 프로젝트 하나를 워크룸 범위로 허용한 뒤 설정할 수 있습니다.</p>}
          <fieldset disabled={!externalSupported || !!busy}>
            <legend>선택한 프로젝트의 외부 세션</legend>
            <label><input type="checkbox" checked={external.list} data-testid="workroom-external-sessions-grant"
              onChange={event => setExternalDraft(toggleExternalSessionList(external, event.target.checked))} />외부 AI 세션 목록 보기</label>
            <label><input type="checkbox" checked={external.focus} data-testid="workroom-external-sessions-focus"
              onChange={event => setExternalDraft(toggleExternalSessionFocus(external, event.target.checked))} />{EXTERNAL_SESSION_FOCUS_LABEL}</label>
          </fieldset>
          {externalSupported && <p>{EXTERNAL_SESSION_FOCUS_HINT}</p>}
          <button type="button" disabled={!externalSupported || !externalDraft || !!busy} data-testid="workroom-external-sessions-save"
            onClick={() => void saveExternal()}>외부 AI 세션 권한 저장</button>
        </details>
      </>}
      {busy && <p role="status">권한을 저장하고 있습니다.</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </dialog>;
}

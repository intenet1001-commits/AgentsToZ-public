import {useRef, useState} from 'react';
import {browserHubSpaceForProfile, isPersonalBrowserProfile} from './browserHubSpaces';
import type {BrowserHubLayout} from './browserHubSpaces';
import {requestWorkroomBrowser} from './workroomBrowserClient';

const preferenceKey = (projectId: string) => 'agentstoz:project-browser-profile:' + projectId;

export function readProjectBrowserProfile(storage: Pick<Storage, 'getItem'>, projectId: string): string {
  const key = storage.getItem(preferenceKey(projectId));
  return key && isPersonalBrowserProfile(key) ? key : '';
}

export function writeProjectBrowserProfile(
  storage: Pick<Storage, 'setItem' | 'removeItem'>, projectId: string, key: string, layout: BrowserHubLayout,
): void {
  if (!key) {
    storage.removeItem(preferenceKey(projectId));
    return;
  }
  if (!layout.profiles.some(profile => profile.profileKey === key)) throw new Error('현재 프로필을 다시 선택해 주세요.');
  storage.setItem(preferenceKey(projectId), key);
}

export async function loadProjectBrowserLayout() {
  const {hubProfiles} = await requestWorkroomBrowser({operation:'hub-profiles'});
  if (hubProfiles?.state !== 'ok') throw new Error('브라우저 탭에서 프로필 목록을 확인한 다음 다시 열어 주세요.');
  return hubProfiles.layout;
}

/** Open the chosen profile's own Space through its existing browser window. No session access is transferred. */
export function ProjectBrowserProfile({projectId, label, onOpen}: {
  projectId: string;
  label: string;
  onOpen: (profileKey: string, layout: BrowserHubLayout, projectId: string) => Promise<void>;
}) {
  const [layout, setLayout] = useState<BrowserHubLayout>();
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef(false);

  const run = async (open: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage('');
    try {
      const current = await loadProjectBrowserLayout();
      setLayout(current);
      const key = readProjectBrowserProfile(localStorage, projectId);
      setSelected(key);
      if (!open || !key) return;
      const space = browserHubSpaceForProfile(localStorage, current.spaces, key);
      if (!space) {
        setMessage('지정한 프로필에 열 수 있는 스페이스가 없습니다. 프로필을 다시 선택해 주세요.');
        return;
      }
      await onOpen(key, current, projectId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '브라우저 프로필을 확인하지 못했습니다.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return <details className="ai-terminal-project-browser" onToggle={event => {
    if (event.currentTarget.open) void run(false);
  }}>
    <summary>{label} · 브라우저 프로필</summary>
    {layout && <label>이 기기의 기본 프로필{' '}
      <select data-testid="project-browser-profile" disabled={busy} value={selected} onChange={event => {
        try {
          writeProjectBrowserProfile(localStorage, projectId, event.target.value, layout);
          setSelected(event.target.value);
          setMessage('');
        } catch (error) {
          setMessage(error instanceof Error ? error.message : '프로필을 저장하지 못했습니다.');
        }
      }}>
        <option value="">워크룸 기본 브라우저</option>
        {selected && !layout.profiles.some(profile => profile.profileKey === selected) && <option value={selected} disabled>프로필을 다시 선택해 주세요</option>}
        {layout.profiles.map(profile => <option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}
      </select>
    </label>}
    <button type="button" className="ai-terminal-btn" disabled={busy || !selected} onClick={() => void run(true)}>이 프로필로 브라우저 열기</button>
    {message && <p role="alert">{message}</p>}
  </details>;
}

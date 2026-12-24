import {invoke} from '@tauri-apps/api/core';
import {Globe, LayoutGrid, Plus, RotateCw, X} from 'lucide-react';
import {useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {BROWSER_HUB_TARGET} from './browserHub';
import {BROWSER_SPACE_LIMIT, browserHubName, browserHubSpaceLabel, type BrowserHubLayout, type BrowserHubProfile} from './browserHubSpaces';
import {browserProfileOptionLabel, isLinkedChromeProfileKey, linkedChromeProfileKey, type BrowserProfile} from './browserProfile';
import type {Lang} from './i18n';
import type {WorkroomBrowserRequester} from './workroomBrowserClient';
import type {BrowserSpaceSummary} from './workroomBrowserProtocol';

const COPY = {
  ko: {
    title: '모든 스페이스', count: (n: number) => `스페이스 ${n}개`, current: '현재 스페이스',
    close: '닫기', refresh: '스페이스 새로고침', blank: '미리보기 없음', tabs: (n: number) => `탭 ${n}개`,
    profile: '새 스페이스의 프로필', create: '새 스페이스', chrome: 'Chrome 프로필', local: '아젠투지 프로필',
    readError: '열린 페이지 정보를 불러오지 못했습니다.', chromeError: 'Chrome 프로필을 불러오지 못했습니다.',
    limit: '스페이스 64개를 모두 사용 중입니다.',
    owner: {human: '', observing: 'AI가 보는 중', agent: 'AI가 사용 중', taking: '제어권 가져오는 중', disconnected: '연결 끊김'},
    waiting: '내 차례',
  },
  en: {
    title: 'All Spaces', count: (n: number) => `${n} ${n === 1 ? 'Space' : 'Spaces'}`, current: 'Current Space',
    close: 'Close', refresh: 'Refresh Spaces', blank: 'No preview', tabs: (n: number) => `${n} ${n === 1 ? 'tab' : 'tabs'}`,
    profile: 'Profile for the new Space', create: 'New Space', chrome: 'Chrome profiles', local: 'AgentsToZ profiles',
    readError: 'Couldn’t load open page details.', chromeError: 'Couldn’t load Chrome profiles.',
    limit: 'All 64 Spaces are in use.',
    owner: {human: '', observing: 'AI is watching', agent: 'AI is using it', taking: 'Taking control', disconnected: 'Disconnected'},
    waiting: 'Your turn',
  },
};

function pageHost(url: string | null | undefined) {
  if (!url) return '';
  try { return new URL(url).host; } catch { return ''; }
}

type ChromeChoice = BrowserHubProfile & {label: string};

export function BrowserSpaceSwitcher({lang, layout, activeId, request, error, onSelect, onCreate, onClose}: {
  lang: Lang;
  layout: BrowserHubLayout;
  activeId: string;
  request: WorkroomBrowserRequester;
  error: string;
  onSelect: (id: string) => void;
  onCreate: (profile: BrowserHubProfile) => void;
  onClose: () => void;
}) {
  const t = lang === 'ko' ? COPY.ko : COPY.en;
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [chromeFailed, setChromeFailed] = useState(false);
  const [rows, setRows] = useState<BrowserSpaceSummary[]>([]);
  const [images, setImages] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [chrome, setChrome] = useState<ChromeChoice[]>([]);
  const [profileKey, setProfileKey] = useState(() => layout.spaces.find(space => space.id === activeId)?.profileKey ?? '');
  const profiles = useMemo(() => {
    const choices = new Map(layout.profiles.map(profile => [profile.profileKey, {...profile, label: profile.profileName}]));
    for (const choice of chrome) {
      const saved = choices.get(choice.profileKey);
      choices.set(choice.profileKey, saved ? {...saved, label: choice.label} : choice);
    }
    return [...choices.values()];
  }, [layout.profiles, chrome]);
  const profile = profiles.find(choice => choice.profileKey === profileKey) ?? profiles[0];
  const atLimit = layout.spaces.length >= BROWSER_SPACE_LIMIT;
  const bySpace = new Map(rows.map(row => [row.sessionId, row]));
  const activeSpace = layout.spaces.find(space => space.id === activeId);
  const otherSpaces = layout.spaces.filter(space => space.id !== activeId);
  const orderedSpaces = activeSpace ? [activeSpace, ...otherSpaces] : otherSpaces;

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let current = true;
    void invoke<BrowserProfile[]>('list_browser_profiles').then(result => {
      if (!current) return;
      setChrome(result.flatMap(row => {
        const key = linkedChromeProfileKey(row.id);
        return key ? [{profileKey: key, profileName: browserHubName(row.profileName) ?? 'Chrome', label: browserProfileOptionLabel(row)}] : [];
      }));
    }, () => { if (current) setChromeFailed(true); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    const load = async () => {
      setLoading(true);
      setReadFailed(false);
      setRows([]);
      setImages(new Map());
      try {
        const result = await request({operation: 'spaces'});
        if (!current) return;
        const personal = (result.spaces ?? []).filter(row => row.targetId === BROWSER_HUB_TARGET);
        setRows(personal);
        for (const row of personal) {
          if (!current || document.hidden) break;
          if (!row.preview) continue;
          try {
            const {screenshot} = await request({operation: 'personal-preview', workspaceId: row.id, ...row.preview});
            if (current && !document.hidden && screenshot?.mimeType === 'image/jpeg') {
              const src = `data:image/jpeg;base64,${screenshot.data}`;
              setImages(previous => new Map(previous).set(row.sessionId, src));
            }
          } catch { /* The title and tab count remain usable if a page loses its preview. */ }
        }
      } catch { if (current) setReadFailed(true); }
      finally { if (current) setLoading(false); }
    };
    void load();
    return () => { current = false; };
  }, [request, revision]);

  return <dialog ref={dialog} className="browser-space-switcher" aria-labelledby={titleId} data-testid="browser-space-overview"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="browser-space-switcher-header">
      <div className="browser-space-switcher-heading">
        <LayoutGrid size={18} aria-hidden="true"/>
        <h2 id={titleId}>{t.title}</h2><span>{t.count(layout.spaces.length)}</span>
      </div>
      <div className="browser-space-switcher-actions">
        <button type="button" disabled={loading} onClick={() => setRevision(value => value + 1)} aria-label={t.refresh} title={t.refresh}><RotateCw size={16} aria-hidden="true"/></button>
        <button type="button" onClick={onClose} aria-label={t.close} title={t.close}><X size={19} aria-hidden="true"/></button>
      </div>
    </header>
    <div className="browser-space-switcher-body">
      {(error || readFailed || chromeFailed) && <div className="browser-space-switcher-errors" role="status">
        {error && <p>{error}</p>}{readFailed && <p>{t.readError}</p>}{chromeFailed && <p>{t.chromeError}</p>}
      </div>}
      <div className="browser-space-switcher-grid">
        {orderedSpaces.map(space => {
          const row = bySpace.get(space.id), selected = space.id === activeId;
          const host = pageHost(row?.url), title = row?.title || host;
          const src = images.get(space.id);
          // 「내 차례」 first: a Space waiting for the person is the one they must find (Ego Lite's 「Need your action」).
          const state = row?.connection === 'disconnected' ? t.owner.disconnected : row?.waiting ? t.waiting : row && t.owner[row.owner];
          const label = browserHubSpaceLabel(space, lang === 'ko' ? 'ko' : 'en');
          return <button key={space.id} type="button" className="browser-space-switcher-card" data-testid="browser-space-overview-card" data-space={space.id}
            aria-current={selected ? 'true' : undefined} onClick={() => onSelect(space.id)}>
            <span className="browser-space-switcher-card-heading"><strong>{label}</strong>{selected && <span>{t.current}</span>}</span>
            <span className="browser-space-switcher-preview">
              {src ? <img src={src} onError={() => setImages(previous => {
                const next = new Map(previous); next.delete(space.id); return next;
              })} alt="" draggable={false}/> : <span className="browser-space-switcher-placeholder"><Globe size={23} aria-hidden="true"/>{host || t.blank}</span>}
            </span>
            {title && <span className="browser-space-switcher-page" title={title}>{title}</span>}
            <span className="browser-space-switcher-meta"><span>{space.profileName}</span>{row && row.tabs > 0 && <span>{t.tabs(row.tabs)}</span>}{state && <span data-owner={row?.owner} data-waiting={row?.waiting ? 'true' : undefined}>{state}</span>}</span>
          </button>;
        })}
        <form className="browser-space-switcher-create" onSubmit={event => { event.preventDefault(); if (profile && !atLimit) onCreate(profile); }}>
          <label>{t.profile}
            <select value={profile?.profileKey ?? ''} onChange={event => setProfileKey(event.target.value)} disabled={atLimit}>
              {[false, true].map(linked => {
                const options = profiles.filter(choice => isLinkedChromeProfileKey(choice.profileKey) === linked);
                return options.length > 0 && <optgroup key={Number(linked)} label={linked ? t.chrome : t.local}>
                  {options.map(choice => <option key={choice.profileKey} value={choice.profileKey}>{choice.label}</option>)}
                </optgroup>;
              })}
            </select>
          </label>
          <button type="submit" disabled={!profile || atLimit}><Plus size={17} aria-hidden="true"/>{t.create}</button>
          {atLimit && <span>{t.limit}</span>}
        </form>
      </div>
    </div>
  </dialog>;
}

import {useCallback, useEffect, useRef, useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {loadProjectBrowserLayout,readProjectBrowserProfile,writeProjectBrowserProfile} from './ProjectBrowserProfile';
import type {BrowserHubLayout} from './browserHubSpaces';
import {readProgramBrowserEnvironments, writeProgramBrowserEnvironments, type ProgramBrowserEnvironments} from './programProfileBrowser';
import {ProgramProfileGoogleAccountsEditor, type RegisteredProfileGoogleAccount} from './ProgramProfileGoogleAccounts';
import {DEFAULT_PROGRAM_PROFILE_NAME, DEFAULT_PROGRAM_PROFILE_BROWSER_KEY, PROGRAM_PROFILE_PATH, type ProgramProfileGoogleAccounts, type LocalProgramProfile, type ProfileInvite, type ProfileProject, type ProfileRole} from './programProfileProtocol';

export type ProgramProfileView = {
  selected: string | null;
  projectIds: string[];
  profiles: LocalProgramProfile[];
  pending: Array<{id: string; origin: string}>;
  blocked: string[];
  defaultAccounts?: {localAccountSetId?: string; google?: ProgramProfileGoogleAccounts};
};
const empty: ProgramProfileView = {selected: null, projectIds: [], profiles: [], pending: [], blocked: []};
const request = (body: Record<string, unknown>) => terminalLocalRequest(PROGRAM_PROFILE_PATH, body);
const button = 'min-h-10 rounded-lg border border-[var(--line)] px-3 py-1';
const input = 'min-h-10 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] px-2';

export function useProgramProfiles(enabled: boolean) {
  const [view, setView] = useState<ProgramProfileView>(empty);
  const [loaded,setLoaded]=useState(!enabled);
  const [syncError, setSyncError] = useState('');
  const generation = useRef(0);
  const mutating = useRef(false);
  const run = useCallback(async (body: Record<string, unknown>) => {
    const current = ++generation.current;
    mutating.current = true;
    try {
      const reply = await request(body) as ProgramProfileView;
      if(current===generation.current){setView(reply);setLoaded(true);setSyncError('');}
      return reply;
    } catch (error) {
      const recovery = await request({operation:'list'}).catch(()=>null) as ProgramProfileView|null;
      if(recovery&&current===generation.current)setView(recovery);
      throw error;
    } finally {
      if(current===generation.current)mutating.current=false;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let retired = false;
    let pending = false;
    const refresh = async () => {
      if (pending || mutating.current || document.visibilityState === 'hidden') return;
      pending = true;
      const current = generation.current;
      const active = () => !retired && current === generation.current;
      try {
        const local = await request({operation: 'list'}) as ProgramProfileView;
        if (!active()) return;
        setView(local);
        setLoaded(true);
        if (local.selected) {
          try {
            const fresh = await request({operation: 'refresh', id: local.selected}) as ProgramProfileView;
            if (active()) {setView(fresh); setSyncError('');}
          } catch {
            const latest = await request({operation: 'list'}) as ProgramProfileView;
            if (active()) {setView(latest); setSyncError('프로필 동기화 대기 중');}
          }
        }
      } catch {
        if (active()) setSyncError('프로필 연결을 확인하는 중');
      } finally {pending = false;}
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {retired = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh);};
  }, [enabled]);
  return {view, run, syncError, loaded};
}

export function ProgramProfiles({view, run, close, onBrowserChange, openBrowser}: {
  view: ProgramProfileView;
  run: (body: Record<string, unknown>) => Promise<ProgramProfileView>;
  close: () => void;
  onBrowserChange: () => void;
  openBrowser: (key: string, layout: BrowserHubLayout) => Promise<void>;
}) {
  const active = view.profiles.find(profile => profile.id === view.selected);
  const accountConfig = active ?? (!view.selected ? view.defaultAccounts : undefined);
  const browserKey = view.selected ?? DEFAULT_PROGRAM_PROFILE_BROWSER_KEY;
  const projectAvailable = (id: string) => !view.selected || active?.local || view.projectIds.includes(id);
  const [mode,setMode] = useState<'choose'|'create'|'join'|'edit'|'create-local'|'rename-local'>('choose');
  const [origin,setOrigin] = useState('');
  const [name,setName] = useState('');
  const [rules,setRules] = useState('');
  const [opsMemoryId,setOpsMemoryId] = useState('');
  const [editor,setEditor] = useState<{id:string;revision:number}|null>(null);
  const [selectedProjects,setSelectedProjects] = useState<string[]>([]);
  const [projects,setProjects] = useState<ProfileProject[]>([]);
  const [inviteText,setInviteText] = useState('');
  const [invitation,setInvitation] = useState<ProfileInvite|null>(null);
  const [role,setRole] = useState<'reader'|'editor'>('editor');
  const [members,setMembers] = useState<Array<{device:string;role:ProfileRole}>>([]);
  const [browserLayout,setBrowserLayout] = useState<BrowserHubLayout>();
  const browserProfiles = browserLayout?.profiles;
  const browser = readProgramBrowserEnvironments(localStorage,browserKey);
  const [browserProject,setBrowserProject]=useState('');
  const [browserSettingsVersion,setBrowserSettingsVersion]=useState(0);
  const [googleEditor,setGoogleEditor] = useState<{profileId: string | null; accounts: RegisteredProfileGoogleAccount[]}>();
  const [accountSets,setAccountSets] = useState<Array<{id:string;name:string}>>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');

  const action = async (operation: () => Promise<void>) => {
    setBusy(true); setError(''); setNotice('');
    try {await operation();}
    catch (cause) {setError(cause instanceof Error ? cause.message : String(cause));}
    finally {setBusy(false);}
  };
  useEffect(() => {
    let retired = false;
    void request({operation:'projects'}).then(({projects}: {projects:ProfileProject[]})=>{
      if(!retired)setProjects([...new Map(projects.map(project=>[project.memoryId,project])).values()]);
    }).catch(()=>{if(!retired)setError('이 기기의 프로젝트 기억 목록을 읽지 못했습니다.');});
    return ()=>{retired=true;};
  }, []);

  const saveBrowser = (next: ProgramBrowserEnvironments) => void action(async()=>{
    const fresh = await loadProjectBrowserLayout();
    setBrowserLayout(fresh);
    const registered = new Set(fresh.profiles.map(profile=>profile.profileKey));
    writeProgramBrowserEnvironments(localStorage,browserKey,{
      primary:next.primary,
      secondary:next.secondary.filter(key=>registered.has(key)),
    },fresh);
    onBrowserChange();
  });

  const enterEditor = (profile?:LocalProgramProfile) => {
    setEditor(profile ? {id:profile.id,revision:profile.revision} : null);
    setName(profile?.value.name ?? '');
    setRules(profile?.value.rules ?? '');
    setOpsMemoryId(profile?.value.opsMemoryId ?? '');
    setSelectedProjects(profile?.value.projectMemoryIds ?? []);
    setMode(profile ? 'edit' : 'create');
  };

  return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onKeyDown={event=>{if(event.key==='Escape'&&!busy)close();}}>
    <section role="dialog" aria-modal="true" aria-label="프로그램 프로필" className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 text-[var(--ink)] shadow-xl">
      <header className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">프로그램 프로필</h2>
        <button className={button} autoFocus disabled={busy} onClick={close}>닫기</button>
      </header>
      <div className="min-h-0 space-y-3 overflow-auto text-sm">
        {error&&<p role="alert" className="text-amber-500">{error}</p>}
        {notice&&<p role="status">{notice}</p>}
        {mode==='choose'&&<>
          <label className="block">이 기기의 현재 프로필
            <select className={input} disabled={busy} value={view.selected??''} onChange={event=>{
              const id=event.target.value||null;
              void action(async()=>{await run({operation:'select',id});setMembers([]);setInvitation(null);setGoogleEditor(undefined);onBrowserChange();});
            }}>
              <option value="">{DEFAULT_PROGRAM_PROFILE_NAME} · 이 기기의 등록 프로젝트</option>
              {view.blocked.map(id=><option key={id} value={id} disabled>연결 권한 확인 필요 · {id.slice(0,8)}</option>)}
              {view.profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.value.name}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy} onClick={()=>{setName('');setGoogleEditor(undefined);setMode('create-local');}}>프로필 만들기</button>
            <button className={button} disabled={busy} onClick={()=>enterEditor()}>Tailscale 공유 프로필 만들기</button>
            <button className={button} disabled={busy} onClick={()=>setMode('join')}>초대 코드로 연결</button>
            {active?.local ? <button className={button} disabled={busy} onClick={()=>{setName(active.value.name);setMode('rename-local');}}>이름 변경</button>
              : active&&active.role!=='reader'&&<button className={button} disabled={busy} onClick={()=>enterEditor(active)}>편집</button>}
            {view.selected&&!active?.local&&<button className={button} disabled={busy} onClick={()=>void action(async()=>{await run({operation:'refresh',id:view.selected});})}>지금 동기화</button>}
          </div>
          {view.pending.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2">
            <span>연결 확인 대기 · {item.origin}</span>
            <button className={button} disabled={busy} onClick={()=>void action(async()=>{await run({operation:'retry',id:item.id});})}>같은 연결 확인</button>
            <button className={button} disabled={busy} onClick={()=>void action(async()=>{await run({operation:'discard-pending',id:item.id});})}>대기 항목 지우기</button>
          </div>)}
          {(!view.selected||active)&&<>
            <div className="flex flex-wrap items-end gap-2 border-t border-[var(--line)] pt-3">
              {accountSets?<label>이 기기의 계정 세트
                <select className={input} value={accountConfig?.localAccountSetId??''} disabled={busy} onChange={event=>{
                  const accountSetId=event.target.value||null;
                  void action(async()=>{await run({operation:'bind-account-set',id:view.selected,accountSetId});});
                }}>
                  <option value="">프로젝트 계정 설정 사용</option>
                  {accountConfig?.localAccountSetId&&!accountSets.some(set=>set.id===accountConfig.localAccountSetId)&&
                    <option value={accountConfig.localAccountSetId} disabled>계정 세트 다시 선택</option>}
                  {accountSets.map(set=><option key={set.id} value={set.id}>{set.name}</option>)}
                </select>
              </label>:<button className={button} disabled={busy} onClick={()=>void action(async()=>{
                const reply=await request({operation:'account-sets'}) as {accountSets:Array<{id:string;name:string}>};
                setAccountSets(reply.accountSets);
              })}>이 기기의 계정 세트 연결</button>}
            </div>
            <div className="space-y-2 border-t border-[var(--line)] pt-3">
              {googleEditor&&googleEditor.profileId===view.selected
                ? <ProgramProfileGoogleAccountsEditor key={view.selected??DEFAULT_PROGRAM_PROFILE_BROWSER_KEY}
                    value={accountConfig?.google} available={googleEditor.accounts} busy={busy} button={button} input={input}
                    close={()=>setGoogleEditor(undefined)} save={google=>void action(async()=>{
                      await run({operation:'bind-google-accounts',id:view.selected,google});
                      setGoogleEditor(undefined);
                    })}/>
                : <>
                    {accountConfig?.google&&<div>
                      <p>Google Workspace 기본 · {accountConfig.google.accounts.find(account=>account.id===accountConfig.google?.primary)?.alias}</p>
                      {accountConfig.google.accounts.length>1&&<p>보조 · {accountConfig.google.accounts.filter(account=>account.id!==accountConfig.google?.primary).map(account=>account.alias).join(', ')}</p>}
                    </div>}
                    <button className={button} disabled={busy} onClick={()=>void action(async()=>{
                      const reply=await request({operation:'google-accounts'}) as {accounts:RegisteredProfileGoogleAccount[]};
                      setGoogleEditor({profileId:view.selected, accounts:reply.accounts});
                    })}>Google Workspace 계정 {accountConfig?.google?'편집':'연결'}</button>
                  </>}
            </div>
            <div className="flex flex-wrap items-end gap-2 border-t border-[var(--line)] pt-3">
              {browserProfiles?<div className="w-full space-y-2">
                <div>
                  <label htmlFor="program-browser-primary">기본 브라우저 환경 및 키체인</label>
                  <select id="program-browser-primary" className={input} disabled={busy} value={browser.primary} onChange={event=>{
                    const primary = event.target.value;
                    const secondary = browser.secondary.filter(key=>key!==primary);
                    if (browser.primary && browserProfiles.some(profile=>profile.profileKey===browser.primary)) secondary.push(browser.primary);
                    saveBrowser({primary,secondary});
                  }}>
                    <option value="">워크룸 기본</option>
                    {browser.primary&&!browserProfiles.some(profile=>profile.profileKey===browser.primary)&&
                      <option value={browser.primary} disabled>기본 환경을 다시 선택해 주세요</option>}
                    {browserProfiles.map(profile=><option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}
                  </select>
                </div>
                {browser.secondary.length>0&&<div className="space-y-2">
                  <p>보조 브라우저 환경 및 키체인</p>
                  {browser.secondary.map(key=>{
                    const profile = browserProfiles.find(profile=>profile.profileKey===key);
                    return <div key={key} className="flex flex-wrap items-center gap-2">
                      <span>{profile?.profileName??'환경을 다시 선택해 주세요'}</span>
                      <button className={button} disabled={busy||!profile} onClick={()=>void action(async()=>{
                        await openBrowser(key,await loadProjectBrowserLayout());
                      })}>열기</button>
                      <button className={button} disabled={busy} onClick={()=>saveBrowser({
                        ...browser,secondary:browser.secondary.filter(id=>id!==key),
                      })}>연결 해제</button>
                    </div>;
                  })}
                </div>}
                {browserProfiles.some(profile=>profile.profileKey!==browser.primary&&!browser.secondary.includes(profile.profileKey))&&
                  <div>
                    <label htmlFor="program-browser-secondary">보조 브라우저 환경 추가</label>
                    <select id="program-browser-secondary" className={input} disabled={busy} value="" onChange={event=>{
                      if(event.target.value)saveBrowser({...browser,secondary:[...browser.secondary,event.target.value]});
                    }}>
                      <option value="">환경 선택</option>
                      {browserProfiles.filter(profile=>profile.profileKey!==browser.primary&&!browser.secondary.includes(profile.profileKey))
                        .map(profile=><option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}
                    </select>
                  </div>}
              </div>:<button className={button} disabled={busy} onClick={()=>void action(async()=>{setBrowserLayout(await loadProjectBrowserLayout());})}>브라우저 환경 및 키체인 지정</button>}
              {browserProfiles&&<label>프로젝트 전용 브라우저 환경
                <select className={input} value={projectAvailable(browserProject)?browserProject:''}
                  onChange={event=>setBrowserProject(event.target.value)}>
                  <option value="">프로젝트 선택</option>
                  {projects.filter(project=>!project.ops&&projectAvailable(project.id)).map(project=>
                    <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>}
              {browserProfiles&&browserProject&&projectAvailable(browserProject)&&<label>브라우저 환경
                <select key={browserSettingsVersion} className={input} disabled={busy}
                  value={readProjectBrowserProfile(localStorage,browserProject)} onChange={event=>{
                    const key=event.target.value;
                    void action(async()=>{
                      writeProjectBrowserProfile(localStorage,browserProject,key,await loadProjectBrowserLayout());
                      setBrowserSettingsVersion(version=>version+1);
                    });
                  }}>
                  <option value="">프로젝트 기본 환경</option>
                  {readProjectBrowserProfile(localStorage,browserProject)&&
                    !browserProfiles.some(profile=>profile.profileKey===readProjectBrowserProfile(localStorage,browserProject))&&
                    <option value={readProjectBrowserProfile(localStorage,browserProject)} disabled>프로필을 다시 선택해 주세요</option>}
                  {browserProfiles.map(profile=><option key={profile.profileKey} value={profile.profileKey}>{profile.profileName}</option>)}
                </select>
              </label>}
            </div>
            {active?.role==='owner'&&!active.local&&<div className="space-y-2 border-t border-[var(--line)] pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <label>새 기기 권한
                  <select className={input} value={role} onChange={event=>setRole(event.target.value as 'reader'|'editor')}>
                    <option value="editor">조회 및 편집</option><option value="reader">조회</option>
                  </select>
                </label>
                <button className={button} disabled={busy} onClick={()=>void action(async()=>{
                  const reply=await request({operation:'invite',id:active.id,role}) as {invite:ProfileInvite};
                  setInvitation(reply.invite);
                })}>일회용 초대 만들기</button>
                <button className={button} disabled={busy} onClick={()=>void action(async()=>{
                  const reply=await request({operation:'members',id:active.id}) as {members:typeof members};
                  setMembers(reply.members);
                })}>연결한 기기 보기</button>
              </div>
              {invitation?.profileId===active.id&&<button className={button} onClick={()=>void action(async()=>{
                await navigator.clipboard.writeText(JSON.stringify(invitation));setInvitation(null);
                setNotice('초대 코드를 복사했습니다. 같은 Tailscale 계정으로 연결할 기기의 아젠투지에 입력하세요. 이 코드는 한 번만 사용할 수 있습니다.');
              })}>초대 코드 복사</button>}
              {members.map(member=><div key={member.device} className="flex items-center gap-2">
                <span>{member.device.slice(0,8)} · {member.role==='owner'?'소유 기기':member.role==='editor'?'편집':'조회'}</span>
                {member.role!=='owner'&&<button className={button} disabled={busy} onClick={()=>void action(async()=>{
                  const reply=await request({operation:'revoke',id:active.id,revokeDevice:member.device}) as {members:typeof members};
                  setMembers(reply.members);
                })}>접근 해제</button>}
              </div>)}
            </div>}
          </>}
        </>}
        {(mode==='create-local'||mode==='rename-local')&&<form className="space-y-3" onSubmit={event=>{
          event.preventDefault();
          void action(async()=>{
            await run(mode==='rename-local'?{operation:'rename-local',id:view.selected,name}:{operation:'create-local',name});
            setBrowserProject('');
            setMode('choose');
            onBrowserChange();
          });
        }}>
          <label className="block">프로필 이름<input required maxLength={70} className={input} value={name} onChange={event=>setName(event.target.value)}/></label>
          <button type="submit" className={button} disabled={busy}>저장</button>{' '}
          <button type="button" className={button} disabled={busy} onClick={()=>setMode('choose')}>돌아가기</button>
        </form>}
        {(mode==='create'||mode==='edit')&&<form className="space-y-3" onSubmit={event=>{
          event.preventDefault();
          void action(async()=>{
            const value={name,projectMemoryIds:selectedProjects,...(opsMemoryId?{opsMemoryId}:{}),...(rules.trim()?{rules}:{} )};
            await run(editor?{operation:'edit',id:editor.id,expectedRevision:editor.revision,value}:{operation:'create',origin,value});
            setMode('choose');
          });
        }}>
          {mode==='create'&&<label className="block">Tailscale Serve 주소<input required className={input} placeholder="https://프로필서버.tailnet.ts.net" value={origin} onChange={e=>setOrigin(e.target.value)}/></label>}
          <label className="block">프로필 이름<input required maxLength={70} className={input} value={name} onChange={e=>setName(e.target.value)}/></label>
          <label className="block">이 프로그램 프로필의 기준<textarea className={input} rows={3} maxLength={1600}
            value={rules} onChange={event=>setRules(event.target.value)}/></label>
          <label className="block">OPS 운영기억
            <select className={input} value={opsMemoryId} onChange={event=>setOpsMemoryId(event.target.value)}>
              <option value="">OPS 연결 없음</option>
              {opsMemoryId&&!projects.some(project=>project.ops&&project.memoryId===opsMemoryId)&&
                <option value={opsMemoryId} disabled>다른 기기에서 연결한 OPS</option>}
              {projects.filter(project=>project.ops).map(project=><option key={project.memoryId} value={project.memoryId}>{project.name}</option>)}
            </select>
          </label>
          <fieldset>
            <legend>연결할 프로젝트 기억</legend>
            {projects.filter(project=>!project.ops).map(project=><label className="flex items-center gap-2 py-1" key={project.memoryId}>
              <input type="checkbox" checked={selectedProjects.includes(project.memoryId)} onChange={event=>{
                const checked=event.target.checked;
                setSelectedProjects(previous=>checked?[...previous,project.memoryId]:previous.filter(id=>id!==project.memoryId));
              }}/>{project.name}
            </label>)}
            {selectedProjects.filter(id=>!projects.some(project=>project.memoryId===id)).length>0&&
              <p>이 기기에 등록되지 않은 기존 프로젝트 연결도 유지됩니다.</p>}
            {!projects.length&&<p>기억이 초기화된 등록 프로젝트가 없습니다.</p>}
          </fieldset>
          <button type="submit" className={button} disabled={busy}>저장</button>{' '}
          <button type="button" className={button} disabled={busy} onClick={()=>setMode('choose')}>돌아가기</button>
        </form>}
        {mode==='join'&&<form className="space-y-3" onSubmit={event=>{
          event.preventDefault();
          void action(async()=>{await run({operation:'join',invite:JSON.parse(inviteText)});setInviteText('');setMode('choose');});
        }}>
          <label className="block">일회용 초대 코드<textarea className={input} rows={3} maxLength={1000} required value={inviteText} onChange={event=>setInviteText(event.target.value)} spellCheck={false} autoComplete="off"/></label>
          <button className={button} disabled={busy}>연결</button>{' '}
          <button type="button" className={button} disabled={busy} onClick={()=>{setInviteText('');setMode('choose');}}>돌아가기</button>
        </form>}
      </div>
    </section>
  </div>;
}

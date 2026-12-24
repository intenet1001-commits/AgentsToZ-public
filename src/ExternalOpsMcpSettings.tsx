import {useEffect,useRef,useState} from 'react';
import {writeOnboardingClipboard} from './onboardingClipboard';
import {externalOpsMcpSettings} from './qrRemoteControlClient';
import {externalOpsServerTitle,nextExternalOpsSetup} from './externalOpsMcpTitle';

type Setup = Awaited<ReturnType<typeof externalOpsMcpSettings>>;
const PROBE_MESSAGE: Record<NonNullable<Setup['probe']>, string> = {
  ready: '이 기기에서 HTTPS로 인증 요청과 다른 경로의 차단을 확인했습니다. Vooy에서 목록을 열어 실제 연결을 확인하세요.',
  unconfigured: '유효한 연결 정보가 없습니다. HTTPS 주소와 발급 상태를 확인하세요.',
  'local-unavailable': '이 기기의 전용 MCP 포트가 응답하지 않습니다. 아젠투지의 OPS 연결을 확인하세요.',
  'https-unreachable': '이 기기에서 HTTPS 주소에 접속하지 못했습니다. 프록시, 도메인과 인증서를 확인하세요.',
  'wrong-route': 'HTTPS 응답이 전용 MCP 경로와 일치하지 않습니다. 프록시가 /mcp를 그대로 전달하는지 확인하세요.',
  changed: '검사 중 연결 설정이 바뀌었습니다. 현재 주소로 다시 확인하세요.',
  busy: '이 기기에서 이미 연결을 확인하고 있습니다.',
};
const button = 'helpdesk-button min-h-10';
const errorText = (error: unknown) => error instanceof Error ? error.message : '연결 설정을 읽지 못했습니다.';

export function ExternalOpsMcpSettings({reveal}:{reveal?:number}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const heading = useRef<HTMLElement>(null);
  const bearerCopy = useRef<HTMLButtonElement>(null);
  const generation = useRef(0);
  const [setup, setSetup] = useState<Setup>();
  const [host, setHost] = useState('');
  const [projectId,setProjectId] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [replace, setReplace] = useState(false);

  useEffect(() => {
    if (reveal === undefined || !disclosure.current) return;
    disclosure.current.open = true;
    heading.current?.focus();
  }, [reveal]);

  useEffect(() => {
    if (setup?.token) bearerCopy.current?.focus();
  }, [setup?.token]);

  async function manage(operation: 'status' | 'issue' | 'revoke' | 'probe') {
    const run = ++generation.current;
    setBusy(true);
    setNotice('');
    try {
      const next = await externalOpsMcpSettings(operation === 'issue' ? {operation, host: host.trim().toLowerCase(), ...(projectId?{projectId}:{})} : {operation});
      if (run !== generation.current) return;
      if (operation === 'probe') {
        setNotice(next.probe && Object.hasOwn(PROBE_MESSAGE, next.probe) ? PROBE_MESSAGE[next.probe] : 'HTTPS 검사 결과를 확인하지 못했습니다.');
        return;
      }
      setSetup(previous=>nextExternalOpsSetup(previous,next,operation));
      if(operation!=='issue')setProjectId(next.projectId??'');
      setReplace(false);
      if (next.url) setHost(new URL(next.url).hostname);
      if (operation === 'revoke') {
        heading.current?.focus();
        setNotice('외부 MCP 연결을 해제했습니다.');
      }
    } catch (error) { if (run === generation.current) setNotice(errorText(error)); }
    finally { if (run === generation.current) setBusy(false); }
  }

  async function copy(text: string, message: string) {
    setNotice(await writeOnboardingClipboard(text) ? message : '복사하지 못했습니다. 다시 시도하세요.');
  }

  return <details ref={disclosure} className="mt-2 rounded-lg border border-[var(--line)] p-3" onToggle={event => {
    setOpen(event.currentTarget.open);
    if (event.currentTarget.open) void manage('status');
    else {generation.current++; setSetup(undefined); setReplace(false); setBusy(false); setNotice('');}
  }}>
    <summary ref={heading} className="cursor-pointer font-semibold">Vooy 등 외부 앱 연결</summary>
    {open && <div className="mt-3 space-y-3 text-sm" aria-busy={busy}>
      <p>Vooy에 이 기기를 한 번 연결하면 접근 가능한 개별 OPS, 아젠투지 대화의 현재 선임 또는 전체 OPS에 읽기 전용 질문을 보낼 수 있습니다. 연결을 발급할 때 프로젝트 하나의 기존 세션 조회·지시·중단을 허용할 수도 있습니다.</p>
      {setup?.available === false && <p>이 기기의 인증된 OPS 수신 연결부터 준비하세요.</p>}
      {setup?.url && <div className="space-y-2">
        <p data-testid="external-ops-mcp-server-name">외부 앱에 보이는 이름 · {externalOpsServerTitle(setup.deviceLabel)}{setup.deviceLabel ? ' (이 Mac)' : ''}</p>
        <code className="block break-all select-all" data-testid="external-ops-mcp-address">{setup.url}</code>
        {setup.projectId&&<p>세션 제어 프로젝트 · {setup.projects?.find(project=>project.id===setup.projectId)?.name??'등록을 확인하세요'}</p>}
        <button type="button" className={button} onClick={() => void copy(setup.url!, 'MCP 주소를 복사했습니다.')}>MCP 주소 복사</button>
        <button type="button" className={button} aria-disabled={busy} onClick={() => {
          if (!busy) void manage('probe');
        }}>HTTPS 연결 확인</button>
        <p data-testid="external-ops-mcp-lifetime">{setup.expiresAt
          ? `만료 ${new Date(setup.expiresAt).toLocaleDateString()} · 「토큰 다시 발급」하면 만료 없이 유지됩니다.`
          : '만료 없음 · 「연결 해제」나 「토큰 다시 발급」 전까지 유지됩니다.'}</p>
        {setup.url.endsWith('.trycloudflare.com/mcp') && <p>임시 HTTPS 주소입니다. 시험용 터널을 종료하면 연결이 끊깁니다.</p>}
        <p>Vooy의 「사용자 지정 MCP」에 이 주소를 붙여 넣고 인증에 Bearer 토큰을 선택하세요.</p>
        {setup.token
          ? <button ref={bearerCopy} type="button" className={button} onClick={() => void copy(setup.token!, 'Bearer 토큰을 복사했습니다.')}>Bearer 토큰 복사</button>
          : <p>Bearer 토큰은 발급할 때 복사할 수 있습니다. 보관한 토큰이 없으면 「토큰 다시 발급」을 사용하세요.</p>}
      </div>}
      {(!setup?.url || replace) && <form className="space-y-2" onSubmit={event => {event.preventDefault(); void manage('issue');}}>
        <label className="block">외부 앱에서 접속할 HTTPS 서버 도메인
          <input className="mt-1 block w-full rounded border border-[var(--line)] px-2 py-2" required maxLength={253} value={host}
            placeholder="my-mac.example.ts.net" spellCheck={false} autoComplete="off" onChange={event => setHost(event.target.value)}/>
        </label>
        <label className="block">세션 제어를 허용할 프로젝트
          <select className="mt-1 block w-full rounded border border-[var(--line)] px-2 py-2" value={projectId} onChange={event=>setProjectId(event.target.value)}>
            <option value="">OPS 읽기 전용 질문만 허용</option>
            {setup?.projects?.map(project=><option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <p>HTTPS 프록시에서 이 기기의 전용 포트 32142로 전달하세요.</p>
        {replace && <p>다시 발급하면 기존 토큰으로 질문 결과를 조회하거나 세션을 제어할 수 없습니다.</p>}
        <button type="submit" className={button} disabled={busy || setup?.available !== true}>연결 정보 발급</button>
        {replace && <button type="button" className={button} onClick={() => setReplace(false)}>취소</button>}
      </form>}
      {setup?.url && !replace && <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy} onClick={() => setReplace(true)}>토큰 다시 발급</button>
        <button type="button" className={button} disabled={busy} onClick={() => void manage('revoke')}>연결 해제</button>
      </div>}
      {notice && <p role="status">{notice}</p>}
    </div>}
  </details>;
}

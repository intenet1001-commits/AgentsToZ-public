import {useEffect, useRef, useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {readHermesVariants} from './hermesVariantsClient';
import {cliAccountId, cliAccountLabel} from './cliAccountProtocol';
import {EXTERNAL_PROVIDER_APPS_PATH} from './externalProviderApps';
import {
  HERMES_SIGN_IN_PATH, HERMES_SIGN_IN_POLL_LIMIT_MS, HERMES_SIGN_IN_POLL_MS, HERMES_SIGN_IN_STATE_LABEL,
  hermesSignInItems, hermesSignInManualCommand, normalizeHermesSignInView,
  type HermesSignInItem, type HermesSignInState, type HermesSignInVariant, type HermesSignInView,
} from './hermesSignIn';

export type HermesSignInTransport = (body: Record<string, unknown>) => Promise<unknown>;
const local: HermesSignInTransport = body => terminalLocalRequest(HERMES_SIGN_IN_PATH, body);
const small = 'min-h-[36px] rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs disabled:opacity-50';
const primary = 'min-h-[36px] rounded-lg border border-transparent bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] disabled:opacity-50';
const failure = (error: unknown) => error instanceof Error && error.message ? error.message : 'Hermes 로그인 상태를 확인하지 못했습니다. 다시 확인을 눌러 주세요.';

/**
 * 「Hermes 로그인」 (src/hermesSignIn.ts): for 「Hermes · Claude」·「Hermes · Codex」·「Hermes · Antigravity」, whether this Mac's
 * Hermes can use that provider now, and a button that opens a Terminal running Hermes's own OAuth command so the person
 * signs in in their browser. This screen never shows, reads or types a code or token; after the Terminal opens it reads
 * the state again every few seconds (and on 「다시 확인」) until the row is signed in, then refreshes every launch list.
 */
export function HermesSignInPanel({transport = local, compact = false, registeredAccounts = false}: {transport?: HermesSignInTransport; compact?: boolean; registeredAccounts?: boolean}) {
  const [view, setView] = useState<HermesSignInView | null>(null), [error, setError] = useState('');
  const [busy, setBusy] = useState<HermesSignInVariant | 'check' | null>(null);
  const [waiting, setWaiting] = useState<{variant: HermesSignInVariant; until: number} | null>(null);
  const [note, setNote] = useState('');
  const alive = useRef(true), generation = useRef(0);
  const read = async (fresh: boolean) => {
    const epoch = ++generation.current;
    try {
      const answer = await transport({operation: 'status', ...(fresh ? {fresh: true} : {})}) as {hermesSignIn?: unknown} | null;
      const next = normalizeHermesSignInView(answer?.hermesSignIn);
      if (alive.current && epoch === generation.current) { setView(next); setError(''); }
      return next;
    } catch (e) {
      if (alive.current && epoch === generation.current) setError(failure(e));
      return null;
    }
  };
  useEffect(() => { alive.current = true; void read(false); return () => { alive.current = false; generation.current++; }; }, [transport]);
  // After a sign-in Terminal opened: read again until that row is usable, or give up quietly after the limit.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (Date.now() > waiting.until) { setWaiting(null); return; }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void read(true).then(next => {
        if (!next || !alive.current) return;
        const row = next.items.find(item => item.variant === waiting.variant);
        if (row?.state === 'usable') {
          setWaiting(null);
          setNote(`✓ ${row.label} 로그인을 확인했습니다. 이제 워크룸·외부 터미널에서 고를 수 있습니다.`);
          void readHermesVariants(true);
        }
      });
    }, HERMES_SIGN_IN_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting?.variant, waiting?.until]);

  async function signIn(variant: HermesSignInVariant) {
    if (busy) return;
    setBusy(variant); setNote(''); setError('');
    try {
      await transport({operation: 'sign-in', variant});
      if (!alive.current) return;
      setWaiting({variant, until: Date.now() + HERMES_SIGN_IN_POLL_LIMIT_MS});
      setNote(variant === 'codex'
        ? '터미널을 열었습니다. 터미널에 나온 OpenAI 주소를 열고, 같은 화면의 기기 코드를 직접 입력해 로그인을 마치세요. 끝나면 여기서 자동으로 다시 확인합니다.'
        : '터미널을 열었습니다. 브라우저의 Claude 로그인 화면에서 승인하고, 안내가 나오면 터미널에 직접 붙여넣어 마치세요. 끝나면 여기서 자동으로 다시 확인합니다.');
    } catch (e) { if (alive.current) setError(failure(e)); }
    finally { if (alive.current) setBusy(null); }
  }
  async function recheck() {
    if (busy) return;
    setBusy('check'); setNote('');
    const next = await read(true);
    if (alive.current) setBusy(null);
    if (next && waiting && next.items.find(item => item.variant === waiting.variant)?.state === 'usable') { setWaiting(null); void readHermesVariants(true); }
    else if (next) void readHermesVariants(true);
  }

  const shown = view ?? hermesSignInItems(null, {terminal: false});
  return <section className="space-y-2" data-testid="hermes-sign-in" aria-labelledby="hermes-sign-in-title">
    <div>
      <h4 id="hermes-sign-in-title" className={compact ? 'text-sm font-semibold' : 'font-semibold'}>Hermes 로그인</h4>
      <p className="mt-1 text-xs leading-5 text-[var(--ink-3)]">Hermes의 Claude·Codex 로그인은 터미널에서 시작하고 공식 브라우저 화면에서 마칩니다. 코드·토큰은 아젠투지가 보지도 저장하지도 않습니다.{registeredAccounts && ' 등록 계정마다 Hermes 로그인을 연결하고 열 수 있습니다.'}</p>
    </div>
    {!view && !error && <p className="text-xs text-[var(--ink-3)]" role="status">Hermes 로그인 상태를 확인하는 중…</p>}
    {view && <ul className="space-y-2">{shown.items.map(item => {
      const manual = !view.terminal && item.variant !== 'antigravity' ? hermesSignInManualCommand(item.variant) : null;
      const pending = waiting?.variant === item.variant;
      return <li key={item.variant} className="space-y-1 rounded-lg border border-[var(--line)] px-3 py-2 text-xs" data-testid={`hermes-sign-in-${item.variant}`} data-state={item.state}>
        <p><strong>{item.label}</strong>{item.provider && <span className="text-[var(--ink-3)]"> · {item.provider}</span>} · <span data-testid={`hermes-sign-in-state-${item.variant}`}>{pending ? '로그인 기다리는 중…' : HERMES_SIGN_IN_STATE_LABEL[item.state]}</span></p>
        {item.reason && item.state !== 'usable' && <p className="break-words leading-5 text-[var(--ink-2)]">{item.reason}</p>}
        {item.canSignIn && <div className="flex flex-wrap gap-2">
          <button type="button" className={item.state === 'usable' ? small : primary} data-testid={`hermes-sign-in-button-${item.variant}`} disabled={busy !== null}
            onClick={() => void signIn(item.variant)}>{busy === item.variant ? '터미널 여는 중…' : item.state === 'usable' ? '다른 계정 추가' : item.state === 'needs-sign-in' ? '다시 로그인' : '로그인'}</button>
        </div>}
        {manual && <p className="leading-5">이 기기에서는 터미널에서 직접 실행하세요: <code className="select-all">{manual}</code></p>}
        {registeredAccounts && view.terminal && item.variant !== 'antigravity' && <RegisteredAccountPicker variant={item.variant} transport={transport}/>}
      </li>;
    })}</ul>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={small} data-testid="hermes-sign-in-recheck" disabled={busy !== null} onClick={() => void recheck()}>{busy === 'check' ? '확인 중…' : waiting ? '로그인 끝났어요 · 다시 확인' : '다시 확인'}</button>
    </div>
    {note && <p role="status" className="break-words text-xs leading-5" data-testid="hermes-sign-in-note">{note}</p>}
    {error && <p role="status" className="break-words text-xs leading-5 text-[var(--danger)]">{error}</p>}
  </section>;
}

interface RegisteredAccount { id: string; label: string; identity?: string }
type AccountResult = { state?: HermesSignInState; awaiting?: boolean; opened?: boolean; unconfirmed?: boolean; command?: string };

function RegisteredAccountPicker({variant, transport}: {variant: HermesSignInItem['variant']; transport: HermesSignInTransport}) {
  const [expanded, setExpanded] = useState(false), [accounts, setAccounts] = useState<RegisteredAccount[] | null>(null);
  const [accountId, setAccountId] = useState(''), [result, setResult] = useState<AccountResult | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const generation = useRef(0);

  useEffect(() => {
    if (!expanded) return;
    let current = true;
    setAccounts(null);
    void transport({operation: 'registered-list', variant}).then(value => {
      if (!current) return;
      const rows = (value as {accounts?: unknown} | null)?.accounts;
      if (!Array.isArray(rows)) throw new Error('등록 계정 목록을 확인하지 못했습니다.');
      const valid = rows.flatMap((row): RegisteredAccount[] => {
        if (!row || !cliAccountId(row.id) || !cliAccountLabel(row.label)) return [];
        return [{id: row.id, label: row.label, ...(typeof row.identity === 'string' && row.identity.length <= 200 ? {identity: row.identity} : {})}];
      });
      setAccounts(valid);
      setAccountId(id => valid.some(item => item.id === id) ? id : '');
    }).catch(error => { if (current) setMessage(failure(error)); });
    return () => { current = false; };
  }, [expanded, transport, variant]);

  async function act(operation: 'registered-status' | 'registered-sign-in' | 'registered-open' | 'registered-open-omh' | 'registered-omher-command', id = accountId) {
    if (!id) return;
    const run = ++generation.current;
    setBusy(true); setMessage('');
    try {
      const answer = await transport({operation, variant, accountId: id}) as AccountResult;
      if (run !== generation.current) return;
      if (!answer || !answer.state || !Object.hasOwn(HERMES_SIGN_IN_STATE_LABEL, answer.state)) throw new Error('이 계정의 Hermes 상태를 확인하지 못했습니다.');
      setResult(answer);
      if (operation === 'registered-sign-in' && answer.opened) setMessage('터미널이 열렸습니다. 브라우저에서 선택한 등록 계정으로 승인한 뒤 「상태 확인」을 누르세요.');
      if (operation === 'registered-open' && answer.opened) setMessage('이 계정의 Hermes를 새 터미널에서 열었습니다.');
      if (operation === 'registered-open-omh' && answer.opened) setMessage('이 계정의 oh-my-hermes를 새 터미널에서 열었습니다.');
      if (answer.unconfirmed) setMessage('터미널이 열렸는지 확인하지 못했습니다. 다시 누르기 전에 열린 터미널을 확인하세요.');
    } catch (error) {
      if (run === generation.current) { setResult(null); setMessage(failure(error)); }
    } finally { if (run === generation.current) setBusy(false); }
  }

  async function openOmher(command: string) {
    setBusy(true); setMessage('');
    try {
      const copied = await navigator.clipboard.writeText(command).then(() => true, () => false);
      const answer = await terminalLocalRequest(EXTERNAL_PROVIDER_APPS_PATH, {app: 'omher'}) as {launch?: string};
      if (answer.launch !== 'app-requested') setMessage('omher 앱이 열렸는지 확인해 주세요.');
      else setMessage(copied ? 'omher에서 새 Terminal을 열고 복사된 명령을 붙여넣으세요.' : '실행 명령을 직접 복사한 뒤 omher의 새 Terminal에 붙여넣으세요.');
    } catch (error) { setMessage(failure(error)); }
    finally { setBusy(false); }
  }

  const account = accounts?.find(item => item.id === accountId);
  return <details data-testid={`hermes-registered-${variant}`} className="rounded-md border border-[var(--line)] p-2" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">등록 계정으로 Hermes 사용</summary>
    {expanded && <div className="mt-2 space-y-2">
      <p>처음 한 번 공식 브라우저 화면에서 같은 계정으로 승인하세요. 이후 이 목록에서 계정을 바꿔 각 계정의 Hermes를 열 수 있습니다.</p>
      <label className="block">등록 계정
        <select aria-label={`Hermes ${variant === 'claude' ? 'Claude' : 'Codex'} 등록 계정`} value={accountId} className="mt-1 block min-h-[36px] w-full rounded-md border border-[var(--line)] bg-[var(--bg-input)] px-2"
          disabled={!accounts?.length || busy} onChange={event => { const id = event.target.value; setAccountId(id); setResult(null); setMessage(''); if (id) void act('registered-status', id); }}>
          <option value="">계정 선택</option>
          {accounts?.map(item => <option key={item.id} value={item.id}>{item.label}{item.identity ? ` · ${item.identity}` : ''}</option>)}
        </select>
      </label>
      {result && <p role="status">{account?.label} · {result.state === 'usable' ? 'Hermes OAuth 연결됨' : result.awaiting ? '브라우저 승인 기다리는 중' : HERMES_SIGN_IN_STATE_LABEL[result.state!]}</p>}
      <div className="flex flex-wrap gap-2">
        {result?.state === 'usable'
          ? <button type="button" className={primary} disabled={busy || !account} onClick={() => void act('registered-open')}>이 계정으로 Hermes 열기</button>
          : <button type="button" className={primary} disabled={busy || !account || result?.state === 'unknown' || result?.awaiting === true}
            onClick={() => void act('registered-sign-in')}>Hermes OAuth 연결</button>}
        <button type="button" className={small} disabled={busy || !account} onClick={() => void act('registered-status')}>상태 확인</button>
        {result?.state === 'usable' && <>
          <button type="button" className={small} disabled={busy || !account}
            onClick={() => void act('registered-open-omh')}>이 계정으로 OMH 터미널 열기</button>
          <button type="button" className={small} disabled={busy || !account}
            onClick={() => void act('registered-omher-command')}>omher 앱에서 사용</button>
        </>}
      </div>
      {result?.state === 'usable' && result.command && <div className="space-y-2 rounded-md border border-[var(--line)] p-2">
        <p>omher의 새 세션에서 작업 폴더와 Terminal을 고른 뒤 이 명령을 실행하세요.</p>
        <input aria-label="선택한 계정의 omher 실행 명령" className="h-8 w-full rounded border border-[var(--line)] bg-[var(--bg-input)] px-2 font-mono" readOnly value={result.command} onFocus={event => event.currentTarget.select()}/>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={small} onClick={() => void navigator.clipboard.writeText(result.command!).then(
            () => setMessage('이 계정의 omher 실행 명령을 복사했습니다.'), () => setMessage('실행 명령 입력칸에서 직접 복사해 주세요.'))}>실행 명령 복사</button>
          <button type="button" className={small} disabled={busy} onClick={() => void openOmher(result.command!)}>명령 복사하고 omher 열기</button>
        </div>
      </div>}
      {message && <p role="status">{message}</p>}
    </div>}
  </details>;
}

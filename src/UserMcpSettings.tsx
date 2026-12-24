import { useEffect, useState } from 'react';
import { terminalLocalRequest } from './aiTerminalClient';
import { USER_MCP_PATH, type UserMcpConnection } from './userMcpConnections';
import type { Lang } from './i18n';

const copy = {
  ko: {
    title: '사용자 MCP',
    help: '이 Mac의 Codex에 MCP 서버를 추가합니다. 새 Codex 세션에서 사용할 수 있습니다.',
    name: '연결 이름',
    url: 'MCP 서버 주소',
    token: '토큰 환경 변수 (선택)',
    add: 'Codex에 추가',
    remove: '연결 제거',
    confirm: '선택한 MCP 연결을 제거할까요?',
    cancel: '취소',
    noRows: '등록된 사용자 MCP가 없습니다.',
    pending: 'Codex 설정을 확인하고 있습니다.',
    refresh: '목록 새로고침',
    done: 'Codex 설정에 적용했습니다.',
    failed: 'MCP 연결을 확인하지 못했습니다.',
    off: '사용 중지됨',
  },
  en: {
    title: 'Custom MCP',
    help: 'Add an MCP server to Codex on this Mac. It will be available in new Codex sessions.',
    name: 'Connection name',
    url: 'MCP server URL',
    token: 'Token environment variable (optional)',
    add: 'Add to Codex',
    remove: 'Remove connection',
    confirm: 'Remove this MCP connection?',
    cancel: 'Cancel',
    noRows: 'No custom MCP connections are registered.',
    pending: 'Checking Codex configuration.',
    refresh: 'Refresh list',
    done: 'Applied to the Codex configuration.',
    failed: 'Could not check the MCP connection.',
    off: 'Disabled',
  },
};

type SettingsRequest =
  | { operation: 'list' }
  | { operation: 'add'; name: string; url: string; bearerVariable?: string }
  | { operation: 'remove'; name: string; url: string };

function request(body: SettingsRequest, signal?: AbortSignal) {
  return terminalLocalRequest(USER_MCP_PATH, body, signal) as Promise<{ connections: UserMcpConnection[] }>;
}

const control = 'min-h-10 rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2 text-sm disabled:opacity-50';

export function UserMcpSettings({ language }: { language: Lang }) {
  const t = language === "ko" ? copy.ko : copy.en;
  const [rows, setRows] = useState<UserMcpConnection[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [variable, setVariable] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    void request({ operation: 'list' }, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) setRows(result.connections);
      })
      .catch(error => {
        if (!abort.signal.aborted) setError(error instanceof Error ? error.message : '');
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });
    return () => abort.abort();
  }, []);

  async function run(body: SettingsRequest) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await request(body);
      setRows(result.connections);
      setRemoving(null);
      if (body.operation === 'add') {
        setName('');
        setUrl('');
        setVariable('');
      }
      setSaved(body.operation !== 'list');
    } catch (error) {
      setError(error instanceof Error ? error.message : '');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-[var(--line)] p-3" aria-labelledby="user-mcp-settings-title" data-testid="user-mcp-settings">
      <div>
        <h3 id="user-mcp-settings-title" className="text-sm font-semibold">{t.title}</h3>
        <p className="text-xs leading-5 text-[var(--ink-3)]">{t.help}</p>
      </div>
      <form className="grid gap-2" onSubmit={event => {
        event.preventDefault();
        const bearerVariable = variable.trim();
        void run({
          operation: 'add',
          name: name.trim(),
          url: url.trim(),
          ...(bearerVariable ? { bearerVariable } : {}),
        });
      }}>
        <label className="grid gap-1 text-xs">
          {t.name}
          <input className={control} autoCapitalize="none" maxLength={40} required value={name} onChange={event => setName(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">
          {t.url}
          <input className={control} type="url" inputMode="url" autoCapitalize="none" maxLength={2048} required value={url} onChange={event => setUrl(event.target.value)} />
        </label>
        <label className="grid gap-1 text-xs">
          {t.token}
          <input className={control} autoCapitalize="characters" maxLength={80} value={variable} onChange={event => setVariable(event.target.value)} placeholder="MCP_ACCESS_TOKEN" />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={control} disabled={busy}>{t.add}</button>
          <button type="button" className={control} disabled={busy} onClick={() => void run({ operation: 'list' })}>{t.refresh}</button>
        </div>
      </form>
      {rows && (rows.length > 0 ? (
        <ul className="divide-y divide-[var(--line)]">
          {rows.map(row => (
            <li key={row.name} className="grid gap-2 py-2">
              <strong className="text-sm">{row.name}{!row.active && <small> · {t.off}</small>}</strong>
              <span className="break-all text-xs text-[var(--ink-3)]">{row.url}</span>
              {removing === row.name ? (
                <>
                  <p className="text-xs">{t.confirm}</p>
                  <div className="flex gap-2">
                    <button type="button" className={control} disabled={busy} onClick={() => void run({ operation: 'remove', name: row.name, url: row.url })}>{t.remove}</button>
                    <button type="button" className={control} disabled={busy} onClick={() => setRemoving(null)}>{t.cancel}</button>
                  </div>
                </>
              ) : (
                <button type="button" className={control + ' justify-self-start'} disabled={busy} onClick={() => setRemoving(row.name)}>{t.remove}</button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[var(--ink-3)]">{t.noRows}</p>
      ))}
      {(busy || saved) && <p role="status" className="text-xs">{busy ? t.pending : t.done}</p>}
      {error !== null && <p role="alert" className="text-xs text-[var(--error)]">{error || t.failed}</p>}
    </section>
  );
}

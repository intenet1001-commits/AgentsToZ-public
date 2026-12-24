import { host, useValue } from '@hermes/plugin-sdk';
import { useEffect, useRef, useState } from 'react';
import { jsx } from 'react/jsx-runtime';

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const MODEL = /^[a-z0-9][a-z0-9._/-]{1,55}$/;
const PROVIDER = /^[a-z0-9][a-z0-9._-]{1,19}$/;
const EFFORTS = ['low', 'medium', 'high'];

function readStatus(result, storedId) {
  if (typeof result?.output !== 'string' || result.output.length > 2_000) return null;
  const lines = result.output.split(/\r?\n/).map(line => line.trim());
  const field = prefix => {
    const matches = lines.filter(line => line.startsWith(prefix));
    return matches.length === 1 ? matches[0].slice(prefix.length) : null;
  };
  const pair = /^(\S+) \(([^() ]+)\)$/.exec(field('Model: ') ?? '');
  if (lines[0] !== 'Hermes TUI Status' || field('Session ID: ') !== storedId || field('Agent Running: ') !== 'No'
      || !pair || !MODEL.test(pair[1]) || !PROVIDER.test(pair[2])) return null;
  return { model: pair[1], provider: pair[2] };
}

async function readNativeEffort(runtimeId) {
  const info = await host.request('session.info', { session_id: runtimeId }, 1_000);
  const setting = await host.request('config.get', { session_id: runtimeId, key: 'reasoning' }, 1_000);
  if (!MODEL.test(info?.model ?? '') || !PROVIDER.test(info?.provider ?? '') || !EFFORTS.includes(setting?.value)) return null;
  return { model: info.model, provider: info.provider, effort: setting.value };
}

function LiveRoute() {
  const runtimeId = useValue(host.state.focusedSessionId);
  const storedId = useValue(host.state.focusedStoredSessionId);
  const owner = useValue(host.state.focusedSessionOwner);
  const busy = useValue(host.state.busy);
  const gateway = useValue(host.state.gateway);
  const connectionId = useValue(host.state.connectionId);
  const profile = useValue(host.state.profile);
  const model = useValue(host.state.model);
  const latest = useRef(null);
  const revision = useRef(0);
  const [receipt, setReceipt] = useState(null);
  const key = JSON.stringify([runtimeId, storedId, owner?.connectionId, owner?.profile, connectionId, profile, model, gateway, busy]);
  latest.current = key;

  useEffect(() => {
    setReceipt(null);
    // A model/provider change or a turn start invalidates a previously observed route.
    const invalidate = () => { revision.current += 1; setReceipt(null); };
    const stopInfo = host.onEvent('session.info', invalidate);
    const stopTurn = host.onEvent('turn.start', invalidate);
    return () => { revision.current += 1; stopInfo(); stopTurn(); };
  }, [key]);

  if (!runtimeId || !storedId || !SESSION.test(storedId) || busy || gateway !== 'open') return null;
  const route = owner?.connectionId === 'local' && connectionId === 'local'
    && owner.profile === 'default' && profile === 'default' ? 'local' : 'other';
  const current = receipt?.key === key ? receipt : null;
  const capture = state => setReceipt({ ...state, key, expires: Date.now() + 6_000, nonce: crypto.randomUUID().replaceAll('-', '').slice(0, 12) });
  const refresh = async native => {
    setReceipt(null);
    const started = ++revision.current;
    const connection = host.getGateway();
    if (!connection) return;
    try {
      const state = native ? await readNativeEffort(runtimeId)
        : readStatus(await host.request('session.status', { session_id: runtimeId }, 1_000), storedId);
      if (revision.current !== started || latest.current !== key || host.getGateway() !== connection || host.state.busy.get()) return;
      if (!state) return;
      capture(state);
      await host.composer.focus(runtimeId);
    } catch { /* An unavailable gateway produces no witness. */ }
  };

  const applyEffort = async effort => {
    if (route !== 'local' || !current?.effort || !EFFORTS.includes(effort) || current.expires < Date.now()) return;
    const connection = host.getGateway();
    if (!connection) return;
    const started = ++revision.current;
    const sameSession = () => latest.current === key && host.getGateway() === connection && !host.state.busy.get();
    setReceipt(null);
    try {
      const before = await readNativeEffort(runtimeId);
      if (revision.current !== started || !sameSession() || current.expires < Date.now()
          || before?.model !== current.model || before.provider !== current.provider || before.effort !== current.effort) return;
      const result = await host.request('config.set', { session_id: runtimeId, key: 'reasoning', scope: 'session', value: effort }, 1_000);
      if (result?.value !== effort || !sameSession()) return;
      const observed = revision.current;
      const after = await readNativeEffort(runtimeId);
      if (revision.current !== observed || !sameSession() || after?.model !== before.model
          || after.provider !== before.provider || after.effort !== effort) return;
      capture(after);
      await host.composer.focus(runtimeId);
    } catch { /* A missing readback never produces a settings receipt. */ }
  };
  const address = `AgentsToZ Hermes ${storedId} ${route}`;
  const label = current?.effort ? `${address} effort ${current.model} ${current.provider} ${current.effort} ${current.nonce} ${current.expires}`
    : current ? `${address} ${current.model} ${current.provider} ${current.nonce} ${current.expires}` : `${address} refresh`;
  const statusButton = jsx('button', {
    type: 'button',
    'aria-label': label,
    title: current ? `${current.model} · ${current.provider}` : 'Check the current Hermes model provider',
    className: 'px-1.5 text-[0.6875rem] text-muted-foreground',
    onClick: () => refresh(!!current?.effort),
    children: current?.provider ?? 'AgentsToZ',
  });
  if (route !== 'local') return statusButton;
  const inspectButton = jsx('button', {
    type: 'button',
    'aria-label': `${address} inspect-effort`,
    title: 'Read the current session effort',
    className: 'px-1.5 text-[0.6875rem] text-muted-foreground',
    onClick: () => refresh(true),
    children: 'Effort',
  });
  const options = current?.effort ? EFFORTS.map(effort => jsx('button', {
    type: 'button',
    'aria-label': `${address} set-effort ${effort} ${current.nonce}`,
    className: 'px-1.5 text-[0.6875rem] text-muted-foreground',
    onClick: () => applyEffort(effort),
    children: effort,
  }, effort)) : [];
  return jsx('span', { className: 'inline-flex items-center', children: [statusButton, inspectButton, ...options] });
}

export default {
  id: 'agentstoz-live',
  name: 'AgentsToZ Live',
  register(ctx) {
    ctx.register({ id: 'route', area: 'statusBar.right', order: 130, render: () => jsx(LiveRoute, {}) });
  },
};

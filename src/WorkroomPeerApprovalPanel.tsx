import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteControlRelayController } from './remoteControlRelayController';
import { WORKROOM_PEER_APPROVAL_ANY_FEATURE, WORKROOM_PEER_APPROVAL_COMMUNITY_FEATURE, WORKROOM_PEER_APPROVAL_FEATURE, WORKROOM_PEER_APPROVAL_SCREEN_FEATURE, isWorkroomPeerPublicKey,
  type WorkroomPeerApprovalConfiguration, type WorkroomPeerApprovalProxyAction, type WorkroomPeerApprovalRoute, type WorkroomPeerApprovalRelayOperation } from './workroomPeerApprovalRelay';
import { AGENT_MOBILE_CONFIRMATION, workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, type SignedWorkroomPeerApprovalChallenge } from './workroomPeerApprovalProtocol';

const AWAY_MS = 10 * 60_000;
type Native = { postMessage(input: Record<string, unknown>): Promise<unknown> };
type Connection = { controller: RemoteControlRelayController; hostId: string; name: string };
type Pending = { connection: Connection; roomId: string; nonce: string; expiresAt: number };
const failure = '이 연결에서 워크룸 재인증 승인을 확인하지 못했습니다.';
const nativeApproval = () => (window as Window & { webkit?: { messageHandlers?: Record<string, Native> } })
  .webkit?.messageHandlers?.agentstozWorkroomPeerApproval;

export function useWorkroomPeerApproval(controller: RemoteControlRelayController | null, hostId: string | null,
  hostName: string, discover: boolean, roomId: string | null, reopened: (roomId: string) => void) {
  const bridge = nativeApproval();
  const connection = controller && hostId && bridge ? { controller, hostId, name: hostName } : null;
  const current = useRef(connection);
  current.current = connection;
  const room = useRef(roomId);
  room.current = roomId;
  const reopen = useRef(reopened);
  reopen.current = reopened;
  const configuration = useRef(new WeakMap<RemoteControlRelayController, WorkroomPeerApprovalConfiguration>());
  const locks = useRef(new WeakMap<RemoteControlRelayController, string>());
  const communitySupported = useRef(new WeakSet<RemoteControlRelayController>());
  const anyApproverSupported = useRef(new WeakSet<RemoteControlRelayController>());
  // The Mac takes `inbox-screen` (Screen-registered Workroom opens in the inbox). Without it only the plain inbox is read.
  const screenInboxSupported = useRef(new WeakSet<RemoteControlRelayController>());
  const routes = useRef(new WeakMap<RemoteControlRelayController, string>());
  const availableRoutes = useRef(new WeakMap<RemoteControlRelayController, WorkroomPeerApprovalRoute[]>());
  const [, notify] = useState(0);
  const [pending, setPending] = useState<Pending>();
  const [inbox, setInbox] = useState<SignedWorkroomPeerApprovalChallenge[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState<RemoteControlRelayController>();
  const effectBusy = useRef(false);
  const lockedRoom = controller ? locks.current.get(controller) : undefined;
  const activePending = pending?.connection.controller === controller ? pending : undefined;
  const peerTargets = controller ? availableRoutes.current.get(controller) ?? [] : [];
  const remote = controller ? peerTargets.find(peer => peer.ref === routes.current.get(controller)) : undefined;

  const same = (target: Connection) => current.current?.controller === target.controller && current.current.hostId === target.hostId;
  const send = async (target: Connection, operation: WorkroomPeerApprovalRelayOperation) => {
    const result = await target.controller.sendWorkroomPeerApproval(operation, crypto.randomUUID());
    if (!result.ok) throw new Error(failure);
    return result.body;
  };
  const updateChoices = useCallback(async (target: Connection) => {
    const result = await send(target, { operation: 'choices' });
    if (!Array.isArray(result) && 'choices' in result && same(target)) {
      configuration.current.set(target.controller, result);
      notify(value => value + 1);
      return result;
    }
    throw new Error(failure);
  }, []);

  useEffect(() => {
    if (!controller || !hostId || !bridge || !discover) return;
    const target = { controller, hostId, name: hostName };
    let live = true;
    let retry: number | undefined;
    let attempts = 0;
    const discoverApproval = async () => {
      if (!live) return;
      try {
        const response = await controller.sendAction('protocol.codex-new-v2');
        if (live && response?.ok && 'supportedFeatures' in response && response.supportedFeatures.includes(WORKROOM_PEER_APPROVAL_FEATURE)) {
          if (response.supportedFeatures.includes(WORKROOM_PEER_APPROVAL_COMMUNITY_FEATURE)) communitySupported.current.add(controller);
          else communitySupported.current.delete(controller);
          if (response.supportedFeatures.includes(WORKROOM_PEER_APPROVAL_ANY_FEATURE)) anyApproverSupported.current.add(controller);
          else anyApproverSupported.current.delete(controller);
          if (response.supportedFeatures.includes(WORKROOM_PEER_APPROVAL_SCREEN_FEATURE)) screenInboxSupported.current.add(controller);
          else screenInboxSupported.current.delete(controller);
          await updateChoices(target);
          if (live) setUnavailable(undefined);
        } else if (live) setUnavailable(controller);
      } catch {
        if (live && ++attempts < 3) retry = window.setTimeout(() => void discoverApproval(), attempts * 1_000);
        else if (live) setUnavailable(controller);
      }
    };
    void discoverApproval();
    return () => { live = false; if (retry !== undefined) window.clearTimeout(retry); };
  }, [controller, hostId, hostName, bridge, discover, updateChoices]);

  useEffect(() => {
    setInbox([]);
    setNotice('');
  }, [controller, hostId, remote?.ref]);

  useEffect(() => {
    let away: { target: Connection; roomId: string; since: number } | undefined;
    const background = () => {
      const target = current.current;
      if (!away && target && room.current && configuration.current.get(target.controller)?.choices.length) {
        away = { target, roomId: room.current, since: Date.now() };
      }
    };
    const foreground = () => {
      const target = current.current;
      if (away && Date.now() - away.since >= AWAY_MS) {
        locks.current.set(away.target.controller, away.roomId);
        notify(value => value + 1);
      }
      away = undefined;
      if (target && configuration.current.has(target.controller)) void updateChoices(target).catch(() => undefined);
    };
    window.addEventListener('agentstoz:native-background', background);
    window.addEventListener('agentstoz:native-foreground', foreground);
    return () => {
      window.removeEventListener('agentstoz:native-background', background);
      window.removeEventListener('agentstoz:native-foreground', foreground);
    };
  }, [updateChoices]);

  useEffect(() => {
    if (!pending || pending.connection.controller !== controller || !lockedRoom) return;
    let live = true;
    let timer: number | undefined;
    const check = async () => {
      if (!live) return;
      if (Date.now() >= pending.expiresAt) {
        setPending(undefined);
        setNotice('승인 시간이 지났습니다.');
        return;
      }
      try {
        if (document.visibilityState !== 'hidden' && !effectBusy.current) {
          const body = await send(pending.connection, { operation: 'status', nonce: pending.nonce });
          if (!live || !same(pending.connection)) return;
          if (!Array.isArray(body) && 'state' in body && (body.state === 'approved' || body.state === 'consumed')) {
            const receipt = body.state === 'consumed' ? body : await send(pending.connection, { operation: 'reopen', nonce: pending.nonce, workroomSessionId: pending.roomId });
            if (!live || !same(pending.connection)) return;
            if (!Array.isArray(receipt) && 'state' in receipt && receipt.state === 'consumed') {
              locks.current.delete(pending.connection.controller);
              notify(value => value + 1);
              setPending(undefined);
              setNotice('');
              reopen.current(pending.roomId);
              return;
            }
          } else if (!Array.isArray(body) && 'state' in body && ['revoked', 'cancelled', 'expired'].includes(body.state)) {
            setPending(undefined);
            setNotice('승인 요청이 종료됐습니다.');
            return;
          }
        }
      } catch {
        // A lost reopen reply can be resolved by the next status read of this nonce.
      }
      if (live) timer = window.setTimeout(() => void check(), 1_800);
    };
    timer = window.setTimeout(() => void check(), 1_800);
    return () => { live = false; if (timer !== undefined) window.clearTimeout(timer); };
  }, [controller, lockedRoom, pending]);

  async function perform(action: (target: Connection, native: Native) => Promise<void>) {
    if (!connection || !bridge || effectBusy.current) return;
    effectBusy.current = true;
    setBusy(true);
    setNotice('');
    try { await action(connection, bridge); }
    catch (error) { if (same(connection)) setNotice(error instanceof Error ? error.message : failure); }
    finally { effectBusy.current = false; setBusy(false); }
  }

  const selection = controller ? configuration.current.get(controller) : undefined;
  const forward = (target: Connection, command: WorkroomPeerApprovalProxyAction) => {
    if (!remote) throw Error(failure);
    return send(target, { operation: 'proxy', route: remote.ref, command });
  };
  // The inbox with Screen opens when this Mac takes it; a remote Mac that predates it refuses, and the plain inbox is read
  // (a read only — nothing is sent twice that could act).
  const readInbox = async (target: Connection) => {
    if (!screenInboxSupported.current.has(target.controller)) {
      return remote ? await forward(target, { action: 'inbox' }) : await send(target, { operation: 'inbox' });
    }
    if (!remote) return await send(target, { operation: 'inbox-screen' });
    try { return await forward(target, { action: 'inbox-screen' }); }
    catch { return await forward(target, { action: 'inbox' }); }
  };
  const inboxPanel = discover && connection && selection ? <>
    {communitySupported.current.has(connection.controller) && <button type="button" disabled={busy} onClick={() => void perform(async target => {
      const response = await send(target, { operation: 'routes' });
      if (Array.isArray(response) || !('routes' in response) || !same(target)) throw Error(failure);
      availableRoutes.current.set(target.controller, response.routes);
      notify(value => value + 1);
      if (!response.routes.length) setNotice('연결 가능한 다른 Mac이 없습니다.');
    })}>다른 Mac 찾기</button>}
    {!!peerTargets.length && <label>재인증을 요청하는 Mac
      <select value={remote?.ref ?? ''} disabled={busy} onChange={event => {
        routes.current.set(connection.controller, event.target.value);
        setInbox([]);
        setNotice('');
        notify(value => value + 1);
      }}>
        <option value="">{connection.name}</option>
        {peerTargets.map(peer => <option key={peer.ref} value={peer.ref}>{peer.name}</option>)}
      </select>
    </label>}
    <button type="button" disabled={busy} onClick={() => void perform(async (target, native) => {
      const peerHost = remote ? await forward(target, { action: 'identify' }) : { hostId: target.hostId };
      if (Array.isArray(peerHost) || !('hostId' in peerHost) || !same(target)) throw Error(failure);
      const prepared = await native.postMessage({ op: 'prepare', hostId: peerHost.hostId });
      if (!prepared || typeof prepared !== 'object' || !('publicKey' in prepared) || !isWorkroomPeerPublicKey(prepared.publicKey) || !same(target)) throw Error(failure);
      const receipt = remote ? await forward(target, { action: 'enroll', publicKey: prepared.publicKey })
        : await send(target, { operation: 'enroll', publicKey: prepared.publicKey });
      if (Array.isArray(receipt) || !('hostPublicKey' in receipt) || receipt.hostId !== peerHost.hostId || !same(target)) throw Error(failure);
      if (await native.postMessage({ op: 'pin', hostId: receipt.hostId, hostPublicKey: receipt.hostPublicKey,
        fingerprint: receipt.fingerprint, hostName: remote?.name || target.name || '연결한 Mac' }) !== true) throw Error(failure);
      // Tell the Mac this app reads Screen opens, so it can offer this key for them (the answer itself is not needed).
      if (screenInboxSupported.current.has(target.controller)) await readInbox(target).catch(() => undefined);
      if (same(target)) setNotice(`Mac에서 이 기기의 승인 키 ${receipt.fingerprint.slice(0, 8)}을 선택하세요.`);
    })}>{!remote && selection.approvalEnabled ? '승인 키 확인' : '승인 기기로 신청'}</button>
    <button type="button" disabled={busy} onClick={() => void perform(async target => {
      if (!remote) {
        const config = await updateChoices(target);
        if (!config.approvalEnabled) { setNotice('Mac에서 이 기기에 승인 권한을 부여하면 요청이 표시됩니다.'); return; }
      }
      const rows = await readInbox(target);
      if (!Array.isArray(rows) || !same(target)) throw Error(failure);
      setInbox(rows);
      if (!rows.length) setNotice('기다리는 승인 요청이 없습니다.');
    })}>승인 요청 보기</button>
    {inbox.map(item => <div key={item.challenge.nonce}>
      <p>{remote?.name ?? connection.name} · {item.challenge.workroomLabel}{item.challenge.purpose ? '' : ' 다시 열기'}</p>
      <p>{item.challenge.purpose === AGENT_MOBILE_CONFIRMATION
        ? '에이전트 대화에 표시된 요청 코드가 같을 때 승인하세요.'
        : `요청 기기 ${item.challenge.requesterDeviceId.slice(-8)}`} · {new Date(item.challenge.expiresAt).toLocaleTimeString()} 만료</p>
      <button type="button" disabled={busy} onClick={() => void perform(async (target, native) => {
        const proof = await native.postMessage({ op: 'approve', hostId: item.challenge.hostId, challenge: item.challenge, hostSignature: item.signature });
        if (!proof || typeof proof !== 'object' || !('nonce' in proof) || !('signature' in proof) ||
            proof.nonce !== item.challenge.nonce || !workroomPeerApprovalSignature(proof.signature) || !same(target)) throw Error(failure);
        const receipt = remote ? await forward(target, { action: 'approve', nonce: item.challenge.nonce, signature: proof.signature })
          : await send(target, { operation: 'approve', nonce: item.challenge.nonce, signature: proof.signature });
        if (Array.isArray(receipt) || !('state' in receipt) || (receipt.state !== 'approved' && receipt.state !== 'consumed') || !same(target)) throw Error(failure);
        setInbox(rows => rows.filter(row => row.challenge.nonce !== item.challenge.nonce));
        setNotice(item.challenge.purpose === AGENT_MOBILE_CONFIRMATION ? '에이전트 요청을 승인했습니다.' : '원래 기기에 승인을 보냈습니다.');
      })}>생체 인증으로 승인</button>
    </div>)}
    {notice && !lockedRoom && <p role="status">{notice}</p>}
  </> : null;
  async function requestApproval(target: Connection, operation: Extract<WorkroomPeerApprovalRelayOperation, { operation: 'begin' | 'begin-any' }>, message: string) {
    const reply = await send(target, operation);
    if (Array.isArray(reply) || !('challenge' in reply) || !same(target)) throw Error(failure);
    setPending({ connection: target, roomId: operation.workroomSessionId, nonce: reply.challenge.nonce, expiresAt: reply.challenge.expiresAt });
    setNotice(message);
  }

  const canRequestAny = connection && !!selection?.choices.length && anyApproverSupported.current.has(connection.controller);
  const gate = lockedRoom && connection ? <section className="remote-panel remote-centered" data-testid="remote-workroom-peer-reauth">
    <p>{connection.name}의 같은 워크룸을 다시 열려면 생체 인증이 필요합니다.</p>
    {canRequestAny ? <button type="button" disabled={busy || !!activePending} onClick={() => void perform(target =>
      requestApproval(target, { operation: 'begin-any', workroomSessionId: lockedRoom }, '등록한 승인 기기에서 승인 요청을 열어 주세요.')
    )}>다른 기기에서 승인</button> : selection?.choices.map(choice => <button key={choice.fingerprint} type="button" disabled={busy || !!activePending} onClick={() => void perform(async target => {
      if (!workroomPeerApprovalFingerprint(choice.fingerprint)) throw Error(failure);
      await requestApproval(target, { operation: 'begin', workroomSessionId: lockedRoom, approverKeyFingerprint: choice.fingerprint },
        `${choice.name}에서 승인 요청을 열어 주세요.`);
    })}>{choice.name}에서 승인</button>)}
    <button type="button" disabled={busy} onClick={() => void perform(async (target, native) => {
      if (await native.postMessage({ op: 'local', hostId: target.hostId }) !== true || !same(target)) throw Error(failure);
      if (activePending) {
        void send(target, { operation: 'cancel', nonce: activePending.nonce }).catch(() => undefined);
        setPending(undefined);
      }
      locks.current.delete(target.controller);
      notify(value => value + 1);
      reopen.current(lockedRoom);
    })}>이 기기에서 생체 인증</button>
    {activePending && <button type="button" disabled={busy} onClick={() => void perform(async target => {
      await send(target, { operation: 'cancel', nonce: activePending.nonce });
      if (same(target)) setPending(undefined);
    })}>승인 요청 취소</button>}
    {notice && <p role="status">{notice}</p>}
  </section> : null;
  const isBlocked = useCallback((target: RemoteControlRelayController) => locks.current.has(target), []);
  return { gate, inboxPanel, isBlocked, available: !!connection, unavailable: !!controller && unavailable===controller };
}

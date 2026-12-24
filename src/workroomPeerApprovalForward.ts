import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { CommunityControlFrom } from './agentDialogueControl';
import { workroomPeerApprovalFingerprint, workroomPeerApprovalSignature, workroomPeerApprovalUuid } from './workroomPeerApprovalProtocol';
import { WORKROOM_PEER_APPROVAL_CONTROL_KIND, WORKROOM_PEER_APPROVAL_ROUTE_LIMIT, isWorkroomPeerPublicKey, type WorkroomPeerApprovalRelayActor, type WorkroomPeerApprovalProxyAction } from './workroomPeerApprovalRelay';
import type { WorkroomPeerApprovalSettings } from './workroomPeerApprovalSettings';

const PROBE_TIMEOUT_MS = 8_000;
type Actor = WorkroomPeerApprovalRelayActor;
type Device = { deviceId: string; endpointId: string; name: string; ref: string };

type Guest = { deviceId: string; name: string; ticket: string };

export type WorkroomPeerApprovalGuest = Guest & (
  | { original: Actor }
  | { kind: 'mac'; keyFingerprint: string }
);
type Parsed =
  | { action: 'check'; guest: WorkroomPeerApprovalGuest }
  | { action: 'identify' }
  | { action: 'enroll'; guest: WorkroomPeerApprovalGuest; publicKey: string }
  | { action: 'inbox' | 'inbox-screen'; guest: WorkroomPeerApprovalGuest }
  | { action: 'approve'; guest: WorkroomPeerApprovalGuest; nonce: string; signature: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function exact(row: Record<string, unknown>, ...keys: string[]): boolean {
  return Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
}

export function parseWorkroomPeerApprovalGuest(value: unknown): WorkroomPeerApprovalGuest | null {
  const row = record(value);
  if (!row || !workroomPeerApprovalUuid(row.deviceId) ||
      typeof row.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(row.ticket) ||
      typeof row.name !== 'string' || !row.name.trim() || Array.from(row.name).length > 60 || /[\p{Cc}\p{Cf}]/u.test(row.name)) return null;
  const guest: Guest = { deviceId: row.deviceId, name: row.name, ticket: row.ticket };
  if (row.kind === 'mac') {
    return exact(row, 'deviceId', 'kind', 'keyFingerprint', 'name', 'ticket') && workroomPeerApprovalFingerprint(row.keyFingerprint)
      ? { ...guest, kind: 'mac', keyFingerprint: row.keyFingerprint } : null;
  }
  const original = record(row.original);
  if (!exact(row, 'deviceId', 'original', 'name', 'ticket') || !original ||
      !exact(original, 'controllerSessionId', 'requesterDeviceId', 'requesterKeyFingerprint') ||
      !workroomPeerApprovalUuid(original.controllerSessionId) ||
      !workroomPeerApprovalUuid(original.requesterDeviceId) || !workroomPeerApprovalFingerprint(original.requesterKeyFingerprint)) return null;
  return {
    ...guest,
    original: {
      controllerSessionId: original.controllerSessionId, requesterDeviceId: original.requesterDeviceId,
      requesterKeyFingerprint: original.requesterKeyFingerprint,
    },
  };
}

export function workroomPeerGuestActor(guest: WorkroomPeerApprovalGuest): Actor {
  const { deviceId } = guest;
  const identity = 'original' in guest
    ? ['AgentsToZ Workroom approval proxy v1', deviceId, guest.original.controllerSessionId,
      guest.original.requesterDeviceId, guest.original.requesterKeyFingerprint]
    : ['AgentsToZ Workroom Mac approval proxy v1', deviceId, guest.keyFingerprint];
  const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {
    controllerSessionId: `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`,
    requesterDeviceId: deviceId, requesterKeyFingerprint: digest,
  };
}

function parse(value: unknown): Parsed | null {
  const row = record(value);
  if (!row || row.kind !== WORKROOM_PEER_APPROVAL_CONTROL_KIND) return null;
  if (row.action === 'identify' && exact(row, 'kind', 'action')) return { action: 'identify' };
  const guest = parseWorkroomPeerApprovalGuest(row.guest);
  if (!guest) return null;
  switch (row.action) {
    case 'check':
    case 'inbox':
    case 'inbox-screen':
      return exact(row, 'kind', 'action', 'guest') ? { action: row.action, guest } : null;
    case 'enroll':
      return exact(row, 'kind', 'action', 'guest', 'publicKey') && isWorkroomPeerPublicKey(row.publicKey)
        ? { action: 'enroll', guest, publicKey: row.publicKey } : null;
    case 'approve':
      return exact(row, 'kind', 'action', 'guest', 'nonce', 'signature') &&
        workroomPeerApprovalFingerprint(row.nonce) && workroomPeerApprovalSignature(row.signature)
        ? { action: 'approve', guest, nonce: row.nonce, signature: row.signature } : null;
    default: return null;
  }
}

type Inputs = {
  ticketKey: () => Uint8Array | null;
  local: () => Promise<{ deviceId: string; endpointId: string } | null>;
  directory: () => Promise<readonly Device[]>;
  call: (device: Device, body: Record<string, unknown>, timeout: number) => Promise<Record<string, unknown>>;
  ownRegistration: (actor: Actor) => string | null;
  mac?: {
    keyRegistered: (peerDeviceId: string, keyFingerprint: string) => boolean;
    ticketKey: () => Uint8Array | null;
  };
  settings: () => WorkroomPeerApprovalSettings | null;
};

function displayName(value: string): string {
  const safe = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return Array.from(safe || '등록 기기').slice(0, 60).join('');
}

/** The supplied call and receive paths must both use the authenticated community carrier. */
export class WorkroomPeerApprovalForward {
  constructor(private readonly inputs: Inputs) {}

  private ticket(deviceId: string, peerDeviceId: string, actor: Actor): string | null {
    const key = this.inputs.ticketKey();
    if (!key) return null;
    return createHmac('sha256', key).update(JSON.stringify(['AgentsToZ Workroom approval device ticket v1',
      deviceId, peerDeviceId, actor.controllerSessionId, actor.requesterDeviceId, actor.requesterKeyFingerprint])).digest('base64url');
  }

  private macTicket(deviceId: string, peerDeviceId: string, keyFingerprint: string): string | null {
    const key = this.inputs.mac?.ticketKey();
    if (!key || key.byteLength !== 32) return null;
    return createHmac('sha256', key).update(JSON.stringify(['AgentsToZ Workroom Mac approval ticket v1',
      deviceId, peerDeviceId, keyFingerprint])).digest('base64url');
  }

  private async fromDirectory(from: CommunityControlFrom): Promise<Device | undefined> {
    return (await this.inputs.directory()).find(peer => peer.deviceId === from.deviceId && peer.endpointId === from.endpointId);
  }

  private async listRoutes(available: () => boolean) {
    if (!available()) return null;
    const local = await this.inputs.local();
    if (!local) return { routes: [] };
    const devices = (await this.inputs.directory()).filter(device => device.deviceId !== local.deviceId);
    if (!available()) return null;
    return { routes: devices.slice(0, WORKROOM_PEER_APPROVAL_ROUTE_LIMIT).map(device => ({
      ref: device.ref, name: displayName(device.name),
    })) };
  }

  async routes(actor: Actor, active: () => boolean) {
    return this.listRoutes(() => active() && Boolean(this.inputs.ownRegistration(actor)));
  }

  async macRoutes(active: () => boolean) {
    if (!this.inputs.mac || !active()) return null;
    const local = await this.inputs.local();
    if (!local) return { routes: [] };
    const routes = (await this.inputs.directory()).filter(device => device.deviceId !== local.deviceId);
    if (!active()) return null;
    return { routes: routes.slice(0, WORKROOM_PEER_APPROVAL_ROUTE_LIMIT).map(({ ref, deviceId, name }) => ({
      ref, deviceId, name: displayName(name),
    })) };
  }

  async forward(actor: Actor, ref: string, command: WorkroomPeerApprovalProxyAction, active: () => boolean): Promise<unknown> {
    const local = await this.inputs.local();
    const peer = (await this.inputs.directory()).find(device => device.ref === ref);
    const name = this.inputs.ownRegistration(actor);
    if (!local || !peer || peer.deviceId === local.deviceId || !active() || !name) return null;
    let guest: WorkroomPeerApprovalGuest | undefined;
    if (command.action !== 'identify') {
      const ticket = this.ticket(local.deviceId, peer.deviceId, actor);
      if (!ticket) return null;
      guest = { deviceId: local.deviceId, original: actor, name: displayName(name), ticket };
    }
    return this.send(peer, command, () => active() && Boolean(this.inputs.ownRegistration(actor)), guest);
  }

  /** Native Mac approval has its own enrolled key and never supplies an Internet controller identity. */
  async forwardMac(ref: string, deviceId: string, command: WorkroomPeerApprovalProxyAction,
                   keyFingerprint: string | null, active: () => boolean): Promise<unknown> {
    const mac = this.inputs.mac;
    const local = await this.inputs.local();
    const peer = (await this.inputs.directory()).find(device => device.ref === ref && device.deviceId === deviceId);
    if (!mac || !local || !peer || peer.deviceId === local.deviceId || !active()) return null;
    if (command.action === 'identify') return this.send(peer, command, active);
    if (!workroomPeerApprovalFingerprint(keyFingerprint)) return null;
    const enrolled = () => active() && mac.keyRegistered(peer.deviceId, keyFingerprint);
    if (command.action === 'enroll') {
      if (!isWorkroomPeerPublicKey(command.publicKey) ||
          createHash('sha256').update(Buffer.from(command.publicKey, 'base64url')).digest('hex') !== keyFingerprint) return null;
    } else if (!enrolled()) return null;
    const ticket = this.macTicket(local.deviceId, peer.deviceId, keyFingerprint);
    if (!ticket) return null;
    return this.send(peer, command, command.action === 'enroll' ? active : enrolled, { deviceId: local.deviceId, kind: 'mac', keyFingerprint,
      name: 'Mac', ticket });
  }

  private async send(peer: Device, command: WorkroomPeerApprovalProxyAction, available: () => boolean,
                     guest?: WorkroomPeerApprovalGuest): Promise<unknown> {
    const body: Record<string, unknown> = { kind: WORKROOM_PEER_APPROVAL_CONTROL_KIND, action: command.action };
    if (guest) body.guest = guest;
    if (command.action === 'enroll') body.publicKey = command.publicKey;
    if (command.action === 'approve') { body.nonce = command.nonce; body.signature = command.signature; }
    const response = await this.inputs.call(peer, body, PROBE_TIMEOUT_MS);
    return response.ok === true && available() ? record(response.body)?.body ?? null : null;
  }

  async available(guest: WorkroomPeerApprovalGuest): Promise<boolean> {
    const peer = (await this.inputs.directory()).find(device => device.deviceId === guest.deviceId);
    if (!peer) return false;
    const reply = await this.inputs.call(peer, { kind: WORKROOM_PEER_APPROVAL_CONTROL_KIND, action: 'check', guest }, PROBE_TIMEOUT_MS);
    return reply.ok === true && record(reply.body)?.body === true;
  }

  async receive(value: unknown, from: CommunityControlFrom): Promise<{ body: unknown }> {
    const request = parse(value);
    const peer = request && await this.fromDirectory(from);
    if (!request || !peer) return { body: null };
    if (request.action === 'check') {
      const { guest } = request;
      const local = await this.inputs.local();
      if (!local || guest.deviceId !== local.deviceId) return { body: false };
      const expected = 'original' in guest
        ? this.ticket(local.deviceId, peer.deviceId, guest.original)
        : this.macTicket(local.deviceId, peer.deviceId, guest.keyFingerprint);
      if (!expected || !timingSafeEqual(Buffer.from(expected), Buffer.from(guest.ticket))) return { body: false };
      return { body: 'original' in guest
        ? Boolean(this.inputs.ownRegistration(guest.original))
        : this.inputs.mac?.keyRegistered(peer.deviceId, guest.keyFingerprint) === true };
    }
    const settings = this.inputs.settings();
    if (!settings) return { body: null };
    if (request.action === 'identify') return { body: { hostId: settings.hostId } };
    if (request.guest.deviceId !== peer.deviceId ||
        (!('original' in request.guest) && !this.inputs.mac)) return { body: null };
    const guest = { ...request.guest, name: displayName(peer.name + ' · ' +
      ('original' in request.guest ? request.guest.name : 'Mac')) };
    switch (request.action) {
      case 'enroll': return { body: settings.nominateGuest(guest, request.publicKey) };
      case 'inbox': return { body: await settings.guestInbox(guest) };
      case 'inbox-screen': return { body: await settings.guestInbox(guest, true) };
      case 'approve': return { body: await settings.guestApprove(guest, request.nonce, request.signature) };
    }
  }
}

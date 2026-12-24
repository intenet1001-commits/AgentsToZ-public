import { closeSync, readSync } from 'node:fs';

/** The app hands the bundled sidecar its management capabilities and owner key through this one inherited descriptor, not the
 *  environment: a process's initial environment stays readable by any same-user process (`ps -E`) even after the
 *  sidecar deletes the variable. Only the descriptor number is in the environment, and a number grants nothing. */
export const SIDECAR_SECRETS_FD_ENV = 'PORTMGR_SIDECAR_SECRETS_FD';

const NAMES = {
  'remote-control': 'remoteControl', 'viewer-workroom': 'viewerWorkroom', 'what-i-said': 'whatISaid',
  onboarding: 'onboarding', 'agent-runtime': 'agentRuntime', 'seat-owner': 'seatOwner',
} as const;
type SidecarSecrets = Record<typeof NAMES[keyof typeof NAMES], string | null>;
const none = (): SidecarSecrets =>
  ({ remoteControl: null, viewerWorkroom: null, whatISaid: null, onboarding: null, agentRuntime: null, seatOwner: null });
const MAX_BYTES = 1024;

export type SidecarInheritedSecrets = SidecarSecrets & {
  /** True when the app supplied a descriptor; the environment fallback is then never used. */
  supplied: boolean;
};

function inheritedDescriptor(raw: string | undefined): number | undefined {
  if (!raw || !/^\d{1,6}$/.test(raw)) return undefined;
  const descriptor = Number(raw);
  return descriptor >= 3 ? descriptor : undefined;
}

/** `name=<64 lowercase hex>` lines; a repeated, unknown or malformed line refuses the whole handoff. */
export function parseSidecarSecrets(text: string): SidecarSecrets | null {
  const result = none();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const match = /^([a-z-]+)=([0-9a-f]{64})$/.exec(line);
    const key = match ? NAMES[match[1] as keyof typeof NAMES] : undefined;
    if (!match || !key || result[key] !== null) return null;
    result[key] = match[2]!;
  }
  return result;
}

/** Read the descriptor to its end once, close it and remove its number from `env`. The values stay in the returned
 *  object only; nothing is written back to the environment. */
export function readSidecarInheritedSecrets(env: NodeJS.ProcessEnv = process.env): SidecarInheritedSecrets {
  const raw = env[SIDECAR_SECRETS_FD_ENV];
  delete env[SIDECAR_SECRETS_FD_ENV];
  const empty: SidecarInheritedSecrets = { supplied: raw !== undefined, ...none() };
  const descriptor = inheritedDescriptor(raw);
  if (descriptor === undefined) return empty;
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length <= MAX_BYTES) {
      const size = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (size <= 0) break;
      length += size;
    }
    const parsed = length > MAX_BYTES ? null : parseSidecarSecrets(buffer.subarray(0, length).toString('utf8'));
    buffer.fill(0);
    return parsed ? { supplied: true, ...parsed } : empty;
  } catch {
    return empty;
  } finally {
    try { closeSync(descriptor); } catch {}
  }
}

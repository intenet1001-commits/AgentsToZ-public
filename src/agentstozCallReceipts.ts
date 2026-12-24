import {existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AGENTSTOZ_USE_CALL_CLIENT} from './agentstozUseCallCommand';

/**
 * The last one-shot call (`agentstoz-use-mcp call --client <name> …`) per client label, in the app-data folder.
 * Display only: it lets 「AI 연결 (MCP)」 say a connection was really used (설정은 연결이 아니다), and any process of
 * this user can write the same label. It holds no arguments and no results — the tool name, success and the time.
 *
 * A failed call never replaces a successful one (2026-11-08): one tool error after a verified call used to turn the line
 * back into «아직 호출이 없습니다», which is false. `clients` keeps the last success (or, for a label that never succeeded,
 * its last call — what an older app reads), and `failures` keeps a failure newer than that success, shown as its own line.
 * A newer success drops the failure. Older apps ignore the extra top-level key.
 *
 * `proofs` keeps, per label, the last success of a tool that proves a connection (`agentstoz_use_ceo_profile`): the CEO
 * skill calls every tool under one label, so its last success alone would forget the profile read (2026-12-21). The file
 * is written without indentation and never past MAX_BYTES (the oldest labels go first), because a reader drops a larger
 * file whole — and the next write would then keep only one label.
 */
export const AGENTSTOZ_CALL_RECEIPTS_FILE = 'agentstoz-call-receipts.json';
export type AgentsToZCallReceipt = {at: string; tool: string; ok: boolean};
/** 32 labels: Grok Bot, its CEO, every Hermes bot (src/hermesBotClient.ts) and one-shot agents share this file. */
const MAX_BYTES = 16 * 1024, MAX_CLIENTS = 32;
const TOOL = /^[a-z][a-z0-9_]{0,100}$/;
const PROOF_TOOLS = new Set(['agentstoz_use_ceo_profile']);
type Receipts = {clients: Record<string, AgentsToZCallReceipt>; failures: Record<string, AgentsToZCallReceipt>; proofs: Record<string, AgentsToZCallReceipt>};

function validReceipt(value: unknown): value is AgentsToZCallReceipt {
  const r = value as Record<string, unknown> | null;
  return !!r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 3
    && typeof r.at === 'string' && !Number.isNaN(Date.parse(r.at)) && typeof r.tool === 'string' && TOOL.test(r.tool) && typeof r.ok === 'boolean';
}

function validMap(value: unknown, keep: (receipt: AgentsToZCallReceipt) => boolean): Record<string, AgentsToZCallReceipt> {
  const out: Record<string, AgentsToZCallReceipt> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [client, receipt] of Object.entries(value as Record<string, unknown>)) {
    if (AGENTSTOZ_USE_CALL_CLIENT.test(client) && validReceipt(receipt) && keep(receipt)) out[client] = receipt;
  }
  return out;
}

function readAll(appDataDir: string): Receipts {
  const none: Receipts = {clients: {}, failures: {}, proofs: {}};
  const path = join(appDataDir, AGENTSTOZ_CALL_RECEIPTS_FILE);
  if (!existsSync(path)) return none;
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) return none;
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as {version?: unknown; clients?: unknown; failures?: unknown; proofs?: unknown};
    if (data?.version !== 1 || !data.clients || typeof data.clients !== 'object' || Array.isArray(data.clients)) return none;
    const clients = validMap(data.clients, () => true);
    // A failure counts only beside a label it belongs to, and only while it is newer than that label's success.
    const failures = validMap(data.failures, receipt => !receipt.ok);
    for (const client of Object.keys(failures)) {
      const kept = clients[client];
      if (!kept || (kept.ok && Date.parse(kept.at) > Date.parse(failures[client]!.at))) delete failures[client];
    }
    const proofs = validMap(data.proofs, receipt => receipt.ok && PROOF_TOOLS.has(receipt.tool));
    for (const client of Object.keys(proofs)) if (!clients[client]) delete proofs[client];
    return {clients, failures, proofs};
  } catch { return none; }
}

/** The label's last successful call, or — when it never succeeded — its last call. */
export function readAgentsToZCallReceipt(appDataDir: string, client: string): AgentsToZCallReceipt | null {
  return readAll(appDataDir).clients[client] ?? null;
}

/** The label's last successful call of `tool` — the current receipt, or the kept proof of a connection-proving tool. */
export function readAgentsToZCallSuccess(appDataDir: string, client: string, tool: string): AgentsToZCallReceipt | null {
  const {clients, proofs} = readAll(appDataDir);
  const last = clients[client];
  if (last?.ok && last.tool === tool) return last;
  return proofs[client]?.tool === tool ? proofs[client]! : null;
}

/** The label's last failed call when nothing succeeded after it (a file without `failures` reads its failed receipt). */
export function readAgentsToZCallFailure(appDataDir: string, client: string): AgentsToZCallReceipt | null {
  const {clients, failures} = readAll(appDataDir);
  return failures[client] ?? (clients[client]?.ok === false ? clients[client]! : null);
}

/**
 * Keeps one receipt per label: a success replaces anything and drops the label's failure; a failure is kept beside the
 * last success and replaces only another failure. The oldest labels go first past 32 (or past MAX_BYTES). Two calls at
 * once: the last write wins.
 */
export function recordAgentsToZCallReceipt(appDataDir: string, client: string, receipt: AgentsToZCallReceipt): void {
  if (!AGENTSTOZ_USE_CALL_CLIENT.test(client) || !validReceipt(receipt)) throw new Error('The call receipt is not valid.');
  mkdirSync(appDataDir, {recursive: true});
  const current = readAll(appDataDir);
  const clients = {...current.clients}, failures = {...current.failures}, proofs = {...current.proofs};
  if (receipt.ok) { clients[client] = receipt; delete failures[client]; if (PROOF_TOOLS.has(receipt.tool)) proofs[client] = receipt; }
  else {
    failures[client] = receipt;
    if (!clients[client]?.ok) clients[client] = receipt;
  }
  const sorted = Object.entries(clients).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, MAX_CLIENTS);
  const fileFor = (kept: typeof sorted) => {
    const has = (label: string) => kept.some(([name]) => name === label);
    const keptFailures = Object.entries(failures).filter(([label]) => has(label));
    const keptProofs = Object.entries(proofs).filter(([label]) => has(label));
    return `${JSON.stringify({version: 1, clients: Object.fromEntries(kept),
      ...(keptFailures.length ? {failures: Object.fromEntries(keptFailures)} : {}),
      ...(keptProofs.length ? {proofs: Object.fromEntries(keptProofs)} : {})})}\n`;
  };
  let kept = sorted, text = fileFor(kept);
  while (kept.length > 1 && Buffer.byteLength(text) > MAX_BYTES) { kept = kept.slice(0, -1); text = fileFor(kept); }
  const path = join(appDataDir, AGENTSTOZ_CALL_RECEIPTS_FILE), temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, {mode: 0o600});
    renameSync(temp, path);
  } finally { try { unlinkSync(temp); } catch { /* renamed */ } }
}

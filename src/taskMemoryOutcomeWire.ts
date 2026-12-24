import {CORRECTION_OUTCOMES_PATH} from './correctionOutcomeWire';

/**
 * Browser-safe wire contract of the Mac-only delivered-memory attestation (feedback v2). It shares the exact
 * correction-outcome management route — the same sidecar gate and Rust `is_allowed_agent_runtime_route` entry, so no
 * new path is reachable — and is told apart by its `memory-` operations. The server half is
 * src/taskMemoryOutcomeManagement.ts.
 */
export const TASK_MEMORY_OUTCOMES_PATH = CORRECTION_OUTCOMES_PATH;
export const TASK_MEMORY_OUTCOME_LIST_LIMIT = 20;

export type TaskMemoryOutcomeVerdict = 'helped' | 'not-helped' | 'unsure';
export type TaskMemoryOutcomeRequest =
  | {operation: 'memory-list'; folderPath: string; requestId: string}
  | {operation: 'memory-attest'; unitId: string; verdict: TaskMemoryOutcomeVerdict; requestId: string};

export function isTaskMemoryOutcomeOperation(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const operation = (value as Record<string, unknown>).operation;
  return operation === 'memory-list' || operation === 'memory-attest';
}

export interface TaskMemoryOutcomeListRow {
  unitId: string;
  conversationTitle: string | null;
  entryTitle: string | null;
  /** The entry still has the body version that was delivered. */
  entryCurrent: boolean;
  writtenAt: string;
  windowClosesAt: string;
  windowOpen: boolean;
  attestable: boolean;
  attestations: TaskMemoryOutcomeVerdict[];
}
export interface TaskMemoryOutcomeListResult {ok: true; operation: 'memory-list'; units: TaskMemoryOutcomeListRow[]; truncated: boolean}
export interface TaskMemoryOutcomeWriteResult {ok: true; operation: 'memory-attest'; unitId: string; verdict: TaskMemoryOutcomeVerdict;
  recordedAt: string; recorded: 'inserted' | 'exists'; conflict: boolean}
export type TaskMemoryOutcomeResult = TaskMemoryOutcomeListResult | TaskMemoryOutcomeWriteResult;

/** Sends one request through the agent-runtime management proxy (the app) or same-origin fetch (local web). */
export async function requestTaskMemoryOutcomes(request: TaskMemoryOutcomeRequest): Promise<TaskMemoryOutcomeResult> {
  const {isTauri} = await import('./lib/env');
  let status: number, body: any;
  if (isTauri()) {
    const {invoke} = await import('@tauri-apps/api/core');
    const result = await invoke<{status: number; body: any}>('agent_runtime_request', {path: TASK_MEMORY_OUTCOMES_PATH, method: 'POST', body: request});
    status = result.status; body = result.body;
  } else {
    const response = await fetch(TASK_MEMORY_OUTCOMES_PATH, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(request)});
    status = response.status; body = await response.json().catch(() => null);
  }
  if (status >= 400 || body?.ok !== true) throw new Error(typeof body?.error === 'string' ? body.error : '전달된 기억 결과 요청을 처리하지 못했습니다.');
  return body as TaskMemoryOutcomeResult;
}

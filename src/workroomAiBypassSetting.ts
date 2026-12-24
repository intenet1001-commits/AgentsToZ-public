import {randomUUID} from 'node:crypto';
import {chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {aiTerminalCoreAgent} from './aiTerminalProtocol';

/**
 * 「AI가 여는 워크룸에도 적용」: whether a Workroom that an AI starts through AgentsToZ on this Mac
 * (agentstoz_use_start_workroom_session) runs without approvals, like the person's own 「승인 없이 실행」.
 * The person's own toggle is not saved (App.tsx starts every app session from the terminal default), so an
 * AI-started session cannot follow it; this one choice is saved instead, by the person, on this Mac only.
 * A missing or damaged file is off: nothing grants an AI bypass until the person turns this on here.
 * Only the app-only terminals route writes it (no MCP tool, no phone wire key, no community path).
 */
export const WORKROOM_AI_BYPASS_SETTING_FILE = 'workroom-ai-start-bypass.json';
const MAX_BYTES = 1_024;

export interface WorkroomAiBypassSettingStore {
  get(): boolean;
  /** Persists the choice (0600, temp file + rename) and returns it. */
  set(on: boolean): boolean;
}

export function createWorkroomAiBypassSetting(appDataDir: string): WorkroomAiBypassSettingStore {
  const path = join(appDataDir, WORKROOM_AI_BYPASS_SETTING_FILE);
  return {
    get() {
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > MAX_BYTES) return false;
        const saved = JSON.parse(readFileSync(path, 'utf8'));
        return saved?.version === 1 && saved.on === true;
      } catch { return false; }
    },
    set(on) {
      if (typeof on !== 'boolean') throw Error('AI 워크룸 승인 설정을 확인하세요.');
      mkdirSync(appDataDir, {recursive: true});
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify({version: 1, on, updatedAt: new Date().toISOString()}) + '\n', {mode: 0o600, flag: 'wx'});
        chmodSync(temp, 0o600); renameSync(temp, path);
      } catch (error) { rmSync(temp, {force: true}); throw error; }
      return on;
    },
  };
}

/** The local `ai-bypass` operation on the terminals route: read the setting, or change it. */
export interface WorkroomAiBypassRequest {operation: 'ai-bypass'; set?: boolean}
export const isWorkroomAiBypassOperation = (value: unknown) =>
  !!value && typeof value === 'object' && !Array.isArray(value) && (value as {operation?: unknown}).operation === 'ai-bypass';

export function normalizeWorkroomAiBypassRequest(value: unknown): WorkroomAiBypassRequest {
  const fail = (): never => { throw new Error('AI 워크룸 승인 설정 요청이 올바르지 않습니다.'); };
  if (!isWorkroomAiBypassOperation(value)) return fail();
  const r = value as Record<string, unknown>;
  if (Object.keys(r).some(key => !['operation', 'requestId', 'set'].includes(key))) return fail();
  if (r.requestId !== undefined && (typeof r.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,160}$/.test(r.requestId))) return fail();
  if (r.set !== undefined && typeof r.set !== 'boolean') return fail();
  return {operation: 'ai-bypass', ...(r.set !== undefined ? {set: r.set as boolean} : {})};
}

/**
 * Whether one AgentsToZ MCP start runs without approvals. All must hold:
 * - the person turned the setting on, on this Mac;
 * - the AI is one of the four native ones (Codex, Claude, Hermes, agy) the setting was agreed for. A generic agent CLI
 *   (src/genericAgentCli.ts) brings its own, unverified no-approval flag and always starts asking;
 * - the call came over this Mac's own connection (no Origin) with the person's profile token, not a bot's token;
 * - the calling AI is outside any Workroom (a CLI the person started here), or its own Workroom already runs
 *   without approvals. An OPS worker (a task another Mac or a phone handed over), an effort helper and every
 *   session that asks for approvals start their Workrooms asking too, so bypass never grows from a session that
 *   did not have it.
 */
export function aiStartRunsWithoutApproval(facts: {
  settingOn: boolean; localConnection: boolean; profileAuthorized: boolean; bot: boolean;
  /** The AI being started. The person agreed to this setting for the four native AIs; a generic CLI never takes it. */
  agent: unknown;
  caller: null | {bypass: boolean; opsWorker: boolean; effortHelper: boolean};
}): boolean {
  if (!aiTerminalCoreAgent(facts.agent)) return false;
  if (!facts.settingOn || !facts.localConnection || !facts.profileAuthorized || facts.bot) return false;
  if (facts.caller === null) return true;
  return facts.caller.bypass && !facts.caller.opsWorker && !facts.caller.effortHelper;
}

/**
 * Whether a caller may type an instruction or keys into (or reuse) a running Workroom, by that session's approval mode
 * (2026-12-11). An OPS worker runs a task another device handed over, and its tools that drive Workrooms are pre-approved
 * (src/opsWorkerToolApproval.ts). Typing into a session that runs without approvals would let that task reach every
 * owner-approval action (a new project, push, deploy, computer use) through that session without anyone asked — the same
 * bypass growth `aiStartRunsWithoutApproval` refuses for a new start. So an OPS worker drives only sessions known to ask
 * (`false`); a bypass session or one whose mode is unknown (`null`) is refused. Every other caller is unchanged.
 */
export function workroomInputAllowedFrom(caller: null | {opsWorker: boolean}, targetBypass: boolean | null): boolean {
  return !caller?.opsWorker || targetBypass === false;
}
export const OPS_WORKER_BYPASS_TARGET_MESSAGE = '다른 기기가 맡긴 OPS 작업은 승인 없이 실행 중인 워크룸 세션에 지시·키를 보낼 수 없습니다. 승인을 묻는 세션을 새로 시작하세요.';

/**
 * What an AI that started or typed into a Workroom is told about that session's approval mode. A running session's mode
 * is never changed from here: when it asks for approvals while the person chose 「AI가 여는 워크룸에도 적용」, the caller is
 * told so instead of finding out from a stalled prompt.
 */
export function workroomApprovalReadback(bypass: boolean | null, settingOn: boolean): {
  mode: 'bypass' | 'asks' | 'unknown'; appSetting: 'on' | 'off'; note?: string;
} {
  const mode = bypass === true ? 'bypass' : bypass === false ? 'asks' : 'unknown';
  return {mode, appSetting: settingOn ? 'on' : 'off',
    ...(mode === 'asks' && settingOn ? {note: '이 세션은 승인을 묻는 모드로 실행 중입니다(앱 설정은 승인 없이 실행). 실행 중인 세션의 모드는 바꾸지 않습니다 — 승인 질문이 뜨면 사람이 답하거나, 승인 없이 실행할 새 세션을 여세요.'} : {})};
}

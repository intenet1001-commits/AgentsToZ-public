/**
 * Which way a cross-device action goes (2026-12-11, docs/plans cross-device governance, table in section 2, step 2).
 *
 * Three routes, decided by the RECEIVING device:
 * - `direct`: no OPS AI in between. Fixed reads, the sender's own task, tester shards, notes — and, once its grant exists,
 *   a named project's task, an instruction to another session or branch work.
 * - `ops`: the receiving OPS (the 「지점장」) decides: interpretation, ambiguous or multi-project work, and everything a
 *   missing grant, a private project or a freeze turns away from `direct`.
 * - `owner-approval`: irreversible or boundary-crossing work (table row J) and screen control (row I). The person on the
 *   device that would execute it approves each time. **No grant, freeze state or project flag changes this route** —
 *   a delegation can never hand out an owner-approval action. tests/device-reach-policy.test.ts pins it for every
 *   combination.
 *
 * This module only classifies; it grants nothing. Unknown kinds classify as `owner-approval` (fail closed).
 */
export const DEVICE_REACH_ROUTES = ['direct', 'ops', 'owner-approval'] as const;
export type DeviceReachRoute = typeof DEVICE_REACH_ROUTES[number];
/** Per project on the receiving device (design section 4). `view` is the only one on by default. */
export const DEVICE_REACH_GRANTS = ['view', 'start', 'instruct', 'branch-work'] as const;
export type DeviceReachGrant = typeof DEVICE_REACH_GRANTS[number];

interface ReachRule {readonly row: string; readonly route: DeviceReachRoute; readonly grant?: DeviceReachGrant}
/** The golden table. `grant` names what a `direct` action needs; without it the action goes to `ops`. */
export const DEVICE_REACH_ACTIONS = Object.freeze({
  'status-read': {row: 'A', route: 'direct', grant: 'view'},
  'interpretive-question': {row: 'B', route: 'ops'},
  'named-project-task': {row: 'C', route: 'direct', grant: 'start'},
  'ambiguous-task': {row: 'D', route: 'ops'},
  'own-task-follow-up': {row: 'E', route: 'direct'},
  'other-session-instruction': {row: 'E', route: 'direct', grant: 'instruct'},
  'branch-work': {row: 'F', route: 'direct', grant: 'branch-work'},
  'tester-shard': {row: 'G', route: 'direct'},
  'note': {row: 'H', route: 'direct'},
  'screen-control': {row: 'I', route: 'owner-approval'},
  'create-project': {row: 'J', route: 'owner-approval'},
  'merge-to-main': {row: 'J', route: 'owner-approval'},
  'push': {row: 'J', route: 'owner-approval'},
  'deploy': {row: 'J', route: 'owner-approval'},
  'delete': {row: 'J', route: 'owner-approval'},
  'account-change': {row: 'J', route: 'owner-approval'},
  'operating-memory-change': {row: 'J', route: 'owner-approval'},
  'redelegate': {row: 'J', route: 'owner-approval'},
  'leave-community': {row: 'J', route: 'owner-approval'},
} as const satisfies Record<string, ReachRule>);
export type DeviceReachAction = keyof typeof DEVICE_REACH_ACTIONS;

export interface DeviceReachContext {
  /** The receiving device's grants for the target project (empty when it has none). */
  grants?: ReadonlySet<DeviceReachGrant> | readonly DeviceReachGrant[];
  /** The receiving device marked the project private: no direct read or work reaches it. */
  privateProject?: boolean;
  /** The receiving device's freeze switch: every direct action goes through its OPS. */
  frozen?: boolean;
}
export interface DeviceReachDecision {route: DeviceReachRoute; row: string; reason: 'table' | 'owner-only' | 'no-grant' | 'private' | 'frozen' | 'unknown-kind'}

const RULES: Readonly<Record<string, ReachRule>> = DEVICE_REACH_ACTIONS;

/** Whether any delegation (grant) could ever make this action run without the owner. False for every owner-approval kind. */
export function delegationCanGrant(action: string): boolean {
  const rule = Object.hasOwn(RULES, action) ? RULES[action] : undefined;
  return !!rule && rule.route !== 'owner-approval';
}

export function classifyDeviceReach(action: string, context: DeviceReachContext = {}): DeviceReachDecision {
  const rule = Object.hasOwn(RULES, action) ? RULES[action] : undefined;
  if (!rule) return {route: 'owner-approval', row: '?', reason: 'unknown-kind'};
  // Checked first and returned at once: nothing in the context can move an owner-approval action.
  if (rule.route === 'owner-approval') return {route: 'owner-approval', row: rule.row, reason: 'owner-only'};
  if (rule.route === 'ops') return {route: 'ops', row: rule.row, reason: 'table'};
  if (context.frozen) return {route: 'ops', row: rule.row, reason: 'frozen'};
  if (context.privateProject && rule.grant) return {route: 'ops', row: rule.row, reason: 'private'};
  if (rule.grant) {
    const grants = context.grants instanceof Set ? context.grants : new Set(context.grants ?? []);
    if (!grants.has(rule.grant)) return {route: 'ops', row: rule.row, reason: 'no-grant'};
  }
  return {route: 'direct', row: rule.row, reason: 'table'};
}

/**
 * AgentsToZ MCP tools whose effect is an owner-approval action. None may be pre-approved for a worker another device
 * started (OPS, CEO, question or team member: src/opsWorkerToolApproval.ts); the test checks every list against this one.
 */
export const OWNER_APPROVAL_MCP_TOOLS = Object.freeze({
  agentstoz_use_create_project: 'create-project',
  agentstoz_use_register_existing_project: 'create-project',
  agentstoz_use_create_github_repository: 'create-project',
  agentstoz_use_select_workroom_account: 'account-change',
  agentstoz_use_account_vault: 'account-change',
  agentstoz_use_platform_cli: 'account-change',
  agentstoz_use_propose_control_memory: 'operating-memory-change',
  agentstoz_use_manage_common_memory: 'operating-memory-change',
  agentstoz_use_computer: 'screen-control',
  agentstoz_use_computer_session: 'screen-control',
} as const satisfies Record<string, DeviceReachAction>);

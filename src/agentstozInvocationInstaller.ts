import {
  existsSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, isAbsolute } from 'node:path';
import {agyGlobalConfigDir} from './agentOutputStyleInstaller';
import {cutManagedBlock} from './agentOutputStyle';
import {CONTROL_PROFILE_ALIASES} from './controlProfileContract';
import {AGENTSTOZ_TARGET_ALIAS_GUIDANCE} from './conversationTargetAlias';
import {AGENTSTOZ_MENTION_GUIDANCE} from './agentstozMention';
import {AGENTSTOZ_TEAM_SKILL, AGENTSTOZ_TEAM_SKILL_NAME} from './agentstozTeamSkill';
import {AGENTSTOZ_SESSION_SKILL, AGENTSTOZ_SESSION_SKILL_NAME} from './agentstozSessionSkill';
import {AZ_BROWSER_SKILL_FILES, AZ_BROWSER_SKILL_MARKER, AZ_BROWSER_SKILL_NAME, AZ_BROWSER_SKILL_VERSION, azBrowserSkillStampedVersion} from './azBrowserSkill';
import {UNFINISHED_WORK_MANAGED_MARKER, UNFINISHED_WORK_SKILL, UNFINISHED_WORK_SKILL_NAME, UNFINISHED_WORK_SKILL_VERSION} from './unfinishedWorkSkill';

export const AGENTSTOZ_INVOCATION_VERSION = 17;
const START = '<!-- AgentsToZ invocation:start -->';
const END = '<!-- AgentsToZ invocation:end -->';
const VERSION_STAMP = `<!-- AgentsToZ invocation-version:${AGENTSTOZ_INVOCATION_VERSION} -->`;

const BODY = `# AgentsToZ conversational control

Treat an explicit \`/agentstoz\`, \`$agentstoz\`, or a request addressed to “AgentsToZ”/“에이전츠투지”/“아젠투지” as a request to use the installed \`agentstoz_use_*\` MCP tools.

Shared invocation aliases: ${CONTROL_PROFILE_ALIASES.join(', ')}. Recognize direct requests; a quotation or mere mention is not an execution request. A name-only greeting reads profile status and does not create a mission.

${AGENTSTOZ_TARGET_ALIAS_GUIDANCE} Use \`agentstoz_use_resolve_target\` before acting on any of these aliases. The result selects a target; only a successful Workroom action proves where the work record belongs.

${AGENTSTOZ_MENTION_GUIDANCE}

- First call \`agentstoz_use_get_control_profile\` to resolve the connected user profile, independent of the current folder or AI. Read relevant operating memory with \`agentstoz_use_recall_control_context\`; target project memory remains separate. Do not create a replacement Control on connection or memory errors.
- When the user says “아젠투지, 기억해” or explicitly asks AgentsToZ to remember an operating decision, submit it with \`agentstoz_use_propose_control_memory\`. For a shared Control folder, a candidate is not a completed save and only the authenticated person may review it in the AgentsToZ panel or SAS-approved remote control. Never call a review endpoint or approve your own candidate. A local-only app-data profile may report \`saved=true\` immediately.
- Use MCP tools directly. Do not replace them with curl, shell networking, or guessed local paths.
- List projects or workspace roots first and use only IDs returned by those tools.
- A project ID belongs to the answering device. Devices sharing one project memory can have different project IDs and the same memory ID. For an existing session, keep the destination device, its project ID, and the atzs_ session number together. Call agentstoz_use_managed_sessions on that device with its portId (or target: "ops"). List first if needed, then resolve the exact number before acting. Use returned native routes only through their existing authorized connections. For your own MCP connection, read selfSessionNumber and use agentstoz_use_managed_session_message bind only after confirming the project when the app supplies no workspace. Use that tool for messages to surface=mcp with the exact project and session number. Queueing is not delivery. If that device or session is unavailable, report it and preserve the requested destination. A session number grants no execution access.
- Creating a project uses \`agentstoz_use_create_project\`; it creates the folder, initializes Git with an initial commit, registers the project, and initializes DEV long-term memory.
- Registering an existing folder uses \`agentstoz_use_register_existing_project\` after listing workspace roots. Give its exact folder name directly under a registered root; registration preserves its Git and memory files. If that root is not registered, add it in the app first.
- Before creating a project, ask about a GitHub repository only when the user has not already decided. Repository visibility must be explicit. Creating the local project does not require GitHub.
- Before an AI launch, follow the shared choice preparation above; a tool name is not the user's surface choice. After the choices are resolved, pass the chosen surface explicitly to the matching launch tool, including internal for a Workroom. For an explicitly selected Workroom, start or list a session, read its initial output, and then send the instruction. Supported agents are Codex, Claude, Hermes, and agy.
- For a new agent in an explicitly selected remote Paseo workspace, resolve the registered project and call \`agentstoz_use_paseo_launch\`. List linked routes and read the selected provider's models before launch. Use the exact returned workspace route and agreed model, or model=auto when the person delegates automatic choice. After an uncertain launch use receipt with the original route and requestId. Use result with the same route and requestId to read the verified original response.
- For a task directed to another device's OPS, use \`agentstoz_use_list_ops_devices\`, select its exact endpointId, then \`agentstoz_use_submit_ops_request\` and \`agentstoz_use_wait_ops_request\` until its actual result. The receiving device opens its own configured OPS AI. Preserve endpointId/requestId and exact text on retry; use \`agentstoz_use_get_ops_request_result\` after interruption. Admission or a window is not completion. A receiving OPS worker submits its actual result and evidence with \`agentstoz_use_complete_ops_request\` using its private task capability. Never expose that capability or automatically replay an unknown outcome with a fresh ID.
- To ask every community OPS the same question, call \`agentstoz_use_ask_community_ops\` once with a new fanoutId, then \`agentstoz_use_wait_community_ops\` with the same fanoutId while waitAgain is true. Report each device's answer separately; do not merge them or save another device's answer as memory.
- To split a registered project's tester run across community Macs, only on the user's explicit request, call \`agentstoz_use_run_tester_shards\` once with a new runId (the commit must already be pushed), then \`agentstoz_use_wait_tester_shards\` with the same runId while waitAgain is true. Report each device's checks separately; only a passed verdict is a pass, and never resend under a new runId.
- Use a durable mission only when the user requests continuing orchestration or the work spans multiple projects or agents. After a restart, resume only on an explicit request to continue.
- For 팀 작전 (one task split across several AI agents, each in its own git worktree, one leader merging), follow the ${AGENTSTOZ_TEAM_SKILL_NAME} skill and its \`agentstoz_use_*_team\` tools. Any model can lead.
- For 미처리·미완료 업무/과제, 후속 작업, backlog or 장기기억 진행 현황 of a registered AgentsToZ project (current or named, e.g. 아젠투지데브), follow the ${UNFINISHED_WORK_SKILL_NAME} skill (Claude \`/${UNFINISHED_WORK_SKILL_NAME}\`, Codex \`$${UNFINISHED_WORK_SKILL_NAME}\`): read-only; improvement instructions only after the user picks.
- Report success only from a successful MCP result. If the tools are unavailable, say that the local AgentsToZ bridge is offline.

Arguments or the words following the invocation are the user's request. Continue naturally when the invocation is spoken in an active voice conversation.`;

function managedBlock(): string {
  return `${START}\n${VERSION_STAMP}\n${BODY}\n${END}`;
}

/**
 * Never downgrade. Every installed app rewrites these files when its sidecar starts, so an older
 * build (a backup bundle, another device's checkout, a dev api-server) used to roll a newer block
 * back until the newer app started again. A copy stamped with a higher version is kept; an equal,
 * older or unstamped one is replaced as before. Builds before invocation 10 lack this check and
 * still rewrite once when they start.
 */
function newerInvocation(text: string): boolean {
  const stamp = /<!-- AgentsToZ invocation-version:(\d+) -->/.exec(text);
  return !!stamp && Number(stamp[1]) > AGENTSTOZ_INVOCATION_VERSION;
}

const MENTIONS_START = '<!-- AgentsToZ mentions:start -->', MENTIONS_END = '<!-- AgentsToZ mentions:end -->';
/** The invocation block already carries the @/# guidance (AGENTSTOZ_MENTION_GUIDANCE). A separate mentions block left by an
 *  older installer in the same file loaded it twice on every request (2026-12-16: ~/.claude/CLAUDE.md held invocation v17
 *  and mentions v1). Only our own marker block is removed; the bytes around it stay. */
function withoutMentionsBlock(text: string): string {
  const a = text.indexOf(MENTIONS_START), b = text.indexOf(MENTIONS_END);
  if (a < 0 || b < a) return text;
  const before = text.slice(0, a).replace(/\n+$/u, '\n'), after = text.slice(b + MENTIONS_END.length).replace(/^\n+/u, '');
  return after ? `${before}\n${after}` : before;
}

export function withAgentsToZInvocation(existing: string): string {
  const result = withAgentsToZInvocationBlock(existing);
  return result.includes(START) ? withoutMentionsBlock(result) : result;
}

function withAgentsToZInvocationBlock(existing: string): string {
  const block = managedBlock();
  const start = existing.indexOf(START);
  const end = existing.indexOf(END);
  if (start >= 0 && end >= start) {
    if (newerInvocation(existing.slice(start, end))) return existing;
    const after = end + END.length;
    return `${existing.slice(0, start)}${block}${existing.slice(after)}`;
  }
  return `${existing.trimEnd()}${existing.trim() ? '\n\n' : ''}${block}\n`;
}

const SKILL = `---
name: agentstoz
description: "Control AgentsToZ through installed MCP tools for /agentstoz, $agentstoz, a direct AgentsToZ request, @OPS, @project-DEV, @project-USE, or a #project memory reference in a connected agent CLI or app."
---

${VERSION_STAMP}
${BODY}
`;

const CLAUDE_COMMAND = `---
description: Control AgentsToZ projects, memory, missions, and Workroom agents
argument-hint: "[request]"
---

${VERSION_STAMP}
${BODY}

Handle this request now: $ARGUMENTS
`;

const CLAUDE_REMEMBER_COMMAND = `---
description: Propose one AgentsToZ operating-memory item without approving it
argument-hint: "[what to remember]"
---

Call \`agentstoz_use_get_control_profile\`, then call \`agentstoz_use_propose_control_memory\` once for this explicit request: $ARGUMENTS

Use a stable request ID for retries. If the result is pending, say clearly that it is only a candidate and has not been saved. Never call a review or approval endpoint. If the result explicitly returns \`saved=true\` for a local-only app-data profile, report that local save accurately.
`;

const HERMES_REMEMBER_SKILL = `---
name: remember_agentstoz
description: Propose an AgentsToZ operating-memory item when the user says 아젠투지, 기억해 or invokes /remember_agentstoz.
---

Call \`agentstoz_use_get_control_profile\`, then call \`agentstoz_use_propose_control_memory\` once with the user's explicit operating decision. Use a stable request ID for retries. A shared Control-folder result is only a candidate until an authenticated person reviews it; never review or approve it yourself. A local-only app-data result may explicitly return \`saved=true\`.
`;

export type AgentsToZInvocationTarget = 'codex' | 'claude' | 'antigravity' | 'hermes';
export interface AgentsToZInvocationInstallResult {
  target: AgentsToZInvocationTarget;
  paths: string[];
  changed: boolean;
}

function atomicWrite(path: string, content: string): boolean {
  const destination = existsSync(path) && lstatSync(path).isSymbolicLink() ? realpathSync(path) : path;
  const previous = existsSync(destination) ? readFileSync(destination, 'utf8') : null;
  if (previous === content) return false;
  mkdirSync(dirname(destination), { recursive: true });
  const temp = `${destination}.tmp-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, destination);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
  return true;
}

/** A whole file that carries BODY: a copy stamped newer than ours stays as it is (see newerInvocation). */
function invocationFile(path: string, content: string): [string, string] {
  const current = read(path);
  return [path, newerInvocation(current) ? current : content];
}

function installTarget(target: AgentsToZInvocationTarget, writes: Array<[string, string]>): AgentsToZInvocationInstallResult {
  let changed = false;
  for (const [path, content] of writes) changed = atomicWrite(path, content) || changed;
  return { target, paths: writes.map(([path]) => path), changed };
}

// A user may already own a skill with this generic name. Never overwrite or follow
// a foreign file/symlink; future versions may replace only our own managed skill.
// The folder is checked too: a symlinked folder would carry the write to wherever it
// points, and a folder holding someone else's files is theirs even without a SKILL.md.
// Only an empty folder (or one left with our own interrupted temp file) is taken over.
function unfinishedSkillWrite(skillsDir: string): Array<[string, string]> {
  const folder = join(skillsDir, UNFINISHED_WORK_SKILL_NAME);
  const path = join(folder, 'SKILL.md');
  const info = (target: string) => { try { return lstatSync(target); } catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; } };
  const folderInfo = info(folder);
  if (!folderInfo) return [[path, UNFINISHED_WORK_SKILL]];
  if (folderInfo.isSymbolicLink() || !folderInfo.isDirectory()) return [];
  const skillInfo = info(path);
  if (skillInfo) {
    if (skillInfo.isSymbolicLink() || !skillInfo.isFile()) return [];
    const current = readFileSync(path, 'utf8');
    if (!current.includes(UNFINISHED_WORK_MANAGED_MARKER)) return [];
    // Never downgrade our own skill either; the unstamped first release counts as version 1.
    const stamp = /<!-- AgentsToZ agentstoz-unfinished-work skill-version:(\d+) -->/.exec(current);
    if (Number(stamp?.[1] ?? 1) > UNFINISHED_WORK_SKILL_VERSION) return [[path, current]];
    return [[path, UNFINISHED_WORK_SKILL]];
  }
  if (readdirSync(folder).some(name => !name.startsWith('SKILL.md.tmp-'))) return [];
  return [[path, UNFINISHED_WORK_SKILL]];
}

/**
 * The agentstoz-browser skill is a folder of files (SKILL.md first, then its references). The same ownership rules as
 * the unfinished-work skill, per file: a folder that is a link or holds someone else's files is left alone; a file is
 * written only where nothing is, or over our own marked copy that is not newer; nothing is written through a link.
 */
function browserSkillWrites(skillsDir: string): Array<[string, string]> {
  const folder = join(skillsDir, AZ_BROWSER_SKILL_NAME);
  const info = (target: string) => { try { return lstatSync(target); } catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; } };
  const folderInfo = info(folder);
  if (folderInfo) {
    if (folderInfo.isSymbolicLink() || !folderInfo.isDirectory()) return [];
    const skillInfo = info(join(folder, 'SKILL.md'));
    if (skillInfo) {
      if (skillInfo.isSymbolicLink() || !skillInfo.isFile()) return [];
      if (!readFileSync(join(folder, 'SKILL.md'), 'utf8').includes(AZ_BROWSER_SKILL_MARKER)) return [];
    } else if (readdirSync(folder).some(name => !name.startsWith('SKILL.md.tmp-'))) return [];
  }
  const writes: Array<[string, string]> = [];
  for (const [relative, content] of AZ_BROWSER_SKILL_FILES) {
    const path = join(folder, relative);
    if (dirname(path) !== folder) {
      const parent = info(dirname(path));
      if (parent && (parent.isSymbolicLink() || !parent.isDirectory())) continue;
    }
    const fileInfo = info(path);
    if (fileInfo) {
      if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) continue;
      const current = readFileSync(path, 'utf8');
      if (!current.includes(AZ_BROWSER_SKILL_MARKER)) continue;
      // Never downgrade our own copy: a newer app's file stays.
      if (azBrowserSkillStampedVersion(current) > AZ_BROWSER_SKILL_VERSION) { writes.push([path, current]); continue; }
    }
    writes.push([path, content]);
  }
  return writes;
}

// The CLI has its own skill home; do not create a missing CLI home or write
// through a symlinked parent when installing this managed skill.
function agyCliSkillsDir(home: string): string | null {
  const gemini = join(home, '.gemini');
  const cli = join(gemini, 'antigravity-cli');
  const skills = join(cli, 'skills');
  try {
    for (const path of [gemini, cli]) {
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isDirectory()) return null;
    }
    try {
      const info = lstatSync(skills);
      if (info.isSymbolicLink() || !info.isDirectory()) return null;
    } catch (error: any) {
      if (error?.code !== 'ENOENT') return null;
    }
    return skills;
  } catch { return null; }
}

/** Only a caller that has verified the agy executable may request its first CLI home. */
export function reconcileAgyCliUnfinishedWork(home: string, options: {createCliHome?: boolean} = {}): AgentsToZInvocationInstallResult {
  let skills = agyCliSkillsDir(home);
  if (!skills && options.createCliHome) {
    const gemini = join(home, '.gemini');
    const cli = join(gemini, 'antigravity-cli');
    try {
      const parent = lstatSync(gemini);
      if (parent.isDirectory() && !parent.isSymbolicLink()) {
        try { mkdirSync(cli, {mode: 0o700}); }
        catch (error: any) { if (error?.code !== 'EEXIST') throw error; }
        skills = agyCliSkillsDir(home);
      }
    } catch (error: any) { if (error?.code !== 'ENOENT') throw error; }
  }
  return installTarget('antigravity', skills ? unfinishedSkillWrite(skills) : []);
}

function localInvocationSkillPath(home: string, agent: 'codex' | 'claude'): string {
  return join(home, `.${agent}`, 'skills', 'agentstoz', 'SKILL.md');
}

export function installAgentsToZInvocation(input: { home: string; hermesHome?: string | null; hermesHomes?: readonly string[] }): AgentsToZInvocationInstallResult[] {
  // Decided before anything is written: agy's config folder must be agy's own, never one made here.
  const agyConfig = agyGlobalConfigDir(input.home);
  const agyCliSkills = agyCliSkillsDir(input.home);
  const results = [
    installTarget('codex', [
      invocationFile(localInvocationSkillPath(input.home, 'codex'), SKILL),
      [join(input.home, '.codex', 'skills', AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_TEAM_SKILL],
      [join(input.home, '.codex', 'skills', AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_SESSION_SKILL],
      ...unfinishedSkillWrite(join(input.home, '.codex', 'skills')),
      ...browserSkillWrites(join(input.home, '.codex', 'skills')),
      [join(input.home, '.codex', 'AGENTS.md'), withAgentsToZInvocation(read(join(input.home, '.codex', 'AGENTS.md')))],
    ]),
    installTarget('claude', [
      invocationFile(join(input.home, '.claude', 'commands', 'agentstoz.md'), CLAUDE_COMMAND),
      [join(input.home, '.claude', 'commands', 'remember_agentstoz.md'), CLAUDE_REMEMBER_COMMAND],
      invocationFile(localInvocationSkillPath(input.home, 'claude'), SKILL),
      [join(input.home, '.claude', 'skills', AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_TEAM_SKILL],
      [join(input.home, '.claude', 'skills', AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_SESSION_SKILL],
      ...unfinishedSkillWrite(join(input.home, '.claude', 'skills')),
      ...browserSkillWrites(join(input.home, '.claude', 'skills')),
      [join(input.home, '.claude', 'CLAUDE.md'), withAgentsToZInvocation(read(join(input.home, '.claude', 'CLAUDE.md')))],
    ]),
    installTarget('antigravity', [
      invocationFile(join(input.home, '.gemini', 'skills', 'agentstoz', 'SKILL.md'), SKILL),
      [join(input.home, '.gemini', 'skills', AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_TEAM_SKILL],
      [join(input.home, '.gemini', 'skills', AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_SESSION_SKILL],
      ...unfinishedSkillWrite(join(input.home, '.gemini', 'skills')),
      ...browserSkillWrites(join(input.home, '.gemini', 'skills')),
      // The IDE/config customization home and the CLI skill home are separate.
      // Only use each when its own pre-existing home is present.
      ...(agyConfig ? [invocationFile(join(agyConfig, 'skills', 'agentstoz', 'SKILL.md'), SKILL), [join(agyConfig, 'skills', AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_TEAM_SKILL] as [string, string],
        [join(agyConfig, 'skills', AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_SESSION_SKILL] as [string, string]] : []),
      ...(agyConfig ? unfinishedSkillWrite(join(agyConfig, 'skills')) : []),
      ...(agyConfig ? browserSkillWrites(join(agyConfig, 'skills')) : []),
      ...(agyCliSkills ? unfinishedSkillWrite(agyCliSkills) : []),
      [join(input.home, '.gemini', 'GEMINI.md'), withAgentsToZInvocation(read(join(input.home, '.gemini', 'GEMINI.md')))],
      ...(agyConfig ? [[join(agyConfig, 'GEMINI.md'), withAgentsToZInvocation(read(join(agyConfig, 'GEMINI.md')))] as [string, string]] : []),
    ]),
  ];
  for (const hermesHome of new Set([input.hermesHome, ...(input.hermesHomes ?? [])].filter((value):value is string=>!!value))) {
    results.push(installTarget('hermes', [
      invocationFile(join(hermesHome, 'skills', 'agentstoz', 'SKILL.md'), SKILL),
      [join(hermesHome, 'skills', 'remember_agentstoz', 'SKILL.md'), HERMES_REMEMBER_SKILL],
      [join(hermesHome, 'skills', AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_TEAM_SKILL],
      [join(hermesHome, 'skills', AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), AGENTSTOZ_SESSION_SKILL],
      ...unfinishedSkillWrite(join(hermesHome, 'skills')),
      ...browserSkillWrites(join(hermesHome, 'skills')),
      [join(hermesHome, 'SOUL.md'), withAgentsToZInvocation(read(join(hermesHome, 'SOUL.md')))],
    ]));
  }
  return results;
}

function read(path: string): string {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

// What makes a file at one of the installer's own paths ours. A same-named file without it is someone
// else's and is never deleted.
type Owner = (content: string) => boolean;
const ownsInvocation: Owner = text => text.includes('<!-- AgentsToZ invocation-version:');
const ownsTeam: Owner = text => text.includes(`name: ${AGENTSTOZ_TEAM_SKILL_NAME}\n`) && text.includes('agentstoz_use_create_team');
const ownsSession: Owner = text => text.includes(`name: ${AGENTSTOZ_SESSION_SKILL_NAME}\n`) && text.includes('agentstoz_use_session_card');
const ownsRemember: Owner = text => text.includes('AgentsToZ') && text.includes('agentstoz_use_propose_control_memory');
const ownsUnfinished: Owner = text => text.includes(UNFINISHED_WORK_MANAGED_MARKER);
const ownsBrowser: Owner = text => text.includes(AZ_BROWSER_SKILL_MARKER);
// The browser skill's files, deepest first, so its references folder is empty before the skill folder is tried.
const browserSkillFootprint = (dir: string): Array<[string, Owner]> =>
  [...AZ_BROWSER_SKILL_FILES].reverse().map(([relative]) => [join(dir, AZ_BROWSER_SKILL_NAME, relative), ownsBrowser] as [string, Owner]);

/** Every file installAgentsToZInvocation can leave behind: whole files (with their owner test) and instruction files holding the block. */
function invocationFootprint(input: { home: string; hermesHomes?: readonly string[] }): { files: Array<[string, Owner]>; blocks: string[] } {
  const skills = (dir: string): Array<[string, Owner]> => [
    [join(dir, 'agentstoz', 'SKILL.md'), ownsInvocation],
    [join(dir, AGENTSTOZ_TEAM_SKILL_NAME, 'SKILL.md'), ownsTeam],
    [join(dir, AGENTSTOZ_SESSION_SKILL_NAME, 'SKILL.md'), ownsSession],
    [join(dir, UNFINISHED_WORK_SKILL_NAME, 'SKILL.md'), ownsUnfinished],
    ...browserSkillFootprint(dir),
  ];
  const agyConfig = agyGlobalConfigDir(input.home);
  const agyCliSkills = agyCliSkillsDir(input.home);
  const files: Array<[string, Owner]> = [
    ...skills(join(input.home, '.codex', 'skills')),
    [join(input.home, '.claude', 'commands', 'agentstoz.md'), ownsInvocation],
    [join(input.home, '.claude', 'commands', 'remember_agentstoz.md'), ownsRemember],
    ...skills(join(input.home, '.claude', 'skills')),
    ...skills(join(input.home, '.gemini', 'skills')),
    ...(agyConfig ? skills(join(agyConfig, 'skills')) : []),
    ...(agyCliSkills ? [[join(agyCliSkills, UNFINISHED_WORK_SKILL_NAME, 'SKILL.md'), ownsUnfinished] as [string, Owner]] : []),
  ];
  const blocks = [
    join(input.home, '.codex', 'AGENTS.md'),
    join(input.home, '.claude', 'CLAUDE.md'),
    join(input.home, '.gemini', 'GEMINI.md'),
    ...(agyConfig ? [join(agyConfig, 'GEMINI.md')] : []),
  ];
  for (const hermesHome of new Set(input.hermesHomes ?? [])) {
    files.push(...skills(join(hermesHome, 'skills')), [join(hermesHome, 'skills', 'remember_agentstoz', 'SKILL.md'), ownsRemember]);
    blocks.push(join(hermesHome, 'SOUL.md'));
  }
  return { files, blocks };
}

/** A regular file of ours, reached without following a link at the file or at its skill folder. */
function ownedFile(path: string, owns: Owner): boolean {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) return false;
    if (basename(path) === 'SKILL.md' && lstatSync(dirname(path)).isSymbolicLink()) return false;
    // A file inside the browser skill's references folder: neither that folder nor the skill folder may be a link.
    if (owns === ownsBrowser && basename(path) !== 'SKILL.md' && (lstatSync(dirname(path)).isSymbolicLink() || lstatSync(dirname(dirname(path))).isSymbolicLink())) return false;
    return owns(readFileSync(path, 'utf8'));
  } catch { return false; }
}

export function agentsToZLocalSkillInstalled(home: string, agent: 'codex' | 'claude'): boolean {
  return ownedFile(localInvocationSkillPath(home, agent), ownsInvocation);
}

/** Whether any part of the integration is on disk now (status for the consent card; no write). */
export function agentsToZInvocationInstalled(input: { home: string; hermesHomes?: readonly string[] }): boolean {
  const { files, blocks } = invocationFootprint(input);
  return files.some(([path, owns]) => ownedFile(path, owns)) || blocks.some(path => read(path).includes(START));
}

/**
 * Undo installAgentsToZInvocation: delete only our own skill and command files (a skill folder goes only
 * when it is then empty) and cut only the AgentsToZ invocation block out of each instruction file,
 * every byte outside it kept. A newer app's copy is AgentsToZ's too and goes as well; someone else's
 * same-named file, or one reached through a link, stays.
 */
export function removeAgentsToZInvocation(input: { home: string; hermesHomes?: readonly string[] }): AgentsToZInvocationRemoveResult {
  const { files, blocks } = invocationFootprint(input);
  const removed: string[] = [];
  for (const [path, owns] of files) {
    if (!ownedFile(path, owns)) continue;
    unlinkSync(path);
    removed.push(path);
    // rmdir removes only an empty folder: anything a person added keeps its folder.
    if (basename(path) === 'SKILL.md' || owns === ownsBrowser) try { rmdirSync(dirname(path)); } catch {}
  }
  for (const path of blocks) {
    const current = read(path);
    const next = cutManagedBlock(current, START, END);
    if (next !== current && atomicWrite(path, next)) removed.push(path);
  }
  return { removed };
}
export interface AgentsToZInvocationRemoveResult { removed: string[] }

/** Include only real configured homes; do not make a missing CLI look installed. */
export function configuredHermesInvocationHomes(home:string, activeHome?:string):string[]{
  const roots=[join(home,'.hermes'),...(activeHome?[activeHome]:[])];
  const profileRoot=join(home,'.hermes','profiles');
  if(existsSync(profileRoot)){
    const info=lstatSync(profileRoot);if(info.isDirectory()&&!info.isSymbolicLink()){
      for(const child of readdirSync(profileRoot,{withFileTypes:true}).slice(0,100))if(child.isDirectory()&&!child.isSymbolicLink())roots.push(join(profileRoot,child.name));
    }
  }
  return [...new Set(roots)].filter(root=>{
    if(!isAbsolute(root)||!existsSync(root)||lstatSync(root).isSymbolicLink())return false;
    const config=join(root,'config.yaml');return existsSync(config)&&lstatSync(config).isFile()&&!lstatSync(config).isSymbolicLink();
  });
}

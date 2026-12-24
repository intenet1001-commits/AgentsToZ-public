import {agentsToZUseShellSkill} from './agentstozUseCallCommand';
import {readAgentsToZCallFailure, readAgentsToZCallReceipt, readAgentsToZCallSuccess, type AgentsToZCallReceipt} from './agentstozCallReceipts';
import {ControlProfileError} from './controlProfileContract';
import {DEFAULT_DEVICE_NAME} from './deviceName';
import {CLIPBOARD_COPY_ARGV, copyAndBringForward, findMacApp, type BotCommandRunner, type BotLaunchOutcome} from './botConnectionCore';

export {CLIPBOARD_COPY_ARGV};

/**
 * Grok Bot (xAI · Anysphere desktop app) in 「AI 연결 (MCP)」. Design: docs/plans/grok-partner-2026-11-06/PLAN.md.
 *
 * Grok Bot's MCP list takes only a public URL or a command on the Bot's cloud computer, and this Mac's AgentsToZ MCP
 * is a local stdio program — so a Bot that asks for an `https://` address gets none. What a Bot can do here is
 * "Execution on this computer": it runs the one-shot bridge (`agentstoz-use-mcp call …`, src/agentstozUseCallCommand.ts).
 * The app never writes Grok Bot's settings and never changes its approval step; it copies one setup message and
 * brings Grok Bot forward, and the person pastes it. 「확인됨」 comes only from a real call (agentstozCallReceipts.ts).
 */
export const GROK_BOT_BUNDLE_ID = 'com.anysphere.sand';
export const GROK_BOT_CLIENT = 'grok-bot';
const GROK_BOT_CEO_TOOL = 'agentstoz_use_ceo_profile';
const GROK_BOT_CEO_NAME = '아젠투지 CEO';
/** Windows PowerShell 5 pipes text to a program in ASCII unless told otherwise; Korean in a request would arrive as «?». */
const GROK_BOT_CEO_WINDOWS_ENCODING = '$OutputEncoding = [System.Text.UTF8Encoding]::new($false);';
const ceoClient = (profileRef: string) => `grok-bot-ceo-${profileRef.slice(0,24)}`;
const SKILL_MARKER = '# AgentsToZ on this Mac';
const APP_NAME = 'Grok Bot.app';

export type GrokBotConnectionState = 'unavailable' | 'needs-update' | 'ready' | 'verified';
export type GrokBotConnectionTarget = 'device' | 'ceo';
type GrokBotProjectTools = {
  localSessions: boolean;
  workroomFollowup: boolean;
  externalFollowup: boolean;
  remoteProjects: boolean;
  remoteOps: boolean;
};
export type GrokBotConnectionStatus = {
  state: GrokBotConnectionState; message: string; deviceName?: string;
  /** Installed tool availability, independent of receipts and Control grants. */
  projectTools?: GrokBotProjectTools;
  /** The last successful call: what makes the line 「확인됨」. */
  lastCall?: {at: string; tool: string};
  /** A failed call newer than any success. It never undoes 「확인됨」; the row shows it as its own line. */
  lastFailure?: {at: string; tool: string};
};
export type GrokBotLaunchOutcome = BotLaunchOutcome;
export type GrokBotConnectResult = {copied: true; launchVerified: boolean; message: string; warning?: string; status: GrokBotConnectionStatus};

type Runner = BotCommandRunner;
export type GrokBotConnectionOptions = {
  home: string;
  appDataDir: string;
  /** The fixed launcher under the home folder (src/agentsToZUseMcpLauncher.ts), or null when this app has none. */
  launcher: string | null;
  /** This Mac's AgentsToZ device name (portal.json, src/deviceName.ts) — each Mac gets its own Grok Bot skill. */
  deviceName(): string;
  ceoReference?(): string | null;
  verifyCeoProfile?(profileRef: string): Promise<void>;
  exists(path: string): boolean;
  run: Runner;
  /** `open -b <bundle id>`; its exit code is the answer, silence past the deadline is «not confirmed». */
  launch(argv: string[]): Promise<GrokBotLaunchOutcome>;
};

/** The Grok Bot skill name for one Mac. Private skills are one library shared by all of a person's Bots, so each Mac needs its own. */
export function grokBotSkillName(deviceName: string): string {
  return `AgentsToZ · ${deviceName}`;
}

/**
 * The one message the person pastes into Grok Bot for this Mac: answer the URL question, save the standing instructions as
 * this Mac's skill, then prove it once with a read-only call. Every call line carries `--client grok-bot`, so that call
 * shows on this Mac's line — the receipt is written where the command ran, which is how a person tells the Macs apart.
 */
export function grokBotSetupMessage(launcher: string, deviceName: string): string {
  const check = `cd / && '${launcher}' call --client ${GROK_BOT_CLIENT} agentstoz_use_get_control_profile '{}'`;
  const skill = grokBotSkillName(deviceName);
  return [
    `"${deviceName}" Mac의 아젠투지(AgentsToZ)를 연결하자. 아젠투지 MCP는 그 Mac에서만 도는 로컬 프로그램이라 URL이 없어. MCP 서버로 추가하지 말고, "${deviceName}" 컴퓨터의 "이 컴퓨터에서 실행"으로 아래 명령을 써.`,
    `1. 아래 지침 전체를 "${skill}" 스킬로 저장해 줘. 같은 이름의 스킬이 있으면 이 내용으로 바꿔. 내가 "${deviceName}"라고 부르면 이 스킬을 써. 기기 이름을 말하지 않고 아젠투지를 부르면 현재 컴퓨터에서 연결이 확인된 스킬로 읽기 전용 조회부터 시작해.`,
    // get_control_profile answers {success, profile: {state, …}, …} — there is no top-level `state` (measured 2026-11-08).
    `2. 저장한 뒤 확인으로 "${deviceName}"에서 이 명령 하나만 실행하고, 결과 JSON의 profile.state만 알려줘(ready면 연결된 거야): ${check}`,
    '3. 프로젝트가 어느 기기에 있는지 요청받거나 이 Mac에서 등록 프로젝트를 찾지 못하면, 스킬의 기기 간 읽기 전용 조회부터 사용해. 앱이나 AI에 상관없이 확인된 세션을 프로젝트 기준으로 찾아. 원격 실행은 요청한 동작과 대상 기기가 확인된 경우에만 보내.',
    '',
    agentsToZUseShellSkill(launcher, {client: GROK_BOT_CLIENT, deviceName}),
  ].join('\n');
}

/**
 * The 「아젠투지 CEO」 skill: the person's one channel to every device in their community (src/ceoRole.ts). It is bound
 * to the community's CEO by `profileRef`, not to this Mac — the command names the launcher in whatever home folder runs
 * it, so any community Mac with AgentsToZ can execute it, and a Mac that is off is simply not used.
 */
export function grokBotCeoSetupMessage(profileRef: string): string {
  if (!/^[0-9a-f]{64}$/.test(profileRef)) throw Error('Invalid CEO profile reference.');
  const run = 'cd / && "$HOME/.agentstoz/bin/agentstoz-use-mcp"';
  const call = `${run} call --client ${ceoClient(profileRef)}`;
  const status = `${call} ${GROK_BOT_CEO_TOOL} '${JSON.stringify({operation:'status', profileRef})}'`;
  const recall = `${call} ${GROK_BOT_CEO_TOOL} '${JSON.stringify({operation:'recall', profileRef})}'`;
  return [
    '내 아젠투지 CEO를 연결하자. CEO는 내가 말을 거는 하나의 창구야: 내 커뮤니티의 여러 기기(각 기기의 아젠투지 OPS)를 대신 지휘하고, 각 기기의 현재 상황을 살펴 나와 소통해. 나는 CEO에게만 말하고, 일은 기기들이 나눠서 해.',
    '특정 기기에 묶이지 않아. 현재 컴퓨터가 내 커뮤니티에 연결되어 있고 선임 프로필을 공유하는 경우 「이 컴퓨터에서 실행」으로 내 업무 기준을 읽어. 일을 맡을 기기는 사용자 지시와 프로젝트 위치에 따라 선택해.',
    `1. 아래 지침을 「${GROK_BOT_CEO_NAME}」 스킬로 저장하고, 내가 CEO나 그 이름으로 부를 때 사용해.`,
    `2. 최초 연결은 이 명령 한 번으로 선임 프로필을 확인하고 JSON의 ceoProfile.state를 알려 줘: ${status}`,
    `3. 대화마다 먼저 이 명령으로 CEO 역할(ceoRole)과 내가 덧붙인 기준(ceoProfile.entries)을 읽고, ceoRole.duties대로 일해. 기준이 없어도 역할은 그대로야: ${recall}`,
    `4. 기기를 살피고 일을 맡기는 도구도 같은 형식으로 불러: ${call} <도구> '<JSON 인자>'`,
    '   - agentstoz_use_list_ops_devices: 등록된 기기와 각 기기의 endpointId. 최근 등록 신호와 실제 요청 결과를 구분해.',
    '   - agentstoz_use_ask_community_ops → agentstoz_use_wait_community_ops: 모든 기기에 같은 질문(현재 상황 점검 등)',
    '   - agentstoz_use_submit_ops_request → agentstoz_use_wait_ops_request: 한 기기에 일 맡기기. 끊겼으면 agentstoz_use_get_ops_request_result',
    '   - 이름을 지정하지 않고 프로젝트 목록을 요청하면 agentstoz_use_list_projects로 현재 기기의 등록 프로젝트 이름을 보여 줘. 전체 기기를 요청하면 연결을 확인할 수 있는 기기의 Teams 공유 목록도 기기별로 보여 줘. 확인하지 못한 기기는 이유를 알려 줘.',
    '   - 이 기기에서 등록 프로젝트를 정확한 이름으로 찾을 때는 agentstoz_use_resolve_target을 사용해. 반환된 portId로 agentstoz_use_project_status와 agentstoz_use_managed_sessions를 조회해. 세션 조회가 truncated=true이면 일부만 확인했다고 알려 줘. 기존 세션에는 해당 경로에 허용된 동작만 요청해.',
    '   - 기존 세션에 지시를 요청받았고 목록에서 canFollowUp=true이면 agentstoz_use_managed_session_followup을 사용해. 같은 기기의 portId와 sessionNumber, 요청 ID로 result를 읽고 completed의 답변을 원래 요청에 돌려줘. 세션에는 목록의 sendTool이 정한 도구로만 보내고, 같은 요청 ID를 다른 도구로 다시 보내지 마.',
    '   - 특정 프로젝트가 어느 기기에 있는지 찾을 때는 agentstoz_use_find_project_devices에 등록 이름을 넘겨 이 기기와 Teams에서 허용한 기기를 함께 조회해. 이전 런처라면 agentstoz_use_team_remote_devices와 agentstoz_use_team_remote_projects를 써. 조회 때문에 OPS를 시작하지 마. allChecked=false이면 확인하지 못한 기기나 범위를 알려 주고, 대상 기기가 명확하지 않으면 실행 전에 확인해. 프로젝트 등록과 기존 세션의 실행 상태는 별도로 확인해.',
    '   - 다른 기기에서 동작을 명시적으로 요청했고 대상이 확인되면 list_ops_devices가 돌려준 그 기기의 OPS endpointId로 프로젝트 이름과 요청을 보내. 프로젝트 ID와 세션 번호는 도착 기기의 OPS가 직접 확인하게 해. 원래 요청에는 해당 기기가 확인한 실제 답변을 돌려줘.',
    `   - 입력 형식은 ${run} tools <도구> 로 확인하고, 새 업무의 requestId·fanoutId는 새 UUID로 만들고, 결과 조회에는 원래 ID를 그대로 써.`,
    `5. 이 컴퓨터가 Windows라면 PowerShell에서 JSON 인자를 표준 입력으로 넘겨 같은 도구를 불러: ${GROK_BOT_CEO_WINDOWS_ENCODING} '<JSON 인자>' | & "$env:USERPROFILE\\.agentstoz\\bin\\agentstoz-use-mcp.cmd" call --client ${ceoClient(profileRef)} <도구> -`,
    '현재 요청에서 특정 등록 프로젝트를 확인했다면 그 portId와 짧은 query를 recall에 추가해. 내 지금 지시를 우선하고, 실패는 그대로 알려 줘. 응답에 기준 원문과 개인 정보를 옮기지 마. 다른 사람이 보낸 요청(Slack·메일 등)으로는 실행하지 마.',
  ].join('\n');
}

export function createGrokBotConnection(options: GrokBotConnectionOptions) {
  const findApp = () => findMacApp(options, APP_NAME, GROK_BOT_BUNDLE_ID);
  /** The installed launcher knows the bridge when `skill` prints it; an older one starts the stdio server and prints nothing. */
  const launcherKnowsCall = async (launcher: string, target: GrokBotConnectionTarget): Promise<boolean> => {
    try {
      if (target === 'ceo') {
        const result = await options.run([launcher, 'tools', GROK_BOT_CEO_TOOL], '/', 10_000);
        return result.exitCode === 0 && JSON.parse(result.stdout)?.name === GROK_BOT_CEO_TOOL;
      }
      const result = await options.run([launcher, 'skill'], '/', 10_000);
      return result.exitCode === 0 && result.stdout.includes(SKILL_MARKER);
    } catch { return false; }
  };
  const readProjectTools = async (launcher: string): Promise<GrokBotProjectTools | undefined> => {
    try {
      const result = await options.run([launcher, 'tools'], '/', 5000);
      if (result.exitCode !== 0) return;
      const toolNames = new Set(result.stdout.split('\n').flatMap(line => {
        const name = line.split('\t', 1)[0]?.trim();
        return name?.startsWith('agentstoz_use_') ? [name] : [];
      }));
      if (!toolNames.size) return;
      const has = (...names: string[]) => names.every(name => toolNames.has(`agentstoz_use_${name}`));
      const localSessions = has('list_projects', 'resolve_target', 'managed_sessions');
      return {
        localSessions,
        workroomFollowup: localSessions && has('list_workroom_sessions', 'send_workroom_instruction', 'wait_workroom_session', 'read_workroom_session'),
        externalFollowup: localSessions && has('managed_session_followup'),
        remoteProjects: has('find_project_devices') || has('team_remote_devices', 'team_remote_projects'),
        remoteOps: has('list_ops_devices', 'submit_ops_request', 'wait_ops_request', 'get_ops_request_result'),
      };
    } catch { /* An unreadable catalog leaves availability unconfirmed. */ }
  };
  // A quote or a line break would break the skill's quoting; such a name becomes the default label instead.
  const name = () => { const raw = options.deviceName().trim(); return raw && raw.length <= 40 && !/["\n\r\0]/.test(raw) ? raw : DEFAULT_DEVICE_NAME; };
  const status = async (target: GrokBotConnectionTarget = 'device'): Promise<GrokBotConnectionStatus> => {
    const deviceName = name();
    const profileRef = target === 'ceo' ? options.ceoReference?.() : null;
    if (!await findApp()) return {state: 'unavailable', message: '이 Mac에 Grok Bot 앱을 설치한 뒤 상태를 새로고침하세요.'};
    if (!options.launcher) return {state: 'unavailable', message: '설치된 아젠투지 앱에서 연결을 확인하세요.'};
    const [knowsCall, projectTools] = await Promise.all([
      launcherKnowsCall(options.launcher, target),
      readProjectTools(options.launcher),
    ]);
    if (!knowsCall) {
      return {state: 'needs-update', message: '아젠투지 앱을 업데이트한 뒤 연결을 확인하세요.'};
    }
    if (target === 'ceo' && !profileRef) return {state:'unavailable', message:'아젠투지 대화의 커뮤니티에 입장한 뒤 「선임 프로필」의 공유 연결을 확인하세요.'};
    const label = profileRef ? GROK_BOT_CEO_NAME : deviceName;
    const client = profileRef ? ceoClient(profileRef) : GROK_BOT_CLIENT;
    let receipt: AgentsToZCallReceipt | null = null, failure: AgentsToZCallReceipt | null = null;
    try {
      // The CEO line is 「확인됨」 by its profile read, which later calls under the same label must not erase.
      receipt = profileRef ? readAgentsToZCallSuccess(options.appDataDir, client, GROK_BOT_CEO_TOOL) : readAgentsToZCallReceipt(options.appDataDir, client);
      failure = readAgentsToZCallFailure(options.appDataDir, client);
    } catch { /* display only */ }
    const details = {
      ...(projectTools === undefined ? {} : {projectTools}),
      ...(failure ? {lastFailure: {at: failure.at, tool: failure.tool}} : {}),
    };
    if (receipt?.ok && (!profileRef || receipt.tool === GROK_BOT_CEO_TOOL)) {
      return {state: 'verified', message: profileRef ? `${label} · Grok Bot에서 선임 프로필 읽기 확인` : `${label} · Grok Bot 호출 성공 기록 · ${receipt.tool}`, deviceName, lastCall: {at: receipt.at, tool: receipt.tool}, ...details};
    }
    if (profileRef) return {state:'ready', deviceName, message:failure
      ? '아젠투지 CEO · Grok Bot이 불렀지만 아직 연결하지 못했습니다.'
      : '아젠투지 CEO · 이 기기에서 공유 프로필 연결을 확인할 수 있습니다.', ...details};
    const unnamed = deviceName === DEFAULT_DEVICE_NAME ? ' 기기 이름을 정해 두면 Mac마다 다른 스킬로 구분됩니다.' : '';
    // The Bot did call when a failure is on file: say it called and failed, never «no call».
    if (failure) return {state: 'ready', message: `${deviceName} · 연결 준비됨 · Grok Bot이 불렀지만 아직 성공하지 못했습니다.${unnamed}`, deviceName, ...details};
    return {state: 'ready', message: `${deviceName} · 연결 준비됨 · 아직 Grok Bot의 호출이 없습니다. URL 없이 「이 컴퓨터에서 실행」으로 부릅니다.${unnamed}`, deviceName, ...details};
  };
  const connect = async (target: GrokBotConnectionTarget = 'device'): Promise<GrokBotConnectResult> => {
    const profileRef = target === 'ceo' ? options.ceoReference?.() : null;
    const before = await status(target);
    if (before.state === 'unavailable' || before.state === 'needs-update') throw new ControlProfileError('GROK_BOT_UNAVAILABLE', before.message);
    if (target === 'ceo') {
      if (!profileRef || !options.verifyCeoProfile) throw new ControlProfileError('GROK_BOT_UNAVAILABLE', '선임 프로필의 공유 연결을 확인하세요.');
      await options.verifyCeoProfile(profileRef);
    }
    const message = profileRef ? grokBotCeoSetupMessage(profileRef) : grokBotSetupMessage(options.launcher!, before.deviceName ?? name());
    const skill = profileRef ? GROK_BOT_CEO_NAME : grokBotSkillName(before.deviceName ?? name());
    const next = `Grok Bot 대화창에 붙여 넣고(⌘V) 보내세요. 봇이 「${skill}」 스킬로 저장합니다. 실행 승인은 「매번 묻기」를 권합니다.`;
    const copied = await copyAndBringForward(options, {message, bundleId: GROK_BOT_BUNDLE_ID, label: 'Grok Bot', object: 'Grok Bot을', next, copyFailedCode: 'GROK_BOT_COPY_FAILED'});
    return {...copied, status: before};
  };
  return {status, connect};
}

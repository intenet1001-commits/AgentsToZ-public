import {activeDotProfile, recordDotUse} from './dotLocalConnection';
import type {AgentsToZUseCallDependencies} from './agentstozUseCallCommand';

type ReadTool = 'get_control_profile' | 'list_projects' | 'project_status' | 'managed_sessions';
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const label = (v: unknown) => typeof v === 'string' && v.length <= 100 ? v : null;

function managed(data: Row) {
  return {returned: Array.isArray(data.sessions) ? data.sessions.length : null,
    truncated: typeof data.truncated === 'boolean' ? data.truncated : null};
}

function observed(data: unknown) {
  if (!row(data)) return null;
  const installed = typeof data.captureInstalled === 'boolean' ? data.captureInstalled : null;
  const sessions = installed === true && Array.isArray(data.sessions) ? data.sessions : null;
  const live = sessions?.filter(s => s?.presence === 'live').length ?? null;
  const recent = sessions?.filter(s => s?.presence === 'recent').length ?? null;
  return {total: count(data.total), captureInstalled: installed, live, recent,
    other: sessions && live !== null && recent !== null ? sessions.length - live - recent : null};
}

// A fixed query, not a generic tool relay. Recheck the generation and current Control
// before each request and before publishing. The CLI never writes management state.
export async function runDotQuery(args: readonly string[], deps: AgentsToZUseCallDependencies,
  initialize: () => Promise<unknown>): Promise<number> {
  let failure = 'DOT_INVALID_REQUEST';
  try {
    const [id, input] = args;
    if (!id || args.length > 2 || (args.length === 2 && input !== '-')) throw Error();
    const guard = () => {
      failure = 'DOT_DISCONNECTED';
      const local = deps.dotContext?.();
      if (!local?.profileId || activeDotProfile(local.dir, id) !== local.profileId) throw Error();
      return local;
    };
    const current = guard();
    failure = 'DOT_INVALID_REQUEST';
    let name: string | undefined;
    if (input === '-') {
      const raw = await deps.readStdin();
      if (Buffer.byteLength(raw) > 1024) throw Error();
      const value: unknown = JSON.parse(raw);
      if (!row(value) || Object.keys(value).length !== 1 || typeof value.projectName !== 'string'
        || !value.projectName.trim() || value.projectName.length > 200 || /[\x00-\x1f]/.test(value.projectName)) throw Error();
      name = value.projectName;
    }
    guard();
    failure = 'DOT_BRIDGE_UNAVAILABLE';
    await initialize();
    let requestId = 1;
    async function read(tool: ReadTool, params: Row = {}): Promise<Row> {
      guard();
      failure = 'DOT_QUERY_FAILED';
      const response = await deps.handle({jsonrpc: '2.0', id: ++requestId, method: 'tools/call',
        params: {name: 'agentstoz_use_' + tool, arguments: params}});
      guard();
      failure = 'DOT_QUERY_FAILED';
      const result = response?.result;
      if (response?.error || !row(result) || result.isError || !Array.isArray(result.content)) throw Error();
      const data: unknown = JSON.parse(result.content.filter(c => c.type === 'text').map(c => c.text).join('\n'));
      if (!row(data) || data.success !== true) throw Error();
      return data;
    }
    const control = await read('get_control_profile');
    const device = control.thisDevice;
    if (!row(control.profile) || control.profile.state !== 'ready' || control.profile.profileId !== current.profileId || !row(device)) throw Error();
    const list = await read('list_projects');
    if (!Array.isArray(list.projects) || count(list.projectCount) === null) throw Error();
    const summary: Row = {seat: label(device.seat), platform: label(device.platform), appBuild: count(device.appBuild),
      mcpContract: label(device.mcpContract), projectCount: list.projectCount};
    if (name !== undefined) {
      const matches = list.projects.filter(p => row(p) && p.projectName === name);
      summary.matches = matches.length;
      summary.partial = list.truncated === true || list.projectCount !== list.projects.length;
      if (matches.length === 1 && !summary.partial) {
        const portId = matches[0]?.projectId;
        if (typeof portId !== 'string' || !portId) throw Error();
        summary.openSessions = observed((await read('project_status', {portId})).openSessions);
        summary.project = managed(await read('managed_sessions', {portId}));
      }
      summary.ops = managed(await read('managed_sessions', {target: 'ops'}));
    }
    const at = new Date().toISOString();
    guard();
    failure = 'DOT_RECEIPT_FAILED';
    if (!recordDotUse(current.dir, id, at)) { failure = 'DOT_DISCONNECTED'; throw Error(); }
    await deps.write(JSON.stringify({success: true, at, ...summary}) + '\n');
    return 0;
  } catch {
    // Never echo a handler error, project names, paths or the raw Control response.
    await deps.write(JSON.stringify({success: false, code: failure}) + '\n');
    return failure === 'DOT_INVALID_REQUEST' ? 2 : 1;
  }
}

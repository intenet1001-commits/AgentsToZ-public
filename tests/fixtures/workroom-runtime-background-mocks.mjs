import assert from 'node:assert/strict';
import {normalizeDeviceNotifySettings} from '../../src/deviceNotify.ts';

/** Local-only reads added by browser suggestions, Hermes picker, team status and schedule controls. Call only
 * after the fixture's origin guard; all other routes still reach its deny list.
 * These sessions belong to no team and use synthetic, ungated Hermes choices.
 */
export function workroomBackgroundResponse(path, method, body) {
  if (path === '/api/ports') {
    assert.equal(method, 'GET', 'Project suggestions permit a GET read only');
    assert.ok(body == null, 'Project suggestions read has no body');
    return [];
  }
  if (path === '/api/agent-runtime/terminals/accounts') {
    if (method === 'POST' && body?.operation === 'list' && ['codex', 'claude', 'hermes', 'agy'].includes(body.agent) &&
        Object.keys(body).sort().join(',') === 'agent,operation') return {accounts: [], setup: {}};
    return null;
  }
  if (path === '/api/agent-runtime/weekly-usage') {
    assert.equal(method, 'POST', 'Device banner fixture permits a POST read only');
    // The Mac page hands its notice choice to the sidecar host (src/deviceNotifyMacHost.ts). This fixture is a host that tells
    // nothing itself, like an older sidecar, so the page keeps its own notices; only a well-formed choice is accepted.
    if (body?.operation === 'device-notify') {
      assert.deepEqual(Object.keys(body).sort(), ['operation', 'settings'], 'Notice choice hand-over carries only the settings');
      assert.ok(normalizeDeviceNotifySettings(body.settings), 'Notice choice hand-over carries well-formed settings');
      return {deviceNotify: {events: []}};
    }
    assert.deepEqual(body, {operation: 'device-banner'}, 'Device banner fixture permits only a status read');
    return {banner: {available: false}};
  }
  if (path === '/api/agent-runtime/model-auto' || path === '/api/agent-runtime/generic-clis') {
    assert.equal(method, 'POST');
    assert.deepEqual(body, {}, 'Only the initial settings and availability reads are fixture data');
    return path.endsWith('/model-auto') ? {mode: 'off', default: 'off'} : {choices: []};
  }
  if (!['/api/agent-runtime/hermes-variants', '/api/agent-runtime/workroom-teams', '/api/agent-runtime/workroom-schedules'].includes(path)) return null;
  assert.equal(method, 'POST', 'Workroom background fixtures permit POST reads only');
  assert.ok(body && typeof body === 'object' && !Array.isArray(body), 'Background read requires an object');
  if (path === '/api/agent-runtime/workroom-schedules') {
    assert.deepEqual(Object.keys(body).sort(), ['operation', 'sessionId'], 'Schedule fixture permits only a session status read');
    assert.equal(body.operation, 'list');
    assert.match(body.sessionId, /^[A-Za-z0-9_-]{8,128}$/);
    return {success:true,enabled:false,snapshot:null,problem:'',schedules:[],runs:[]};
  }
  if (path === '/api/agent-runtime/hermes-variants') {
    assert.deepEqual(body, {}, 'Hermes availability is a read with no launch or credential arguments');
    return { checked: false, sessions: [], items: [
      { variant: 'claude', provider: 'anthropic', model: 'fixture-claude', available: true },
      { variant: 'codex', provider: 'openai-codex', model: 'fixture-codex', available: true },
    ] };
  }
  assert.deepEqual(Object.keys(body).sort(), ['git', 'sessionId'], 'Team fixture accepts only a session status read');
  assert.equal(typeof body.sessionId, 'string');
  assert.match(body.sessionId, /^[A-Za-z0-9_-]{8,160}$/);
  assert.equal(typeof body.git, 'boolean');
  return { teams: [] };
}

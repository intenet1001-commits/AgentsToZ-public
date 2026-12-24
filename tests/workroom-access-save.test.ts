import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTERNAL_SESSION_FOCUS_LABEL, externalSessionFocusSave, saveWorkroomAccess, saveExternalSessionAccess, toggleExternalSessionFocus, toggleExternalSessionList, workroomHistoryDropNotice } from '../src/workroomAccessSave';
import { MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION } from '../src/mobileExternalSessions';
import { remoteTerminalHistoryGrantScope, type RemoteTerminalGrant } from '../src/remoteTerminalGrant';

// H4: the grant store replaces a grant whole. The Mac project panel's «워크룸 작업 허용» save does not edit history
// permission, so it must carry the one the Mac holds now — read fresh at save time — and drop it (fail-closed) when that
// cannot be read. Before, the save omitted `historyScopes` and silently turned the phone's history off.
const OWNER = 'internet:session-0001';
function mac(listing: (() => unknown) | null) {
  const bodies: Record<string, unknown>[] = [];
  const request = async (body: Record<string, unknown>) => {
    bodies.push(body);
    if (Object.keys(body).length === 0) { if (!listing) throw new Error('읽지 못했습니다.'); return listing(); }
    return { connections: [] };
  };
  return { request, bodies, saves: () => bodies.filter(b => Object.keys(b).length > 0) };
}
const save = { owner: OWNER, enabled: true, workspaceScopes: ['voice.use' as const], scope: { targetIds: ['target-0001'] } };
// The listing also names the scope the history permission was granted for (`historyGrantScope`, local listing only).
const connection = (historyScopes?: unknown, historyGrantScope: unknown = { targetIds: ['target-0001'] }) => ({ connections: [{ id: 'internet:other', historyScopes: ['history.read'], historyGrantScope: { targetIds: ['target-0001'] } }, { id: OWNER, ...(historyScopes === undefined ? {} : { historyScopes }), historyGrantScope }] });

test('saving other features keeps file viewing only on the exact already-approved target',async()=>{
 const listing=()=>({connections:[{id:OWNER,filesTargetId:'target-0001'}]});
 for(const [scope,features] of [[{targetIds:['target-0001']},['voice.use','files.read']],
   [{targetIds:['target-0002']},['voice.use']],[{workspaceRootIds:['root-A']},['voice.use']]] as const){
   const m=mac(listing);
   const requested='targetIds' in scope?{targetIds:[...scope.targetIds]}:{workspaceRootIds:[...scope.workspaceRootIds]};
   await saveWorkroomAccess(m.request,{...save,scope:requested});
   expect(m.saves()[0]?.workspaceScopes).toEqual([...features]);
 }
});

describe('Mac project panel: Workroom access save keeps the phone history permission', () => {
  test('the saved history scopes are read fresh right before the save and carried unchanged', async () => {
    const m = mac(() => connection(['history.read', 'history.resume']));
    const { historyCarried } = await saveWorkroomAccess(m.request, save);
    expect(m.bodies[0]).toEqual({});
    expect(m.saves()).toEqual([{ owner: OWNER, enabled: true, rememberDevice: true, workspaceScopes: ['voice.use'], historyScopes: ['history.read', 'history.resume'], targetIds: ['target-0001'] }]);
    expect(historyCarried).toEqual(['history.read', 'history.resume']);
  });
  test('a device whose history is off now (another window just turned it off) gets none — the fresh read wins', async () => {
    const m = mac(() => connection([]));
    const { historyCarried } = await saveWorkroomAccess(m.request, { ...save, scope: { workspaceRootIds: ['root-0001'] } });
    expect(m.saves()).toEqual([{ owner: OWNER, enabled: true, rememberDevice: true, workspaceScopes: ['voice.use'], workspaceRootIds: ['root-0001'] }]);
    expect(historyCarried).toEqual([]);
  });
  test('fail-closed: an unreadable, absent or malformed current grant carries no history', async () => {
    for (const listing of [null, () => connection(undefined), () => connection(['history.resume']), () => connection(['history.read', 'records.read']),
      () => connection('history.read'), () => ({ connections: [] }), () => null]) {
      const m = mac(listing);
      const { historyCarried } = await saveWorkroomAccess(m.request, save);
      expect(m.saves()).toHaveLength(1);
      expect('historyScopes' in m.saves()[0]!).toBe(false);
      expect(historyCarried).toBeNull();
    }
  });
  test('when fail-closed drops a history permission the panel last saw, the person is told; otherwise nothing is said', () => {
    expect(workroomHistoryDropNotice(['history.read'], null)).toContain('대화 기록');
    for (const [previous, carried] of [[['history.read'], ['history.read']], [[], null], [undefined, null], [['history.read'], []]] as const)
      expect(workroomHistoryDropNotice(previous as any, carried as any)).toBeNull();
  });
  test('turning access off reads nothing and sends no history', async () => {
    const m = mac(() => connection(['history.read']));
    await saveWorkroomAccess(m.request, { ...save, enabled: false });
    expect(m.bodies).toEqual([{ owner: OWNER, enabled: false, rememberDevice: true, workspaceScopes: ['voice.use'], targetIds: ['target-0001'] }]);
  });
  test('the panel saves through this path only', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'src', 'WorkroomDeviceAccess.tsx'), 'utf8');
    expect(source).not.toContain('rememberDevice:true');
    expect(source.split('saveWorkroomAccess(request,').length - 1).toBe(1);
    for (const entry of ['AiTerminalPanel.tsx', 'WorkroomSessionDirectory.tsx']) {
      const caller = readFileSync(join(import.meta.dir, '..', 'src', entry), 'utf8');
      expect(caller).toContain('<WorkroomDeviceAccess ');
      expect(caller).not.toContain('saveWorkroomAccess(');
    }
  });
});

// Review F2: the QR dialog grants history inside a per-scope form. The panel's save replaces the scope with the panel's
// own project or folder, so carrying history there would hand it to a project nobody approved it for.
describe('Mac project panel: history is carried only within the scope it was granted for', () => {
  const read = ['history.read', 'history.resume'] as const;
  const carried = async (granted: unknown, scope: { targetIds: string[] } | { workspaceRootIds: string[] }) => {
    const m = mac(() => connection([...read], granted));
    const out = await saveWorkroomAccess(m.request, { ...save, scope });
    return { body: m.saves()[0]!, ...out };
  };
  test('another project: the history permission is not carried and the save says why', async () => {
    const out = await carried({ targetIds: ['target-A'] }, { targetIds: ['target-B'] });
    expect('historyScopes' in out.body).toBe(false);
    expect(out.historyCarried).toEqual([]);
    expect(out.historyScopeChanged).toBe(true);
    expect(workroomHistoryDropNotice(undefined, out.historyCarried, out.historyScopeChanged)).toContain('범위');
  });
  test('the same scope, or a narrower one of the same kind, keeps it', async () => {
    for (const [granted, scope] of [
      [{ targetIds: ['target-A'] }, { targetIds: ['target-A'] }],
      [{ targetIds: ['target-A', 'target-B'] }, { targetIds: ['target-B'] }],
      [{ workspaceRootIds: ['root-1'] }, { workspaceRootIds: ['root-1'] }],
    ] as const) {
      const out = await carried(granted, scope as any);
      expect(out.body.historyScopes).toEqual([...read]);
      expect(out.historyScopeChanged).toBe(false);
    }
  });
  test('a different kind, another folder, or an empty scope: not carried', async () => {
    for (const [granted, scope] of [
      [{ workspaceRootIds: ['root-1'] }, { targetIds: ['target-A'] }],
      [{ targetIds: ['target-A'] }, { workspaceRootIds: ['root-1'] }],
      [{ workspaceRootIds: ['root-1'] }, { workspaceRootIds: ['root-2'] }],
      [{ workspaceRootIds: [] }, { workspaceRootIds: ['root-1'] }],
      [{ targetIds: ['target-A'] }, { targetIds: [] }],
    ] as const) {
      const out = await carried(granted, scope as any);
      expect('historyScopes' in out.body).toBe(false);
      expect(out.historyScopeChanged).toBe(true);
    }
  });
  test('a listing that does not name the granted scope (a sidecar before it) is fail-closed', async () => {
    for (const granted of [undefined, null, 'target-A', { targetIds: 'target-A' }, { targetIds: ['target-A'], workspaceRootIds: ['root-1'] }]) {
      const m = mac(() => ({ connections: [{ id: OWNER, historyScopes: [...read], ...(granted === undefined ? {} : { historyGrantScope: granted }) }] }));
      const out = await saveWorkroomAccess(m.request, save);
      expect('historyScopes' in m.saves()[0]!).toBe(false);
      expect(out.historyCarried).toBeNull();
    }
  });
  test('the Mac names the granted scope from the stored grant; a folder whose identity changed is left out', () => {
    const base: RemoteTerminalGrant = { hostId: 'h', controllerId: 'internet:c', grantedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), revision: 1, revokedAt: null,
      historyScopes: ['history.read'], scope: { kind: 'targets', targetIds: ['target-A'] } };
    const roots = [{ workspaceRootId: 'root-1', path: '/r1' }, { workspaceRootId: 'root-2', path: '/r2' }];
    const identity = (path: string) => { if (path === '/r2') throw new Error('gone'); return 'id:' + path; };
    expect(remoteTerminalHistoryGrantScope(base, roots, identity)).toEqual({ targetIds: ['target-A'] });
    expect(remoteTerminalHistoryGrantScope({ ...base, scope: { kind: 'controller-created-projects', workspaceRoots: [
      { workspaceRootId: 'root-1', identityHash: 'id:/r1' }, { workspaceRootId: 'root-2', identityHash: 'id:/r2' }, { workspaceRootId: 'root-3', identityHash: 'id:/r3' },
      { workspaceRootId: 'root-1b', identityHash: 'id:/other' }] } }, [...roots, { workspaceRootId: 'root-1b', path: '/r1' }], identity)).toEqual({ workspaceRootIds: ['root-1'] });
    // Nothing to carry, nothing named.
    expect(remoteTerminalHistoryGrantScope({ ...base, historyScopes: [] }, roots, identity)).toBeNull();
    expect(remoteTerminalHistoryGrantScope({ ...base, historyScopes: undefined }, roots, identity)).toBeNull();
  });
  test('the sidecar listing carries it (local management listing only)', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
    expect(source).toContain('historyGrantScope:durable?remoteTerminalHistoryGrantScope(');
  });
});

test('external consent is carried only for the exact target with its current revision',async()=>{
 const listing=()=>({connections:[{id:OWNER,externalSessionsTargetId:'target-0001',grantRevision:7}]});
 for(const [scope,wanted] of [
  [{targetIds:['target-0001']},true],
  [{targetIds:['target-0002']},false], [{workspaceRootIds:['root-A']},false],
 ] as const){
  const m=mac(listing), next='targetIds'in scope?{targetIds:[...scope.targetIds]}:{workspaceRootIds:[...scope.workspaceRootIds]};
  await saveWorkroomAccess(m.request,{...save,scope:next});
  expect((m.saves()[0]!.workspaceScopes as string[]).includes('external-sessions.read')).toBe(wanted);
  expect(m.saves()[0]!.expectedGrantRevision).toBe(7);
 }
 const m=mac(null);await saveWorkroomAccess(m.request,save);
 expect((m.saves()[0]!.workspaceScopes as string[]).includes('external-sessions.read')).toBe(false);
 const old=mac(()=>({connections:[{id:OWNER,externalSessionsTargetId:'target-0001'}]}));await saveWorkroomAccess(old.request,save);
 expect((old.saves()[0]!.workspaceScopes as string[]).includes('external-sessions.read')).toBe(false);
 for(const revision of [8,null]){
  const noExternal=mac(()=>({connections:[{id:OWNER,externalSessionsTargetId:null,grantRevision:revision}]}));
  await saveWorkroomAccess(noExternal.request,save);
  expect(noExternal.saves()[0]!.expectedGrantRevision).toBe(revision??0);
  expect((noExternal.saves()[0]!.workspaceScopes as string[]).includes('external-sessions.read')).toBe(false);
 }
});

test('external permission button reads current target and revision, and never replaces unrelated settings',async()=>{
 const m=mac(()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001']},grantRevision:7,workspaceScopes:['voice.use']}]}));
 await saveExternalSessionAccess(m.request,OWNER,'target-0001',true);
 expect(m.saves()).toEqual([{owner:OWNER,externalSessionsRead:true,expectedGrantRevision:7,expectedTargetId:'target-0001'}]);
 for(const bad of [null,()=>({connections:[]}),()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0002']},grantRevision:7}]}),()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001','target-0002']},grantRevision:7}]}),()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001']}}]})]){
  const b=mac(bad);await expect(saveExternalSessionAccess(b.request,OWNER,'target-0001',true)).rejects.toThrow();expect(b.saves()).toHaveLength(0);
 }
 const stale=mac(()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001']},grantRevision:7}]}));
 await expect(saveExternalSessionAccess(stale.request,OWNER,'target-0001',true,()=>false)).rejects.toThrow('변경');expect(stale.saves()).toHaveLength(0);
});

// 「이 창 열기」 keeps its own consent next to the list it needs; both Mac panels draw it with these helpers (2026-11-28).
test('the window consent turns the list on with it, and the list turning off takes the window with it',()=>{
 const off={list:false,focus:false};
 expect(toggleExternalSessionFocus(off,true)).toEqual({list:true,focus:true});
 expect(toggleExternalSessionList({list:true,focus:true},false)).toEqual({list:false,focus:false});
 expect(toggleExternalSessionList(off,true)).toEqual({list:true,focus:false});
 expect(toggleExternalSessionFocus({list:true,focus:true},false)).toEqual({list:true,focus:false});
 // Turning the list back on never revives a window consent the person just removed with it.
 expect(toggleExternalSessionList(toggleExternalSessionList({list:true,focus:true},false),true)).toEqual({list:true,focus:false});
});
test('the window field is sent only to turn it on or to change a saved one, bound to the listing revision',async()=>{
 expect(externalSessionFocusSave({list:true,focus:false},false,7)).toBeUndefined();
 expect(externalSessionFocusSave({list:true,focus:true},false,7)).toEqual({enabled:true,grantRevision:7});
 expect(externalSessionFocusSave({list:true,focus:false},true,7)).toEqual({enabled:false,grantRevision:7});
 expect(externalSessionFocusSave({list:false,focus:false},true,7)).toEqual({enabled:false,grantRevision:7});
 const m=mac(()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001']},grantRevision:7}]}));
 await saveExternalSessionAccess(m.request,OWNER,'target-0001',true,()=>true,externalSessionFocusSave(toggleExternalSessionFocus({list:false,focus:false},true),false,7));
 expect(m.saves()).toEqual([{owner:OWNER,externalSessionsRead:true,externalSessionsFocus:true,expectedGrantRevision:7,expectedTargetId:'target-0001'}]);
 const moved=mac(()=>({connections:[{id:OWNER,grantScope:{targetIds:['target-0001']},grantRevision:8}]}));
 await expect(saveExternalSessionAccess(moved.request,OWNER,'target-0001',true,()=>true,{enabled:true,grantRevision:7})).rejects.toThrow();
 expect(moved.saves()).toHaveLength(0);
});
test('the checkbox keeps the name the phone refusal points to',()=>{
 expect(MOBILE_EXTERNAL_SESSION_FOCUS_PERMISSION).toContain(EXTERNAL_SESSION_FOCUS_LABEL.replace(/^이 기기에서 /,''));
 for(const file of ['src/WorkroomDeviceAccess.tsx','src/InternetQrRemoteControlDialog.tsx']){
  const source=readFileSync(join(import.meta.dir,'..',file),'utf8');
  expect(source).toContain('toggleExternalSessionFocus(');expect(source).toContain('toggleExternalSessionList(');
  expect(source).toContain('externalSessionFocusSave(');expect(source).toContain('{EXTERNAL_SESSION_FOCUS_HINT}');
 }
});

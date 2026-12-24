import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AgyMemoryBridge } from '../src/agyMemoryBridge';
import { MemorySaveStore } from '../src/memorySaveStore';
import { selectAutomaticMemorySources } from '../src/memorySaveSelection';
import { memorySaveSourceKey, saveDigest } from '../src/memorySaveContract';
import { materializeMemorySaveInput } from '../src/memorySaveInputMaterializer';
import { initializeProjectMemory, prepareProjectMemoryUpdate } from '../project-memory-server';
import { MemorySaveAutomaticHost } from '../src/memorySaveAutomaticHost';
import { MemorySaveDispatcher } from '../src/memorySaveDispatcher';
import { MemorySessionStore } from '../src/memorySessionStore';
import { acquireWorkspaceDirectoryLease } from '../src/workspaceLease';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const line = (row: object) => JSON.stringify(row) + '\n';

test('qualified Antigravity Stop reaches V2 only after consent and the original byte range remains selectable', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agy-memory-')));
  try {
    const brain = join(root, 'brain'), sessionId = 'agy-fixture', prompt = '/plan 확인만 해 줘';
    const path = join(brain, sessionId, '.system_generated', 'logs', 'transcript.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    const proof = { transcriptDirDigest: hash(dirname(path)), promptDigest: hash(prompt) };
    let now = 1_000;
    const store = new MemorySaveStore(join(root, 'save.sqlite'), () => now);
    const bridge = new AgyMemoryBridge({ roots: () => [brain], desktopRoot:brain, saves: store, now: () => now });
    const target = { id: 'target', cwd: root, root, memoryId: 'memory', validate: async () => true };
    const active = () => store.automaticPolicy().agyEnabledAt !== undefined;
    const observe = (evidence = proof, enabledAt = 1_100) => bridge.observe(target, 'instance', sessionId, evidence, active, enabledAt);
    const user = (text: string) => ({ type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT', truncated_fields: ['content'], content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<WORKSPACE_CONTEXT>truncated` });
    const reply = { type: 'PLANNER_RESPONSE', status: 'DONE', source: 'MODEL', created_at: new Date(1_200).toISOString(), content: '확인했습니다.' };
    const original = line(user(prompt)) + line({ type: 'SYSTEM_MESSAGE', content: 'private metadata' }) + line(reply);
    writeFileSync(path, original);
    store.setAutomaticPolicy(0, { enabled: true, consentVersion: 1, providerBindingDigest: 'a'.repeat(64) });
    expect(await observe()).toBe(false);
    now = 1_100;
    store.setAutomaticAgy(1, 'memory', true);
    now = 2_000;
    expect(await observe(proof, 1_200)).toBe(false);
    expect(await observe({ ...proof, promptDigest: hash('another prompt') })).toBe(false);
    await expect(observe({ ...proof, transcriptDirDigest: '0'.repeat(64) })).rejects.toThrow();
    expect(await observe()).toBe(true);
    expect(await observe()).toBe(true);
    const desktop={transcriptDirDigest:proof.transcriptDirDigest,completedRange:{startByte:0,endByte:Buffer.byteLength(original),digest:hash(original)}};
    const observeDesktop=(evidence=desktop)=>bridge.observe(target,'instance',sessionId,evidence,active,1_100);
    expect(await observeDesktop({...desktop,completedRange:{...desktop.completedRange,digest:hash(line(user(prompt)))}})).toBe(false);
    expect(await observeDesktop({...desktop,completedRange:{...desktop.completedRange,endByte:desktop.completedRange.endByte+1}})).toBe(false);
    expect(await observeDesktop()).toBe(true);
    writeFileSync(path,original.replace('private metadata','altered metadata'));
    expect(await observeDesktop()).toBe(false);
    writeFileSync(path,original);
    const nonDesktop=new AgyMemoryBridge({roots:()=>[brain],desktopRoot:root,saves:store,now:()=>now});
    expect(await nonDesktop.observe(target,'instance',sessionId,desktop,active,1_100)).toBe(false);
    appendFileSync(path, line(user('another prompt')));
    expect(await observe()).toBe(false);
    expect(await observeDesktop()).toBe(false);
    const selected = await selectAutomaticMemorySources({
      store, memoryId: 'memory', policyEpoch: 1, revision: 2, instanceId: 'instance', cwd: root, candidates: [],
      agySource: source => bridge.source(target, 'instance', source), validateRegistrationAndLease: async () => true,
    });
    expect(selected.sources).toHaveLength(1);
    const { source } = selected.sources[0]!;
    expect(source).toMatchObject({ agent: 'agy', coverageKind: 'complete-turn', completedAt: 1_200 });
    const result = await materializeMemorySaveInput({
      sources: selected.sources, expectedCoverageDigest: saveDigest([[memorySaveSourceKey(source), source.sourceDigest]]),
      projection: 'conversation-v1', validateRegistrationAndLease: async () => true,
    });
    const decoded = JSON.parse(result.plaintext.toString());
    expect(decoded.turns[0].messages).toEqual([{ role: 'user', content: [prompt] }, { role: 'assistant', content: [reply.content] }]);
    expect(result.plaintext.toString()).not.toContain('private metadata');
    result.plaintext.fill(0);
    const moved = join(root, 'different-worktree');
    mkdirSync(moved);
    await expect(bridge.source({ ...target, cwd: moved }, 'instance', source).readAgy!()).rejects.toThrow('원본이 바뀌었습니다');
    store.setAutomaticAgy(2, 'memory', false);
    expect(store.automaticPending('memory', 1, 3).items).toHaveLength(0);
    expect(await observe()).toBe(false);
    writeFileSync(path, original.replace(reply.content, '달라졌습니다.'));
    await expect(selected.sources[0]!.readAgy!()).rejects.toThrow('원본이 바뀌었습니다');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity consent and Stop flow through the normal V2 dispatcher to a local save receipt', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agy-v2-host-')));
  try {
    const app = join(root, 'app'), workspace = join(root, 'project'), brain = join(root, 'brain');
    const path = join(brain, 'native-qa', '.system_generated', 'logs', 'transcript.jsonl');
    for (const folder of [app, workspace, dirname(path)]) mkdirSync(folder, { recursive: true });
    const memoryId = initializeProjectMemory({ folderPath: workspace, autoBackup: false }).config!.memoryId;
    const target = { id: 'agy-target', cwd: workspace, root: workspace, memoryId, validate: async () => true };
    const exe = join(app, 'claude-fixture');
    writeFileSync(exe, 'fixture');
    chmodSync(exe, 0o700);
    let now = Date.now() - 1_000, summaries = 0;
    const store = new MemorySaveStore(join(app, 'memory-save-v2.sqlite'), () => now);
    const bridge = new AgyMemoryBridge({ roots: () => [brain], saves: store, now: () => now });
    const lease = (workspacePath: string) => acquireWorkspaceDirectoryLease({ workspacePath, appDataDir: app, attempts: 1 });
    const prompt = 'Retain the registered Antigravity decision.';
    const host = new MemorySaveAutomaticHost({
      enabled: () => true, store, sessions: new MemorySessionStore(join(app, 'sessions.sqlite')), appDataRoot: app,
      portalDataFile: join(app, 'portal.json'), dispatcher: new MemorySaveDispatcher(),
      identity: () => 'test-installation', targets: async () => [{ id: target.id }], resolve: async id => id === target.id ? target : null,
      discover: async () => [], agy: bridge, acquireApp: () => lease(app), acquireWorkspace: lease, release: held => { held.release(); },
      key: () => ({ load: async () => Buffer.alloc(32, 42) }), preflight: async () => {}, disableLegacy: () => {},
      providerHost: installationId => ({ installationId, appDataRoot: app, executable: () => exe, run: async (_args, _cwd, input) => {
        if (input === undefined) return { exitCode: 0, stderr: '', stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'fixture@example.invalid', orgId: 'fixture-org' }) };
        let result = 'MEMORY_SAVE_READY';
        if (input !== 'Return only MEMORY_SAVE_READY with no punctuation or other text.') {
          summaries++;
          expect(input).toContain(prompt);
          expect(input).toContain('Native Antigravity completed.');
          expect(input).not.toContain('tool content excluded');
          const stats = { excerpts: 0, claudeConsidered: 0, claudeMatched: 0, claudeUnreadable: 0, claudeOwnershipRejected: 0,
            codexConsidered: 0, codexMatched: 0, codexUnreadable: 0, codexOwnedUnreadable: 0 };
          result = prepareProjectMemoryUpdate({ folderPath: workspace }, { text: '', stats }).targetedSection!.text
            + '\n### Antigravity verified decision\nRetain the verified completed turn.\n';
        }
        return { exitCode: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result,
          modelUsage: { 'claude-fixture-1': {} }, permission_denials: [] }) };
      } }),
    });
    const manage = (automaticOperation: string, extra: Record<string, unknown>) =>
      host.manage({ automaticOperation, observationTargetId: target.id, ...extra });
    const prepared = await manage('prepare-provider', { model: 'claude-fixture-1', effort: 'low' });
    const enabled = await manage('enable', { expectedRevision: 0, configurationId: prepared.provider!.configurationId, consentVersion: 1, scope: 'project' });
    await expect(manage('set-agy', { expectedRevision: enabled.revision, enabled: true, explicitConsent: false })).rejects.toThrow('INVALID_INPUT');
    await manage('set-agy', { expectedRevision: enabled.revision, enabled: true, explicitConsent: true });
    now += 500;
    writeFileSync(path, [
      line({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: prompt }),
      line({ type: 'TOOL_RESULT', source: 'SYSTEM', status: 'DONE', content: 'tool content excluded' }),
      line({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: 'Native Antigravity completed.', created_at: new Date(now).toISOString() }),
    ].join(''));
    const proof = { promptDigest: hash(prompt), transcriptDirDigest: hash(dirname(path)) };
    expect(await host.observeAgy(target.id, workspace, 'native-qa', proof)).toBe(true);
    expect(await host.run(target.id, true)).toMatchObject({ state: 'saved', localSaved: true, backupPending: false });
    expect(store.latestJob(memoryId)?.phase).toBe('local-saved');
    expect(summaries).toBe(1);
    expect(await host.observeAgy(target.id, workspace, 'native-qa', proof)).toBe(true);
    await host.run(target.id, true);
    expect(summaries).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Antigravity compaction is confirmed by the exact command and completed checkpoint appended to the saved log', async () => {
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'agy-post-save-compact-')));
  try {
    const brain=join(cwd,'brain'),sessionId='provider-agy-compaction';
    const path=join(brain,sessionId,'.system_generated','logs','transcript.jsonl');
    mkdirSync(dirname(path),{recursive:true});
    const sentAt=10_500,stamp=new Date(10_000).toISOString();
    const original=line({step_index:3,type:'USER_INPUT',source:'USER_EXPLICIT',status:'DONE',content:'Original request'})
      +line({step_index:4,type:'PLANNER_RESPONSE',source:'MODEL',status:'DONE',created_at:new Date(8_000).toISOString(),content:'Original reply'});
    writeFileSync(path,original);
    const sources:import('../src/memorySaveContract').MemorySaveSource[]=[];
    const bridge=new AgyMemoryBridge({roots:()=>[brain],saves:{observe:source=>{sources.push(source);return '1';}},now:()=>12_000});
    const target={id:'target',memoryId:'memory',cwd,root:cwd,validate:async()=>true},digest=hash(dirname(path));
    expect(await bridge.observe(target,'instance',sessionId,{transcriptDirDigest:digest,promptDigest:hash('Original request')},()=>true,5_000)).toBe(true);
    const proof=bridge.compaction(sources[0]!,cwd,digest)!;
    expect(proof.stillCurrent()).toBe(true);
    const row=(step_index:number,type:string,source:string,content:string,status='DONE',created_at=stamp)=>
      line({step_index,type,source,content,status,created_at});
    const compact=row(5,'USER_INPUT','USER_EXPLICIT','<USER_REQUEST>\n/compact\n</USER_REQUEST>');
    const checkpoint=row(6,'CHECKPOINT','SYSTEM','summary');
    expect(proof.readResult(sentAt)).toBeNull();
    appendFileSync(path,checkpoint);
    expect(proof.readResult(sentAt)).toBeNull();
    expect(proof.stillCurrent()).toBe(false);
    writeFileSync(path,original+compact+row(7,'CHECKPOINT','SYSTEM','wrong step'));
    expect(proof.readResult(sentAt)).toBeNull();
    writeFileSync(path,original+compact+row(6,'CHECKPOINT','SYSTEM','unfinished','RUNNING'));
    expect(proof.readResult(sentAt)).toBeNull();
    writeFileSync(path,original+compact+checkpoint.slice(0,-1));
    expect(proof.readResult(sentAt)).toBeNull();
    appendFileSync(path,'\n');
    expect(proof.readResult(sentAt)).toEqual({at:stamp,trigger:null,preTokens:null,postTokens:null});
    expect(bridge.compaction(sources[0]!,cwd,digest)).toBeNull();
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

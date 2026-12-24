import {expect, test} from 'bun:test';
import {randomBytes, randomUUID} from 'node:crypto';
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, opendirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {connectWorkroomPtyOwner, WORKROOM_PTY_OWNER_MODE} from '../src/workroomPtyOwner';
import {AiTerminalService, writeAiTerminalInput} from '../src/aiTerminalService';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';
import {workroomSessionContext} from '../src/workroomConversationIdentity';
import {confirmWorkroomPtyProof, WorkroomPtyRegistry} from '../src/workroomPtyRegistry';
import {ownedWorkroomRequestId} from '../src/workroomOwnedTerminal';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {submissionDigest} from '../src/workroomSubmissionProtocol';
import type {RuntimeCliAccounts} from '../src/cliAccountHostContract';
import {createWorkroomContinuitySetting,workroomContinuitySettingResponse} from '../src/workroomContinuitySetting';
import {hermesVariantModel} from '../src/hermesVariants';
import {createHash} from 'node:crypto';

const entry = new URL('../api-sidecar-entry.ts', import.meta.url).pathname;
const clientModule = new URL('../src/workroomPtyOwner.ts', import.meta.url).pathname;
const registryModule = new URL('../src/workroomPtyRegistry.ts', import.meta.url).pathname;
const compiled = process.env.AGENTSTOZ_TEST_PTY_OWNER_BINARY;
const env = {PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8'};

test.skipIf(process.platform !== 'darwin')('the saved Workroom setting survives a new host and overrides the launch environment', () => {
  const directory = mkdtempSync('/tmp/atz-workroom-continuity-');
  const file = join(directory, 'workroom-continuity.json');
  const op = {operation:'continuity-setting'};
  try {
    const first = createWorkroomContinuitySetting(directory, false);
    expect(first.get()).toBe(false);
    expect(createWorkroomContinuitySetting(directory, true).get()).toBe(true);
    expect(workroomContinuitySettingResponse({...op,enabled:true},first)).toEqual({continuity:{supported:true,enabled:true}});
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const second = createWorkroomContinuitySetting(directory, false);
    expect(second.get()).toBe(true);
    second.set(false);
    expect(createWorkroomContinuitySetting(directory, true).get()).toBe(false);
    writeFileSync(file, '{invalid preference');
    expect(createWorkroomContinuitySetting(directory, true).get()).toBe(false);
    expect(workroomContinuitySettingResponse(op,undefined)).toEqual({continuity:{supported:false}});
    expect(()=>workroomContinuitySettingResponse({...op,enabled:true},undefined)).toThrow();
    expect(()=>workroomContinuitySettingResponse({...op,enabled:'on'},first)).toThrow();
    expect(()=>workroomContinuitySettingResponse({...op,enabled:true,targetId:'arbitrary'},first)).toThrow();
  } finally {
    rmSync(directory,{recursive:true,force:true});
  }
});

const shell = String.raw`
[ -t 0 ] && [ -t 1 ] || exit 1
/bin/stty -echo
trap 'printf "closing %s\n" "$$"; exit 0' TERM
printf 'ready %s\n' "$$"
while IFS= read -r command; do
  case "$command" in
    first)
      printf 'first %s\n' "$$"
      while [ ! -f release-first ]; do /bin/sleep 0.02; done
      printf 'between-clients %s\n' "$$"
      ;;
    second) printf 'second %s\n' "$$"; /bin/stty size ;;
    restored) printf 'restored %s\n' "$$" ;;
  esac
done
`;

async function until<T>(fn: () => Promise<T | null>): Promise<T> {
  const start = Date.now();
  do {
    const result = await fn();
    if (result !== null) return result;
    await Bun.sleep(25);
  } while (Date.now() - start < 5_000);
  throw Error('Timed out waiting for the terminal owner');
}

test.skipIf(process.platform !== 'darwin')('the packaged owner keeps the same PTY and receipts across client replacement and rollback', async () => {
  const directory = realpathSync(mkdtempSync('/tmp/atz-owned-pty-'));
  const binding = {directory, ownerId: randomUUID(), capability: randomBytes(32).toString('hex')};
  const request = connectWorkroomPtyOwner(binding);
  const app = join(directory, 'AgentsToZ-fixture.app');
  const resources = join(app, 'Contents', 'Resources');
  const controller = join(resources, 'controller.ts');
  const copyClient = (version: number) => {
    mkdirSync(resources, {recursive: true});
    writeFileSync(controller, `
      import {connectWorkroomPtyOwner, loadWorkroomPtyBinding} from ${JSON.stringify(clientModule)};
      const {directory, operations, omitResults} = await Bun.stdin.json();
      const request = connectWorkroomPtyOwner(loadWorkroomPtyBinding(directory));
      const replies = [];
      for (const operation of operations) replies.push(await request(operation));
      console.log(JSON.stringify({version: ${version}, replies: omitResults ? [] : replies}));
    `);
  };
  async function useClient(operations: Parameters<typeof request>[0][], omitResults = false) {
    const child = Bun.spawn([process.execPath, '--env-file=/dev/null', controller], {
      cwd: directory, env, stdin: new Blob([JSON.stringify({directory, operations, omitResults})]), stdout: 'pipe', stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Terminal controller exited ${code}: ${err}`);
    return JSON.parse(out);
  }
  async function readAfter(after: number, pattern: RegExp) {
    let output = '';
    return until(async () => {
      const page = await request({operation: 'read', after});
      expect(page.truncated).toBe(false);
      for (const chunk of page.chunks as {text: string; seq: number}[]) {
        expect(chunk.seq).toBeGreaterThan(after);
        after = chunk.seq;
        output += chunk.text;
      }
      return pattern.test(output) ? {output, cursor: after} : null;
    });
  }
  copyClient(1);
  const program = join(resources, 'agentstoz-api-sidecar');
  if (compiled) copyFileSync(compiled, program);
  const args = compiled ? [program] : [process.execPath, '--env-file=/dev/null', entry];
  const boot = {...binding, cwd: directory, argv: ['/bin/sh', '-c', shell], env, cols: 90, rows: 24};
  const owner = Bun.spawn([...args, WORKROOM_PTY_OWNER_MODE], {
    cwd: directory, env, detached: true, stdin: new Blob([JSON.stringify(boot)]), stdout: 'ignore', stderr: 'inherit',
  });
  try {
    const status = await until(() => request({operation: 'status'}).catch(() => null));
    expect(status.ownerPid).toBe(owner.pid);
    const childPid = Number(status.childPid);
    const initial = await readAfter(0, new RegExp('ready ' + childPid));
    const duplicateOwner = Bun.spawn([...args, WORKROOM_PTY_OWNER_MODE], {
      cwd: directory, env, stdin: new Blob([JSON.stringify(boot)]), stdout: 'ignore', stderr: 'ignore',
    });
    expect(await duplicateOwner.exited).toBe(1);
    expect(await request({operation: 'status'})).toMatchObject({childPid, ownerPid: owner.pid});
    await expect(connectWorkroomPtyOwner({...binding, capability: randomBytes(32).toString('hex')})({operation: 'status'})).rejects.toThrow();
    await expect(connectWorkroomPtyOwner({...binding, ownerId: randomUUID()})({operation: 'status'})).rejects.toThrow();
    await expect(request({operation: 'status', argv: ['/bin/false']} as never)).rejects.toThrow('invalid-operation');
    await expect(request({operation: 'read', after: Number.MAX_SAFE_INTEGER})).rejects.toThrow('invalid-cursor');
    expect(await useClient([{operation: 'write', requestId: 'old-request', data: 'first\r'}], true)).toEqual({version: 1, replies: []});

    renameSync(app, join(directory, 'original.app'));
    copyClient(2);
    writeFileSync(join(directory, 'release-first'), '');
    const updated = await useClient([
      {operation: 'status'},
      {operation: 'receipt', requestId: 'old-request'},
      {operation: 'write', requestId: 'old-request', data: 'first\r'},
      {operation: 'resize', cols: 104, rows: 31},
      {operation: 'write', requestId: 'new-request', data: 'second\r'},
    ]);
    expect(updated.version).toBe(2);
    expect(updated.replies).toMatchObject([{childPid, ownerPid: owner.pid}, {state: 'written'}, {state: 'written'}, {resized: true}, {state: 'written'}]);
    await expect(request({operation: 'write', requestId: 'old-request', data: 'different\r'})).rejects.toThrow('id-reused');
    const between = await readAfter(initial.cursor, /31 104\r?\n/);
    expect(between.output).toContain('between-clients ' + childPid);
    expect(between.output.match(new RegExp('first ' + childPid, 'g'))).toHaveLength(1);
    expect(between.output).toContain('second ' + childPid);

    renameSync(app, join(directory, 'updated.app'));
    renameSync(join(directory, 'original.app'), app);
    const restored = await useClient([
      {operation: 'status'},
      {operation: 'receipt', requestId: 'new-request'},
      {operation: 'write', requestId: 'new-request', data: 'second\r'},
      {operation: 'write', requestId: 'rollback-request', data: 'restored\r'},
    ]);
    expect(restored.version).toBe(1);
    expect(restored.replies).toMatchObject([{childPid, ownerPid: owner.pid}, {state: 'written'}, {state: 'written'}, {state: 'written'}]);
    const output = await readAfter(between.cursor, new RegExp('restored ' + childPid));
    expect(output.output).not.toContain('second ');
    expect(output.cursor).toBeGreaterThan(between.cursor);
    await request({operation: 'close'});
    await until(async () => (await request({operation: 'status'})).exitCode === null ? null : true);
    expect((await readAfter(output.cursor, new RegExp('closing ' + childPid))).output).toContain('closing ' + childPid);
    expect(await request({operation: 'receipt', requestId: 'rollback-request'})).toMatchObject({state: 'written'});
    await expect(request({operation: 'write', requestId: 'after-close', data: 'first\r'})).rejects.toThrow('terminal-closed');
  } finally {
    owner.kill('SIGTERM');
    const watchdog = setTimeout(() => owner.kill('SIGKILL'), 2_500);
    try { await owner.exited; } finally { clearTimeout(watchdog); rmSync(directory, {recursive: true, force: true}); }
  }
}, 25_000);

test.skipIf(process.platform !== 'darwin')('the owner answers terminal queries while the Workroom app is absent', async () => {
  const directory = realpathSync(mkdtempSync('/tmp/atz-pty-queries-'));
  const binding = {directory, ownerId: randomUUID(), capability: randomBytes(32).toString('hex')};
  const request = connectWorkroomPtyOwner(binding);
  const client = connectWorkroomPtyOwner(binding, randomUUID());
  const script = String.raw`
/bin/stty -echo -icanon min 1 time 0
for phase in original resized; do
  while [ ! -f "start-$phase" ]; do /bin/sleep 0.02; done
  printf '\033[999;999H\033[6n'
  if ! IFS= read -r -s -d R -t 1 cursor; then
    printf 'CURSOR_TIMEOUT' > "result-$phase"
    exit 2
  fi
  printf '\033[3;4H\033[?6n'
  if ! IFS= read -r -s -d R -t 1 private; then
    printf 'PRIVATE_CURSOR_TIMEOUT' > "result-$phase"
    exit 3
  fi
  printf '\033[>c'
  if ! IFS= read -r -s -d c -t 1 attributes; then
    printf 'ATTRIBUTES_TIMEOUT' > "result-$phase"
    exit 4
  fi
  # The test reads as soon as the result exists, so publish all three replies together.
  printf '%s\n%s\n%s\n' "$cursor" "$private" "$attributes" > "result-$phase.tmp"
  /bin/mv "result-$phase.tmp" "result-$phase"
done
while [ ! -f start-paste ]; do /bin/sleep 0.02; done
printf '\033[6n'
IFS= read -r -s -n 7 -t 1 prefix || exit 5
if IFS= read -r -s -n 1 -t 1 premature; then
  printf 'REPLY_ENTERED_PASTE' > result-paste
  exit 6
fi
: > waiting-for-paste-end
IFS= read -r -s -d R -t 1 suffix || exit 7
printf '%s\n%s\n' "$prefix" "$suffix" > result-paste.tmp
/bin/mv result-paste.tmp result-paste
IFS= read -r -s -t 1 text || exit 8
printf '%s' "$text" > result-typing
while :; do /bin/sleep 0.02; done
`;
  const args = compiled ? [realpathSync(compiled)] : [process.execPath, '--env-file=/dev/null', entry];
  const owner = Bun.spawn([...args, WORKROOM_PTY_OWNER_MODE], {
    cwd: directory, env, detached: true, stdout: 'ignore', stderr: 'inherit',
    stdin: new Blob([JSON.stringify({...binding, cwd: directory, argv: ['/bin/bash', '-c', script], env, cols: 90, rows: 24})]),
  });
  const measureWithoutAClient = async (phase: string) => {
    writeFileSync(join(directory, 'start-' + phase), '');
    return until(async () => {
      try {
        const data = readFileSync(join(directory, 'result-' + phase), 'utf8');
        return data || null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    });
  };
  try {
    const before = await until(() => request({operation: 'status'}).catch(() => null));
    expect(await measureWithoutAClient('original')).toMatch(/^\x1b\[24;90\n\x1b\[\?3;4\n\x1b\[>[\d;]+\n$/);
    expect(await request({operation: 'resize', cols: 104, rows: 31})).toMatchObject({resized: true});
    expect(await measureWithoutAClient('resized')).toMatch(/^\x1b\[31;104\n\x1b\[\?3;4\n\x1b\[>[\d;]+\n$/);
    expect(await request({operation: 'write', requestId: 'paste-start', data: '\x1b[200~a'})).toMatchObject({state: 'written'});
    writeFileSync(join(directory, 'start-paste'), '');
    await until(async () => Bun.file(join(directory, 'waiting-for-paste-end')).exists().then(found => found ? true : null));
    expect(await request({operation: 'write', requestId: 'paste-end', data: 'b\x1b[201~'})).toMatchObject({state: 'written'});
    expect(await measureWithoutAClient('paste')).toBe('\x1b[200~a\nb\x1b[201~\x1b[3;4\n');
    expect(await request({operation: 'write', requestId: 'viewer-echo', data: '\x1b[3;4Rok\n'})).toMatchObject({state: 'written'});
    expect(await measureWithoutAClient('typing')).toBe('ok');
    expect(await client({operation: 'status'})).toMatchObject({ownerPid: before.ownerPid, childPid: before.childPid,
      cols: 104, rows: 31, answersTerminalQueries: true});
    await request({operation: 'close'});
  } finally {
    owner.kill('SIGTERM');
    const watchdog = setTimeout(() => owner.kill('SIGKILL'), 2_500);
    try { await owner.exited; } finally { clearTimeout(watchdog); rmSync(directory, {recursive: true, force: true}); }
  }
}, 15_000);

test.skipIf(process.platform !== 'darwin')('a replacement Workroom verifies its registered checkout and original account before taking over a live owner', async () => {
  const root = realpathSync(mkdtempSync('/tmp/atz-wr-reg-'));
  const appDataDir = join(root, 'data'), project = join(root, 'checkout'), other = join(root, 'other');
  const providerHome = join(root, 'codex-a'), differentHome = join(root, 'codex-b');
  for (const directory of [appDataDir, project, other, providerHome, differentHome]) mkdirSync(directory, {mode: 0o700});
  const summary: AiTerminalSummary = {
    id: randomUUID(), targetId: 'registered-project', agent: 'codex', state: 'running',
    createdAt: new Date().toISOString(), exitCode: null, cols: 90, rows: 24,
  };
  const launchEnv = {...env, CODEX_HOME: providerHome};
  const newRegistry = () => new WorkroomPtyRegistry({
    appDataDir, runtimeParent: root,
    ownerCommand: compiled ? [realpathSync(compiled)] : [process.execPath, '--env-file=/dev/null', entry],
  });
  let registeredPath = project;
  let selectedHome = providerHome;
  const newService = () => new AiTerminalService({
    env: {...env, CODEX_HOME: selectedHome},
    resolveTarget: async id => {
      if (id !== summary.targetId) throw Error('Unknown fixture project');
      return {cwd: registeredPath};
    },
    executable: () => { throw Error('A reattachment must never start a CLI'); },
  });
  const connect = () => newService().attachOwnedWorkroom(newRegistry(), summary.id);
  const discover = () => newService().discoverOwnedWorkrooms(newRegistry());
  const launchContext = workroomSessionContext(summary, project, launchEnv, false);
  let ownerPid: number | undefined;
  try {
    expect(await discover()).toEqual({sessions: []});
    // The startup controller exits before another host adopts the running shell.
    const launcher = join(root, 'start-controller.ts');
    writeFileSync(launcher, `
      import {WorkroomPtyRegistry} from ${JSON.stringify(registryModule)};
      const {config, input} = await Bun.stdin.json();
      const launched = await new WorkroomPtyRegistry(config).launch(input, async () => input.context);
      console.log(JSON.stringify({ownerPid: launched.ownerPid, childPid: launched.childPid}));
    `);
    const startProcess = Bun.spawn([process.execPath, '--env-file=/dev/null', launcher], {
      cwd: root, env, stdout: 'pipe', stderr: 'pipe',
      stdin: new Blob([JSON.stringify({
        config: {appDataDir, runtimeParent: root,
          ownerCommand: compiled ? [realpathSync(compiled)] : [process.execPath, '--env-file=/dev/null', entry]},
        input: {context: launchContext, argv: ['/bin/sh', '-c', shell], env: launchEnv},
      })]),
    });
    const [exit, stdout, stderr] = await Promise.all([
      startProcess.exited, new Response(startProcess.stdout).text(), new Response(startProcess.stderr).text(),
    ]);
    if (exit !== 0) throw Error('Initial Workroom controller failed: ' + stderr);
    const started = JSON.parse(stdout);
    ownerPid = started.ownerPid;
    const original = await connect();
    expect(await discover()).toEqual({sessions: [{
      sessionId: summary.id, targetId: summary.targetId, agent: 'codex', accountId: 'host-default', createdAt: summary.createdAt,
    }]});
    expect(original).toMatchObject({sessionId: summary.id, childPid: started.childPid, ownerPid: started.ownerPid});
    expect(original.ownerPid).not.toBe(startProcess.pid);
    const firstCursor = await until(async () => {
      const page = await original.request({operation: 'read', after: 0});
      return JSON.stringify(page.chunks).includes('ready ' + original.childPid) ? Number(page.nextCursor) : null;
    });
    expect(await original.request({operation: 'write', requestId: 'original', data: 'first\r'})).toMatchObject({state: 'written'});

    registeredPath = other;
    expect(await discover()).toEqual({sessions: []});
    await expect(connect()).rejects.toThrow('프로젝트 또는 CLI 계정');
    registeredPath = project;
    selectedHome = differentHome;
    expect(await discover()).toEqual({sessions: []});
    await expect(connect()).rejects.toThrow('프로젝트 또는 CLI 계정');
    selectedHome = providerHome;

    const registryFile = join(appDataDir, 'workroom-pty-v1', summary.id + '.json');
    const stored = JSON.parse(readFileSync(registryFile, 'utf8'));
    expect(stored).not.toHaveProperty('env');
    expect(stored).not.toHaveProperty('capability');
    await expect(newRegistry().launch({
      context: launchContext, argv: ['/bin/false'], env: launchEnv,
    }, async () => launchContext)).rejects.toThrow('EEXIST');
    const madeUp = randomUUID();
    writeFileSync(join(appDataDir, 'workroom-pty-v1', madeUp + '.json'),
      JSON.stringify({...stored, sessionId: madeUp}), {mode: 0o600});
    await expect(newService().attachOwnedWorkroom(newRegistry(), madeUp)).rejects.toThrow('실행 프로세스에 연결');
    writeFileSync(join(appDataDir, 'workroom-pty-v1', randomUUID() + '.json'), '{', {mode: 0o600});
    expect((await discover()).sessions.map(item => item.sessionId)).toEqual([original.sessionId]);
    // Listing and failed attempts never take ownership away from the running terminal.
    expect(await original.request({operation: 'receipt', requestId: 'original'})).toMatchObject({state: 'written'});

    writeFileSync(join(project, 'release-first'), '');
    const fetchOwner = globalThis.fetch;
    let claimAnswers = 0;
    const claims: unknown[] = [];
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const answer = await fetchOwner(...args);
      if (args[0] === 'http://workroom-pty-owner/v1' && typeof args[1]?.body === 'string') {
        const request = JSON.parse(args[1].body);
        if (request.operation === 'claim' && answer.ok) {
          claims.push(request);
          if (++claimAnswers === 1) throw new TypeError('Fixture lost the successful claim response.');
        }
      }
      return answer;
    }) as typeof fetch;
    let replacement: Awaited<ReturnType<typeof connect>>;
    try { replacement = await connect(); }
    finally { globalThis.fetch = fetchOwner; }
    expect(claimAnswers).toBe(2);
    expect(claims[1]).toEqual(claims[0]);
    expect(replacement).toMatchObject({sessionId: summary.id, childPid: original.childPid, ownerPid: original.ownerPid});
    await expect(original.request({operation: 'write', requestId: 'stale', data: 'restored\r'})).rejects.toThrow('controller-replaced');
    await expect(original.request({operation: 'read', after: firstCursor})).rejects.toThrow('controller-replaced');
    expect(await replacement.request({operation: 'receipt', requestId: 'stale'})).toMatchObject({state: 'missing'});
    expect(await replacement.request({operation: 'write', requestId: 'original', data: 'first\r'})).toMatchObject({state: 'written'});
    let part = 0;
    expect(await writeAiTerminalInput('codex', {write: async data => {
      const answer = await replacement.request({operation: 'write', requestId: 'continued-' + ++part, data});
      return answer.state === 'written' ? Buffer.byteLength(data) : 0;
    }}, 'second\r', {}, undefined, true)).toBe(true);
    expect(part).toBe(2);
    const output = await until(async () => {
      const page = await replacement.request({operation: 'read', after: firstCursor});
      const text = (page.chunks as {text:string}[]).map(chunk => chunk.text).join('');
      return text.includes('second ' + original.childPid) ? text : null;
    });
    expect(output).toContain('between-clients ' + original.childPid);
    expect(output.match(new RegExp('first ' + original.childPid, 'g'))).toHaveLength(1);
    expect(output).not.toContain('restored ');

    let successor: Awaited<ReturnType<typeof connect>> | undefined;
    let interrupted = false;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const answer = await fetchOwner(...args);
      if (!interrupted && args[0] === 'http://workroom-pty-owner/v1' && typeof args[1]?.body === 'string'
          && JSON.parse(args[1].body).operation === 'claim' && answer.ok) {
        interrupted = true;
        successor = await connect();
        throw new TypeError('Fixture lost the claim response after a newer controller succeeded.');
      }
      return answer;
    }) as typeof fetch;
    try { await expect(connect()).rejects.toThrow('newer controller succeeded'); }
    finally { globalThis.fetch = fetchOwner; }
    expect(successor?.childPid).toBe(original.childPid);
    expect(await successor?.request({operation: 'receipt', requestId: 'original'})).toMatchObject({state: 'written'});

    registeredPath = other;
    await expect(successor!.request({operation: 'read', after: firstCursor})).rejects.toThrow('프로젝트 또는 CLI 계정');
  } finally {
    if (ownerPid) {
      registeredPath = project;
      selectedHome = providerHome;
      const current = await connect().catch(() => null);
      if (current?.ownerPid === ownerPid) {
        await current.request({operation: 'close'}).catch(() => {});
        await until(async () => (await current.request({operation: 'status'})).exitCode === null ? null : true).catch(() => {});
        try { process.kill(ownerPid, 'SIGTERM'); } catch { /* The process already finished. */ }
      }
    }
    rmSync(root, {recursive: true, force: true});
  }
}, 25_000);

test.skipIf(process.platform !== 'darwin')('the normal Workroom API rediscovers a live PTY behind stale registrations after two status responses are lost', async () => {
  const root=realpathSync(mkdtempSync('/tmp/atz-service-pty-'));
  const appDataDir=join(root,'data'), project=join(root,'checkout'), providerHome=join(root,'codex');
  for(const directory of [appDataDir,project,providerHome])mkdirSync(directory,{mode:0o700});
  const cli=join(project,'fixture-cli');
  writeFileSync(cli,'#!/bin/sh\n'+shell);
  chmodSync(cli,0o700);
  const launchEnv={...env,CODEX_HOME:providerHome};
  const registry=new WorkroomPtyRegistry({appDataDir,runtimeParent:root,
    ownerCommand:compiled?[realpathSync(compiled)]:[process.execPath,'--env-file=/dev/null',entry]});
  const targetId='registered-project';
  const accountId='acct_'+randomUUID();
  const account={accountId,label:'Fixture account',env:launchEnv,args:[]};
  const accounts:RuntimeCliAccounts={
    launch:async()=>account,reconnectEnvironment:(agent,id)=>{
      if(agent!=='codex'||id!==accountId)throw Error('Unknown fixture account');
      return account;
    },
    validateLaunch:id=>{if(id!==accountId)throw Error('Unknown fixture account');},
    store:{selected:()=>accountId,record:()=>({agent:'codex'})},
    selection:()=>{throw Error('Fixture has no interactive account selection');},
    select:async()=>{throw Error('Fixture has no interactive account selection');},
  };
  const makeHost=(journal?:WorkroomConversationJournal,ownedPtyStartsEnabled=true)=>new AiTerminalService({
    accounts,ownedPtys:registry,ownedPtyStartsEnabled,env:launchEnv,
    ...(journal?{submissions:()=>journal,history:{
      started:context=>{journal.started(context);},
      reattached:context=>{journal.reattached(context);},
      ended:async context=>{journal.observe(context,null);},
    }}:{}),
    resolveTarget:async id=>{
      if(id!==targetId)throw Error('Unknown fixture project');
      return {cwd:project};
    },
    executable:()=>cli,codexHookTrustSupported:async()=>false,
  });
  const oldJournal=new WorkroomConversationJournal(appDataDir);
  const original=makeHost(oldJournal);
  let successor:AiTerminalService|undefined;
  let journal:WorkroomConversationJournal|undefined;
  let sessionId:string|undefined;
  const fetchOwner=globalThis.fetch;
  const directory=join(appDataDir,'workroom-pty-v1');
  function recordsInNativeOrder() {
    const entries=opendirSync(directory);
    const files:string[]=[];
    try{
      for(let entry=entries.readSync();entry;entry=entries.readSync())files.push(entry.name);
    }finally{entries.closeSync();}
    return files;
  }
  const start={operation:'start',requestId:'',targetId,agent:'codex',accountId,cols:90,rows:24};
  const input={operation:'input',requestId:randomUUID(),data:'first\r'};
  async function observe(host:AiTerminalService,after:number,word:string){
    let output='';
    return until(async()=>{
      const page=await host.perform({operation:'read',requestId:randomUUID(),sessionId,after});
      for(const chunk of page.chunks??[]){
        expect(chunk.seq).toBeGreaterThan(after);
        after=chunk.seq;output+=chunk.text;
      }
      return output.includes(word)?{output,after}:null;
    });
  }
  try{
    mkdirSync(directory,{mode:0o700});
    const reservations=new Map<string,string>();
    for(let i=0;i<384;i++){
      const requestId=randomUUID();
      const id=ownedWorkroomRequestId(requestId);
      const name=id+'.json';
      reservations.set(name,requestId);
      writeFileSync(join(directory,name),JSON.stringify({version:1, sessionId:id,targetId,agent:'codex',accountId,
        createdAt:'2025-01-01T00:00:00.000Z',ownerId:randomUUID(),runtimeName:'atz-wr-closed',
        targetFingerprint:'0'.repeat(64),accountFingerprint:'1'.repeat(64)}),{mode:0o600});
    }
    const liveRecord=recordsInNativeOrder().at(-1)!;
    start.requestId=reservations.get(liveRecord)!;
    unlinkSync(join(directory,liveRecord));
    const launched=(await original.perform(start)).session!;
    sessionId=launched.id;
    expect(recordsInNativeOrder().indexOf(sessionId+'.json')).toBeGreaterThanOrEqual(256);
    const ready=await observe(original,0,'ready ');
    const pid=ready.output.match(/ready (\d+)/)![1];
    await original.perform({...input,sessionId});
    const first=await observe(original,ready.after,'first '+pid);
    expect(first.output.match(new RegExp('first '+pid,'g'))).toHaveLength(1);
    expect((await original.perform({operation:'resize',requestId:randomUUID(),sessionId,cols:104,rows:31})).session).toMatchObject({cols:104,rows:31});
    const previousRecord=oldJournal.forSession(sessionId)!;
    await original.shutdown();
    oldJournal.close();
    writeFileSync(join(project,'release-first'),'');
    journal=new WorkroomConversationJournal(appDataDir);
    expect(journal.forSession(sessionId)?.state).toBe('detached');
    const discoverPages=registry.discoverPages.bind(registry);
    const recoveryScopes:(string[]|null)[]=[];
    let continueDiscovery!:()=>void;
    const blocked=new Promise<void>(resolve=>{continueDiscovery=resolve;});
    registry.discoverPages=async function* (verify,active,retry) {
      recoveryScopes.push(retry?.sessionIds?[...retry.sessionIds]:null);
      let first=true;
      for await(const page of discoverPages(verify,active,retry)){
        yield page;
        if(first){first=false;await blocked;}
      }
    };
    const {runtimeName}=JSON.parse(readFileSync(join(directory,sessionId+'.json'),'utf8'));
    const ownerSocket=join(root,runtimeName,'owner.sock');
    const recoveryRequests:string[]=[];
    globalThis.fetch=(async (...args:Parameters<typeof fetch>)=>{
      const response=await fetchOwner(...args);
      const options=args[1] as (RequestInit & {unix?:string})|undefined;
      if(options?.unix!==ownerSocket||typeof options.body!=='string')return response;
      const {operation}=JSON.parse(options.body);
      if(operation==='status'||operation==='claim')recoveryRequests.push(operation);
      if(operation==='status'&&recoveryRequests.length<=2&&response.ok){
        await response.arrayBuffer();
        // Bun reports a reset while consuming a truncated Unix HTTP body this way.
        response.json=async()=>{throw Object.assign(new TypeError('Fixture lost the status body'),{code:'ECONNRESET'});};
      }
      return response;
    }) as typeof fetch;
    successor=makeHost(journal,false);
    try{
      const initial=await Promise.race([
        successor.perform({operation:'list',requestId:randomUUID()}),
        Bun.sleep(2_000).then(()=>{throw Error('The initial list kept waiting on later registration batches');}),
      ]);
      expect(initial.sessions).toEqual([]);
    }finally{
      continueDiscovery();
    }
    await successor.restoreLocalOwnedWorkrooms();
    const whileUnavailable=await successor.perform({operation:'list',requestId:randomUUID()});
    expect(whileUnavailable.sessions).toEqual([]);
    expect(recoveryScopes).toEqual([null]);
    expect(recoveryRequests).toEqual(['status','status']);
    const listed=await until(async()=>{
      const page=await successor!.perform({operation:'list',requestId:randomUUID()});
      return page.sessions?.some(item=>item.id===sessionId)?page:null;
    });
    globalThis.fetch=fetchOwner;
    registry.discoverPages=discoverPages;
    expect(recoveryScopes).toEqual([null,[sessionId]]);
    expect(recoveryRequests).toEqual(['status','status','status','status','claim']);
    expect(listed.sessions).toMatchObject([{id:sessionId,targetId,accountId,state:'running',cols:104,rows:31}]);
    expect(journal.forSession(sessionId)).toMatchObject({id:previousRecord.id,bootId:journal.bootId,state:'running'});
    expect(journal.segmentsOf(previousRecord.id)).toMatchObject([{sessionId,state:'running'}]);
    expect((await successor.perform(start)).session?.id).toBe(sessionId);
    await expect(successor.perform({...start,prompt:'a different request'})).rejects.toThrow('같은 요청 ID');
    const output=await observe(successor,first.after,'between-clients '+pid);
    expect(output.output).not.toContain('first '+pid);
    await successor.perform({...input,sessionId});
    await expect(successor.perform({...input,sessionId,data:'different\r'})).rejects.toThrow('같은 요청 ID');
    // 2026-12-20: a surviving Workroom is driven from this Mac's phone and MCP too, not only its own keyboard.
    const remote={owner:'fixture-remote',targets:new Set([targetId]),deviceConsentActive:()=>true};
    expect((await successor.perform({operation:'list',requestId:randomUUID()},remote)).sessions).toMatchObject([{id:sessionId,state:'running'}]);
    const shared=randomUUID();
    await successor.perform({operation:'input',requestId:shared,sessionId,data:'restored\r'},remote);
    // The same wire id from this Mac is a different sender: the owner's receipts are namespaced, so it is written too.
    await successor.perform({operation:'input',requestId:shared,sessionId,data:'restored\r'});
    const both=await until(async()=>{
      const page=await successor!.perform({operation:'read',requestId:randomUUID(),sessionId,after:output.after});
      const text=(page.chunks??[]).map(chunk=>chunk.text).join('');
      return (text.match(new RegExp('restored '+pid,'g'))??[]).length>=2?text:null;
    });
    expect(both.match(new RegExp('restored '+pid,'g'))).toHaveLength(2);
    // A host instruction (MCP, a bot) keeps its effect gate synchronous: the gate sees a byte count, not a promise.
    const gated:unknown[]=[];
    const instructed=await successor.submitHostInstruction({id:randomUUID(),sessionId,data:'restored\r',receiptOwner:'agent-message',skipCorrections:true,
      writeEffectGate:effect=>{const result=effect();gated.push(result);return result;}});
    expect(instructed.state).toBe('written');
    expect(gated.length).toBeGreaterThan(0);
    expect(gated.every(value=>typeof value==='number')).toBe(true);
    // Another person's community device still never sees or types into it.
    expect((await successor.perform({operation:'list',requestId:randomUUID()},undefined,{receiptOwner:'community:fixture'})).sessions).toEqual([]);
    await expect(successor.perform({operation:'input',requestId:randomUUID(),sessionId,data:'restored\r'},undefined,{receiptOwner:'community:fixture'})).rejects.toThrow();
    const forOther={...remote,owner:'fixture-thread',noEffortRaise:true as const};
    await expect(successor.perform({operation:'input',requestId:randomUUID(),sessionId,data:'restored\r'},forOther)).rejects.toThrow('접근 권한');
    const trial=await successor.perform({...start,requestId:randomUUID()});
    expect(trial.session?.id).not.toBe(sessionId);
    expect(registry.hasReservation(trial.session!.id)).toBe(false);
    await successor.perform({operation:'close',requestId:randomUUID(),sessionId:trial.session!.id});
    const message=Buffer.from('second\r');
    const submission={phase:'single',id:randomUUID(),bytes:message.length,digest:submissionDigest(message),data:message.toString('base64')};
    expect((await successor.perform({operation:'submission',requestId:randomUUID(),sessionId,submission})).submission?.state).toBe('written');
    expect((await successor.perform({operation:'submission',requestId:randomUUID(),sessionId,submission})).submission?.state).toBe('written');
    const second=await observe(successor,output.after,'31 104');
    expect(second.output).toContain('second '+pid);
    expect(second.output).not.toContain('first '+pid);
    expect(second.output.match(new RegExp('second '+pid,'g'))).toHaveLength(1);
    const done=await successor.perform({operation:'close',requestId:randomUUID(),sessionId});
    expect(done.session).toMatchObject({id:sessionId,state:'exited'});
    await successor.shutdown();
    const fresh=makeHost(undefined,false);
    try {
      expect((await fresh.perform({operation:'list',requestId:randomUUID()})).sessions).toEqual([]);
      await expect(fresh.perform(start)).rejects.toThrow('원래 워크룸 연결');
    } finally {await fresh.shutdown();}
  }finally{
    globalThis.fetch=fetchOwner;
    const cleanup=makeHost();
    if(sessionId){
      const connected=await cleanup.attachOwnedWorkroom(registry,sessionId).catch(()=>null);
      if(connected){await connected.request({operation:'close'}).catch(()=>{});try{process.kill(connected.ownerPid,'SIGTERM');}catch{}}
    }
    await Promise.allSettled([original.shutdown(),successor?.shutdown(),cleanup.shutdown()]);
    try{oldJournal.close();}catch{}
    journal?.close();
    rmSync(root,{recursive:true,force:true});
  }
}, 25_000);

test.skipIf(process.platform !== 'darwin')('a 「승인 없이 실행」 Workroom is kept running too and comes back still running without approval', async () => {
  const root=realpathSync(mkdtempSync('/tmp/atz-bypass-pty-'));
  const appDataDir=join(root,'data'), project=join(root,'checkout'), providerHome=join(root,'codex');
  for(const directory of [appDataDir,project,providerHome])mkdirSync(directory,{mode:0o700});
  const cli=join(project,'fixture-cli');
  writeFileSync(cli,'#!/bin/sh\n'+shell);
  chmodSync(cli,0o700);
  const launchEnv={...env,CODEX_HOME:providerHome};
  const registry=new WorkroomPtyRegistry({appDataDir,runtimeParent:root,
    ownerCommand:compiled?[realpathSync(compiled)]:[process.execPath,'--env-file=/dev/null',entry]});
  const targetId='registered-project';
  const makeHost=()=>new AiTerminalService({ownedPtys:registry,ownedPtyStartsEnabled:true,env:launchEnv,
    resolveTarget:async id=>{if(id!==targetId)throw Error('Unknown fixture project');return {cwd:project};},
    executable:()=>cli,codexHookTrustSupported:async()=>false});
  const original=makeHost();
  let successor:AiTerminalService|undefined;
  let sessionId:string|undefined;
  try{
    const launched=(await original.perform({operation:'start',requestId:randomUUID(),targetId,agent:'codex',cols:90,rows:24,bypassPermissions:true})).session!;
    sessionId=launched.id;
    const registration=JSON.parse(readFileSync(join(appDataDir,'workroom-pty-v1',sessionId+'.json'),'utf8'));
    expect(registration.bypass).toBe(true);
    expect(original.runsWithoutApproval(sessionId)).toBe(true);
    await original.shutdown();
    successor=makeHost();
    await successor.restoreLocalOwnedWorkrooms();
    const listed=(await successor.perform({operation:'list',requestId:randomUUID()})).sessions??[];
    expect(listed.map(item=>item.id)).toContain(sessionId);
    // Another device's OPS task reads this to refuse typing into a session that runs without approval.
    expect(successor.runsWithoutApproval(sessionId)).toBe(true);
    // A registration whose mode was edited no longer proves the live owner, so it is not taken over.
    const path=join(appDataDir,'workroom-pty-v1',sessionId+'.json');
    const edited=JSON.parse(readFileSync(path,'utf8'));delete edited.bypass;
    expect(()=>confirmWorkroomPtyProofForTest(edited)).toThrow();
    const done=await successor.perform({operation:'close',requestId:randomUUID(),sessionId});
    expect(done.session).toMatchObject({id:sessionId,state:'exited'});
  }finally{
    await successor?.shutdown().catch(()=>{});
    await original.shutdown().catch(()=>{});
    rmSync(root,{recursive:true,force:true});
  }
}, 25_000);

function confirmWorkroomPtyProofForTest(record:Record<string,unknown>) {
  confirmWorkroomPtyProof(record as never,{summary:{id:record.sessionId,targetId:record.targetId,agent:record.agent,createdAt:record.createdAt,accountId:record.accountId} as never,
    cwd:'/',targetFingerprint:record.targetFingerprint as string,accountFingerprint:record.accountFingerprint as string,restricted:false,bypass:true});
}

test.skipIf(process.platform !== 'darwin')('a Hermes Workroom (its own settings, · Claude, · Codex) is kept running and comes back with its variant, readback and /compress binding', async () => {
  const root=realpathSync(mkdtempSync('/tmp/atz-hermes-pty-'));
  const appDataDir=join(root,'data'), project=join(root,'checkout'), hermesHome=join(root,'hermes'), otherHome=join(root,'hermes-other');
  for(const directory of [appDataDir,project,hermesHome,otherHome])mkdirSync(directory,{mode:0o700});
  // The fixture Hermes leaves the capability it was given where only this test reads it (the real plugin sends it back).
  const cli=join(project,'fixture-hermes');
  writeFileSync(cli,'#!/bin/sh\nprintf "%s" "$AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY" > "$FIXTURE_OUT/cap-$AGENTSTOZ_WORKROOM_SESSION_ID"\n'
    +'printf "%s\\n" "$*" > "$FIXTURE_OUT/argv-$AGENTSTOZ_WORKROOM_SESSION_ID"\n'+shell);
  chmodSync(cli,0o700);
  const registry=new WorkroomPtyRegistry({appDataDir,runtimeParent:root,
    ownerCommand:compiled?[realpathSync(compiled)]:[process.execPath,'--env-file=/dev/null',entry]});
  const targetId='registered-project';
  const makeHost=(home=hermesHome)=>new AiTerminalService({ownedPtys:registry,ownedPtyStartsEnabled:true,env:{...env,HERMES_HOME:home,FIXTURE_OUT:root},
    resolveTarget:async id=>{if(id!==targetId)throw Error('Unknown fixture project');return {cwd:project};},
    executable:()=>cli,effortRuntimeSupport:()=>({claudeSessionPicker:false,codexDefaultKeys:false,hermesSessionModelEffort:true})});
  const original=makeHost();
  const hosts:AiTerminalService[]=[];
  const ids:Record<string,string>={};
  const registration=(id:string)=>join(appDataDir,'workroom-pty-v1',id+'.json');
  const listed=async(host:AiTerminalService)=>{hosts.push(host);await host.restoreLocalOwnedWorkrooms();
    return ((await host.perform({operation:'list',requestId:randomUUID()})).sessions??[]).map(item=>item.id).sort();};
  try{
    const claudeRequest=randomUUID();
    for(const [name,options,requestId] of [['plain',{},randomUUID()],['claude',{launchModel:hermesVariantModel('claude')},claudeRequest],
      ['codex',{launchModel:hermesVariantModel('codex')},randomUUID()]] as const){
      const launched=(await original.perform({operation:'start',requestId,targetId,agent:'hermes',cols:90,rows:24,bypassPermissions:true},undefined,options)).session!;
      ids[name]=launched.id;
      const record=JSON.parse(readFileSync(registration(launched.id),'utf8'));
      const capability=await until(async()=>{try{return readFileSync(join(root,'cap-'+launched.id),'utf8')||null;}catch{return null;}});
      expect(record).toMatchObject({agent:'hermes',accountId:'host-default',bypass:true});
      // Only a digest of the observation capability is written; the value stays in the owner's CLI env.
      expect(record.hermes).toEqual({...(name==='plain'?{}:hermesVariantModel(name)),sessionModelEffort:true,
        observation:createHash('sha256').update(capability).digest('hex')});
      expect(readFileSync(registration(launched.id),'utf8')).not.toContain(capability);
      expect(readFileSync(join(root,'argv-'+launched.id),'utf8')).toContain('--yolo');
    }
    // A retried start is the same start only with the same variant.
    await expect(original.perform({operation:'start',requestId:claudeRequest,targetId,agent:'hermes',cols:90,rows:24,bypassPermissions:true},undefined,
      {launchModel:hermesVariantModel('codex')})).rejects.toThrow('같은 요청 ID');
    const variants=()=>[...original.hermesVariantSessions()].sort((a,b)=>a.variant.localeCompare(b.variant));
    expect(variants()).toEqual([{sessionId:ids.claude!,variant:'claude'},{sessionId:ids.codex!,variant:'codex'}]);
    const pid=async(host:AiTerminalService,id:string)=>until(async()=>{
      const page=await host.perform({operation:'read',requestId:randomUUID(),sessionId:id,after:0});
      return Number(/ready (\d+)/.exec(JSON.stringify(page))?.[1])||null;});
    const pids=Object.fromEntries(await Promise.all(Object.values(ids).map(async id=>[id,await pid(original,id)] as const)));
    // What agentstoz_use_set_workroom_effort shows for each: the launch model and provider, the levels it may offer.
    const choiceView=async(host:AiTerminalService,id:string)=>{const {binding:_binding,inputRevision:_revision,...view}=await host.effortChoice(id,targetId);return view;};
    const views=Object.fromEntries(await Promise.all(Object.values(ids).map(async id=>[id,await choiceView(original,id)] as const)));
    expect(views[ids.claude!]).toMatchObject({agent:'hermes',...hermesVariantModel('claude'),modelFrom:'launch-selection'});
    await original.shutdown();
    const all=Object.values(ids).sort();

    // Another Hermes profile is not the one these sessions run in: nothing is adopted (the owners keep running).
    const settle=async(host:AiTerminalService)=>{const ids=await listed(host);await host.shutdown();return ids;};
    expect(await settle(makeHost(otherHome))).toEqual([]);
    // Nor is the root home once its sticky profile re-homes Hermes elsewhere (hermes profile use work).
    mkdirSync(join(hermesHome,'profiles','work'),{recursive:true});
    writeFileSync(join(hermesHome,'active_profile'),'work\n');
    expect(await settle(makeHost())).toEqual([]);
    unlinkSync(join(hermesHome,'active_profile'));
    // A registration whose variant was edited no longer proves its owner.
    const claudeRecord=readFileSync(registration(ids.claude!),'utf8');
    writeFileSync(registration(ids.claude!),claudeRecord.replace(hermesVariantModel('claude').model,'claude-haiku-5-5'));
    expect(await settle(makeHost())).toEqual(all.filter(id=>id!==ids.claude));
    writeFileSync(registration(ids.claude!),claudeRecord);

    const successor=makeHost();
    expect(await listed(successor)).toEqual(all);
    // The phone and this Mac's panels name the same variants, and the plain one stays this person's plain 「Hermes」.
    expect([...successor.hermesVariantSessions()].sort((a,b)=>a.variant.localeCompare(b.variant))).toEqual(variants());
    expect(successor.hermesPlainSessions()).toEqual([ids.plain!]);
    expect(successor.runsWithoutApproval(ids.codex!)).toBe(true);
    for(const id of all)expect(await choiceView(successor,id)).toEqual(views[id]!);
    // Automatic context (/compress) still binds the turn observations of each recovered Hermes, by its own capability only.
    for(const id of all){
      const capability=readFileSync(join(root,'cap-'+id),'utf8');
      const reading={id,processGroup:pids[id]!,capturedAt:Date.now(),promptTokens:90,contextLength:100};
      expect(typeof await successor.bindHermesCompaction(reading,capability,targetId,project)).toBe('function');
      expect(await successor.bindHermesCompaction(reading,randomUUID(),targetId,project)).toBeUndefined();
    }
    // It still takes input.
    await successor.perform({operation:'input',requestId:randomUUID(),sessionId:ids.codex!,data:'restored\r'});
    await until(async()=>JSON.stringify(await successor.perform({operation:'read',requestId:randomUUID(),sessionId:ids.codex!,after:0})).includes('restored '+pids[ids.codex!])?true:null);
    for(const id of all)expect((await successor.perform({operation:'close',requestId:randomUUID(),sessionId:id})).session).toMatchObject({id,state:'exited'});
  }finally{
    // A failed assertion must not leave owner processes behind: close through whichever host still holds each session.
    for(const id of Object.values(ids))for(const host of [...hosts].reverse().concat(original)){
      if(await host.perform({operation:'close',requestId:randomUUID(),sessionId:id}).then(()=>true,()=>false))break;
    }
    for(const host of hosts)await host.shutdown().catch(()=>{});
    await original.shutdown().catch(()=>{});
    rmSync(root,{recursive:true,force:true});
  }
}, 40_000);

test.skipIf(process.platform !== 'darwin')('Antigravity stays on the plain PTY: its context line and account folders do not survive the app', async () => {
  const root=realpathSync(mkdtempSync('/tmp/atz-agy-pty-'));
  const appDataDir=join(root,'data'), project=join(root,'checkout');
  for(const directory of [appDataDir,project])mkdirSync(directory,{mode:0o700});
  const cli=join(project,'fixture-agy');
  writeFileSync(cli,'#!/bin/sh\n'+shell);
  chmodSync(cli,0o700);
  const registry=new WorkroomPtyRegistry({appDataDir,runtimeParent:root,
    ownerCommand:compiled?[realpathSync(compiled)]:[process.execPath,'--env-file=/dev/null',entry]});
  const host=new AiTerminalService({ownedPtys:registry,ownedPtyStartsEnabled:true,env,
    resolveTarget:async()=>({cwd:project}),executable:()=>cli});
  try{
    const launched=(await host.perform({operation:'start',requestId:randomUUID(),targetId:'registered-project',agent:'agy',cols:90,rows:24})).session!;
    expect(registry.hasReservation(launched.id)).toBe(false);
    await host.perform({operation:'close',requestId:randomUUID(),sessionId:launched.id});
  }finally{
    await host.shutdown().catch(()=>{});
    rmSync(root,{recursive:true,force:true});
  }
}, 20_000);

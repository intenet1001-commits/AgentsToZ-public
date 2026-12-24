import {expect, test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createWorkroomPtySession} from '../src/workroomPtySession';

test.skipIf(process.platform !== 'win32')('a replacement controller recovers the same ConPTY stream and receipts', async () => {
  const shell = join(process.env.SystemRoot!, 'System32', 'cmd.exe');
  const env = Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] => typeof pair[1] === 'string'));
  const fingerprint = 'b'.repeat(64);
  const session = createWorkroomPtySession({
    cwd: process.cwd(), argv: [shell, '/D', '/Q'], env, cols: 80, rows: 24,
    requireController: true, sessionFingerprint: fingerprint,
  });
  const first = randomUUID(), replacement = randomUUID();
  const command = {operation: 'write', requestId: 'set-alert-1', data: 'echo ATZ_WORKROOM^_ACTION\r'};
  const body = (value: unknown, controller: string|null = null) => session.request(value, controller).body;
  try {
    const readyUntil = Date.now() + 4000;
    while (Number(body({operation: 'status'}).cursor) === 0 && Date.now() < readyUntil) await Bun.sleep(25);
    const before = body({operation: 'status'});
    expect(Number(before.cursor)).toBeGreaterThan(0);
    expect(before).toMatchObject({controllerEpoch: 0, sessionFingerprint: fingerprint});
    expect(body({operation: 'claim', controllerId: first, expectedEpoch: 0})).toEqual({controllerEpoch: 1});
    expect(body(command, first)).toEqual({state: 'written'});
    expect(body({operation: 'claim', controllerId: replacement, expectedEpoch: 1})).toEqual({controllerEpoch: 2});
    expect(body(command, first)).toEqual({error: 'controller-replaced'});
    expect(body(command, replacement)).toEqual({state: 'written'});
    expect(body({...command, data: 'echo SHOULD_NOT_RUN\r'}, replacement)).toEqual({error: 'id-reused'});
    expect(body({operation: 'receipt', requestId: command.requestId}, replacement)).toEqual({state: 'written'});
    expect(body({operation: 'status'}).childPid).toBe(before.childPid);
    expect(body({operation: 'resize', cols: 100, rows: 30}, replacement)).toEqual({resized: true});
    expect(body({operation: 'status'})).toMatchObject({cols: 100, rows: 30});
    const readOutput = () => {
      let after = 0, output = '';
      for (let i = 0; i < 80; i++) {
        const page = body({operation: 'read', after, stable: true}, replacement);
        for (const chunk of page.chunks as {text: string}[]) output += chunk.text;
        if (!page.hasMore) return output;
        expect(Number(page.nextCursor)).toBeGreaterThan(after);
        after = Number(page.nextCursor);
      }
      throw Error('Workroom output did not settle within the fixture budget');
    };
    const actionUntil = Date.now() + 4000;
    while (!readOutput().includes('ATZ_WORKROOM_ACTION') && Date.now() < actionUntil) await Bun.sleep(25);
    expect(readOutput()).toContain('ATZ_WORKROOM_ACTION');
    expect(body({operation: 'write', requestId: 'clean-exit', data: 'exit 0\r'}, replacement)).toEqual({state: 'written'});
    await Promise.race([session.ended, Bun.sleep(6500).then(() => { throw Error('ConPTY did not close'); })]);
    expect(body({operation: 'status'})).toMatchObject({exitCode: 0});
    const output = readOutput();
    expect(output.match(/ATZ_WORKROOM_ACTION/g)).toHaveLength(1);
    expect(output).not.toContain('SHOULD_NOT_RUN');
  } finally {
    session.abort();
  }
}, 10_000);

import {expect,test} from 'bun:test';
import {MAC_SESSION_APP_BUNDLES,macAppPresence,macAppPresenceFromLsappinfo} from '../src/macAppPresence';

test('app presence: only an ASN line is "running"; a failed read is unknown, never running',async()=>{
  expect(macAppPresenceFromLsappinfo({code:0,stdout:'ASN:0x0-0x31031-"Finder":\n'})).toBe('running');
  expect(macAppPresenceFromLsappinfo({code:0,stdout:'\n'})).toBe('not-running');
  expect(macAppPresenceFromLsappinfo({code:0,stdout:'error: bad query'})).toBe('unknown');
  expect(macAppPresenceFromLsappinfo({code:1,stdout:'ASN:0x0-0x1-"x":'})).toBe('unknown');
  expect(macAppPresenceFromLsappinfo(null)).toBe('unknown');
});

test('app presence reads one fixed bundle id without starting anything, and only on macOS',async()=>{
  const seen:string[][]=[];
  expect(await macAppPresence('codex',{platform:'darwin',run:async(argv,timeout)=>{seen.push([...argv,String(timeout)]);return {code:0,stdout:'ASN:0x0-0x2-"ChatGPT":'};}})).toBe('running');
  expect(seen).toEqual([['/usr/bin/lsappinfo','find','bundleid=com.openai.codex','3000']]);
  expect(await macAppPresence('orca',{platform:'darwin',run:async()=>{throw Error('spawn');}})).toBe('unknown');
  expect(await macAppPresence('cmux',{platform:'win32',run:async()=>({code:0,stdout:'ASN:0x0-0x2-"cmux":'})})).toBe('unknown');
  expect(MAC_SESSION_APP_BUNDLES).toEqual({codex:'com.openai.codex',cmux:'com.cmuxterm.app',orca:'com.stablyai.orca'});
});

test('frontmostBundleId reads the front app through lsappinfo, and null when it cannot', async () => {
  const {frontmostBundleId} = await import('../src/macAppPresence');
  const calls: string[][] = [];
  const deps = (front: string, info: string, code = 0) => ({platform: 'darwin' as const, async run(argv: readonly string[]) {
    calls.push([...argv]);
    return argv[1] === 'front' ? {code, stdout: front} : {code, stdout: info};
  }});
  expect(await frontmostBundleId(deps('ASN:0x0-0x144e44d:\n', '"CFBundleIdentifier"="com.openai.codex"\n'))).toBe('com.openai.codex');
  expect(calls.at(-1)).toEqual(['/usr/bin/lsappinfo', 'info', '-only', 'bundleid', 'ASN:0x0-0x144e44d']);
  expect(await frontmostBundleId(deps('', ''))).toBeNull();
  expect(await frontmostBundleId(deps('ASN:0x0-0x1:', '"CFBundleIdentifier"=[ NULL ]'))).toBeNull();
  expect(await frontmostBundleId(deps('ASN:0x0-0x1:', '"CFBundleIdentifier"="a.b"', 1))).toBeNull();
  expect(await frontmostBundleId({platform: 'linux', run: async () => ({code: 0, stdout: ''})})).toBeNull();
});

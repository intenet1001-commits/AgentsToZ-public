import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {REQUESTING_BADGE_DELAY_MS,sustainedFlags} from '../src/sustainedFlag';

// iPhone QA 2026-11-10 (L1): 「아젠투지 1호 요청 중」 showed beside a connected Mac for 0.6–4.8 s on opening 원격 작업.

describe('a flag is shown only after it has stayed on', () => {
  test('a request answered within the delay never shows; one still waiting shows from then on', () => {
    const since=new Map<string,number>();
    expect(sustainedFlags(since,[['mac-1',true]],0,2_000)).toEqual({shown:new Set(),nextAt:2_000});
    expect(sustainedFlags(since,[['mac-1',true]],1_999,2_000)).toEqual({shown:new Set(),nextAt:2_000});
    expect(sustainedFlags(since,[['mac-1',true]],2_000,2_000)).toEqual({shown:new Set(['mac-1']),nextAt:null});
    expect(sustainedFlags(since,[['mac-1',true]],4_800,2_000).shown.has('mac-1')).toBe(true);
    // Off resets the clock: the next request waits its own full delay.
    expect(sustainedFlags(since,[['mac-1',false]],4_900,2_000)).toEqual({shown:new Set(),nextAt:null});
    expect(sustainedFlags(since,[['mac-1',true]],5_000,2_000)).toEqual({shown:new Set(),nextAt:7_000});
  });

  test('each key keeps its own clock, the earliest wait is the next wake, and a key that is gone is forgotten', () => {
    const since=new Map<string,number>();
    sustainedFlags(since,[['a',true]],0,2_000);
    expect(sustainedFlags(since,[['a',true],['b',true]],1_500,2_000)).toEqual({shown:new Set(),nextAt:2_000});
    expect(sustainedFlags(since,[['a',true],['b',true]],2_100,2_000)).toEqual({shown:new Set(['a']),nextAt:3_500});
    sustainedFlags(since,[['b',true]],2_200,2_000);
    expect(since.has('a')).toBe(false);
    expect(sustainedFlags(since,[['a',true],['b',true]],3_500,2_000)).toEqual({shown:new Set(['b']),nextAt:5_500});
  });

  test('the Mac chip uses a delay of about two result polls and still requires the live flag', () => {
    expect(REQUESTING_BADGE_DELAY_MS).toBe(2_000);
    const portal=readFileSync(new URL('../src/remote-control-portal-main.tsx',import.meta.url),'utf8');
    expect(portal).toContain('const requestingShown=useSustainedFlags(hosts.map(host=>[host.hostId,host.status.requesting] as const),REQUESTING_BADGE_DELAY_MS);');
    expect(portal).toContain(') : requestingShown.has(host.hostId) && host.status.requesting ? (');
  });
});

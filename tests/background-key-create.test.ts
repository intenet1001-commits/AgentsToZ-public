import {afterEach,describe,expect,test} from 'bun:test';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsSentLedger} from '../src/opsSentLedger';
import {OpsRequestStore} from '../src/opsRequestStore';

// 2026-12-06: keys made with nobody at the Mac (a timer, another device's request) must never open a macOS keychain
// window, and a failed create must not go again at the next tick or request. The Workroom turn store got both first
// (tests/workroom-turn-store.test.ts, tests/prompt-guide-key-provider.test.ts); these are the other stores made that way.

const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function directory(){const dir=mkdtempSync(join(tmpdir(),'atz-background-key-'));roots.push(dir);return dir;}
/** No key yet; create fails while `failing`, then makes one. Counts the creates. */
function vault(){
  const state={failing:true,creates:0,key:null as Buffer|null};
  return {state,provider:{
    read:async()=>state.key?Buffer.from(state.key):null,
    create:async()=>{state.creates++;if(state.failing)throw new Error('fixture: no default keychain');state.key=Buffer.alloc(32,9);return Buffer.from(state.key);},
  }};
}
const NOW=Date.parse('2026-12-06T09:00:00Z');
const sent={requestId:'20000000-0000-4000-8000-000000000001',endpointId:'20000000-0000-4000-8000-000000000900',deviceId:'mac3',displayName:'3호-회사',text:'확인해 줘'};

describe('the OPS sent ledger (its 15-second follow-up timer lists it)',()=>{
  test('a create that fails is not tried again for a minute, even by the timer\'s list; then the key is made',async()=>{
    const dir=directory(),{state,provider}=vault();let at=NOW;
    const ledger=new OpsSentLedger(dir,provider,{},{now:()=>at});
    await expect(ledger.beginRequest(sent,at)).rejects.toThrow('fixture: no default keychain');
    expect(state.creates).toBe(1);
    // The failed first write left the file behind, so list() reaches the key instead of answering empty.
    expect(existsSync(join(dir,'ops-sent.v1.sqlite'))).toBe(true);
    for(let tick=0;tick<4;tick++){at+=14_000;await expect(ledger.list()).rejects.toThrow('OPS_SENT_KEY_UNAVAILABLE');}
    await expect(ledger.beginRequest(sent,at)).rejects.toThrow('OPS_SENT_KEY_UNAVAILABLE');
    expect(state.creates).toBe(1);
    state.failing=false;at+=5_000;
    expect(await ledger.list()).toEqual({requests:[],fanouts:[]});
    expect(state.creates).toBe(2);
    await ledger.beginRequest(sent,at);
    expect((await ledger.list()).requests.map(r=>r.requestId)).toEqual([sent.requestId]);
    expect(state.creates).toBe(2);
  });
});

describe('the OPS request store (another device\'s request and the host\'s tick reach it)',()=>{
  test('a create that fails is not tried again for a minute by a tick, a prune or the next request; then the key is made',async()=>{
    const dir=directory(),{state,provider}=vault();let at=NOW;
    const store=new OpsRequestStore(dir,provider,{},{now:()=>at});
    await expect(store.update('ops-1',()=>{throw new Error('never reached');})).rejects.toThrow('fixture: no default keychain');
    expect(state.creates).toBe(1);
    for(let tick=0;tick<4;tick++){
      at+=14_000;
      await expect(store.list(null,'pending')).rejects.toThrow('OPS_REQUEST_KEY_UNAVAILABLE');
      await expect(store.prune(at)).rejects.toThrow('OPS_REQUEST_KEY_UNAVAILABLE');
    }
    expect(state.creates).toBe(1);
    state.failing=false;at+=5_000;
    expect(await store.list(null)).toEqual([]);
    expect(state.creates).toBe(2);
  });
});

describe('which keys are made in the background',()=>{
  const source=(path:string)=>readFileSync(new URL(`../${path}`,import.meta.url),'utf8');
  test('the OPS sent ledger, the OPS request store and the phone\'s mobile-control data key ask for a background create',()=>{
    expect(source('src/opsSentLedger.ts')).toMatch(/createProductionPromptGuideKeyProvider\(\{appDataDir:root,backgroundCreate:true,namespace:\{\s*keychainService:'com\.portmanager\.portmanager\.ops-sent\.v1'/);
    expect(source('src/opsRequestStore.ts')).toMatch(/createProductionPromptGuideKeyProvider\(\{appDataDir:root,backgroundCreate:true,namespace:\{\s*keychainService:'com\.portmanager\.portmanager\.ops-requests\.v1'/);
    expect(source('src/communityMobileDataKey.ts')).toContain('createProductionPromptGuideKeyProvider({appDataDir:directory,namespace:paths.namespace,backgroundCreate:true})');
  });
  test('the dialogue device key does not: the emulator lane\'s stand-in answers only its exact find/add calls',()=>{
    expect(source('src/agentDialogueHost.ts')).not.toContain('backgroundCreate');
  });
});

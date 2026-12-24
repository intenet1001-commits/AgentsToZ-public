import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  REMOTE_COMMUNITY_DEVICE_CACHE_PREFIX,REMOTE_COMMUNITY_DEVICE_CACHE_TTL_MS,forgetRemoteCommunityDeviceCache,
  readRemoteCommunityDeviceCache,remoteCommunityCachedNote,writeRemoteCommunityDeviceCache,
} from '../src/remoteCommunityDeviceCache';
import type {RemoteCommunityDevice} from '../src/remoteCommunity';

// iPhone QA 2026-11-10 (M2): on a cold start the community device tabs (아젠투지2호, 아젠투지3호-회사) appeared after a median
// 16.8 s — the first `community.status` read is a background request queued behind the project catalog on the one relay.

class MemoryStorage {
  readonly items=new Map<string,string>();
  getItem(key:string){return this.items.get(key)??null;}
  setItem(key:string,value:string){this.items.set(key,String(value));}
  removeItem(key:string){this.items.delete(key);}
}
const ref=(n:number)=>n.toString(16).padStart(16,'0');
const devices:RemoteCommunityDevice[]=[{ref:ref(2),name:'아젠투지2호',kind:'ops'},{ref:ref(3),name:'아젠투지3호-회사',kind:'ops'}];
const NOW=Date.UTC(2026,10,10,3,0,0);

describe('the last device list each Mac gave', () => {
  test('is kept per Mac and read back as written', () => {
    const storage=new MemoryStorage();
    writeRemoteCommunityDeviceCache(storage,'host-1',devices,NOW);
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW+5_000)).toEqual({devices,savedAt:NOW});
    expect(readRemoteCommunityDeviceCache(storage,'host-2',NOW+5_000)).toBeNull();
    // 「nobody」 is an answer too: an empty live list replaces the earlier one.
    writeRemoteCommunityDeviceCache(storage,'host-1',[],NOW+10_000);
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW+10_000)).toEqual({devices:[],savedAt:NOW+10_000});
    forgetRemoteCommunityDeviceCache(storage,'host-1');
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW+10_000)).toBeNull();
  });

  test('is not shown once it is a week old, or when it claims to be from the future', () => {
    const storage=new MemoryStorage();
    writeRemoteCommunityDeviceCache(storage,'host-1',devices,NOW);
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW+REMOTE_COMMUNITY_DEVICE_CACHE_TTL_MS)?.devices).toEqual(devices);
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW+REMOTE_COMMUNITY_DEVICE_CACHE_TTL_MS+1)).toBeNull();
    expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW-60_001)).toBeNull();
  });

  test('keeps only well-formed display rows at most eight and retains a known platform', () => {
    const storage=new MemoryStorage(),key=REMOTE_COMMUNITY_DEVICE_CACHE_PREFIX+'host-1';
    storage.setItem(key,JSON.stringify({savedAt:NOW,devices:[
      {ref:ref(2),name:'  아젠투지2호 \n',kind:'ops',platform:'win32',online:true},
      {ref:ref(2),name:'duplicate',kind:'ops'},
      {ref:'not-a-ref',name:'bad',kind:'ops'},
      {ref:ref(4),name:'',kind:'ops'},
      {ref:ref(5),name:'프로젝트 기기',kind:'project',platform:'unverified'},
      {ref:ref(6),name:'x'.repeat(80),kind:'weird'},
      ...Array.from({length:10},(_,i)=>({ref:ref(100+i),name:`기기 ${i}`,kind:'ops'})),
    ]}));
    const read=readRemoteCommunityDeviceCache(storage,'host-1',NOW)!;
    expect(read.devices.length).toBe(8);
    expect(read.devices.slice(0,3)).toEqual([{ref:ref(2),name:'아젠투지2호',kind:'ops',platform:'win32'},{ref:ref(5),name:'프로젝트 기기',kind:'project'},{ref:ref(6),name:'x'.repeat(60),kind:'ops'}]);
    writeRemoteCommunityDeviceCache(storage,'host-2',read.devices,NOW);
    expect(readRemoteCommunityDeviceCache(storage,'host-2',NOW)?.devices[0]?.platform).toBe('win32');
    for(const raw of ['not json','{"savedAt":"soon","devices":[]}','{"savedAt":1,"devices":{}}',JSON.stringify({savedAt:NOW,devices:[]}).padEnd(9_000,' ')]) {
      storage.setItem(key,raw);expect(readRemoteCommunityDeviceCache(storage,'host-1',NOW),raw.slice(0,30)).toBeNull();
    }
    // A host id that is not a relay id never becomes a storage key.
    writeRemoteCommunityDeviceCache(storage,'../other key',devices,NOW);
    expect([...storage.items.keys()].sort()).toEqual([key,REMOTE_COMMUNITY_DEVICE_CACHE_PREFIX+'host-2'].sort());
  });

  test('storage that refuses or is missing reads as no list and never throws', () => {
    const refusing={getItem:()=>{throw Error('denied');},setItem:()=>{throw Error('quota');},removeItem:()=>{throw Error('denied');}};
    expect(readRemoteCommunityDeviceCache(refusing,'host-1',NOW)).toBeNull();
    expect(()=>writeRemoteCommunityDeviceCache(refusing,'host-1',devices,NOW)).not.toThrow();
    expect(()=>forgetRemoteCommunityDeviceCache(refusing,'host-1')).not.toThrow();
    expect(readRemoteCommunityDeviceCache(null,'host-1',NOW)).toBeNull();
  });

  test('the note says where the list came from and when, never whether a device is up', () => {
    const note=remoteCommunityCachedNote(NOW,NOW+60_000);
    expect(note).toStartWith('지난번에 받은 기기 목록입니다 (');
    expect(note).toContain('연결한 Mac이 새 목록을 보내면 바뀝니다.');
    for(const word of ['온라인','켜져','연결됨','응답','접속 중'])expect(note).not.toContain(word);
  });
});

describe('the Workroom tabs use it', () => {
  const portal=readFileSync(new URL('../src/remote-control-portal-main.tsx',import.meta.url),'utf8');
  test('a Mac switch draws that Mac\'s last list, marked as kept, and a live read replaces and saves it', () => {
    expect(portal).toContain('readRemoteCommunityDeviceCache(portalLocalStorage(),selectedHostId,Date.now())');
    expect(portal).toContain('setCommunityDevices(seeded?.devices??[]);setCommunityDevicesCachedAt(seeded?.savedAt??null);');
    expect(portal).toContain('writeRemoteCommunityDeviceCache(portalLocalStorage(),hostId,next,Date.now());');
    expect(portal).toContain('data-testid="remote-workroom-device-cached"');
    // A live read for one Mac never lands on another chosen since.
    expect(portal).toContain('if(alive&&hostId&&selectedHostIdRef.current===hostId){');
  });
  test('before the first live list, a failed read is asked again in 5 s, twice at most, not at the next 45 s tick', () => {
    expect(portal).toContain('.catch(()=>{if(alive&&!communityDevicesLoaded.current&&++failures<=2){clearTimeout(retry);retry=setTimeout(()=>{if(alive)void load();},5_000);}});');
    expect(portal).toContain('return ()=>{alive=false;clearInterval(timer);clearTimeout(retry);};');
  });
  test('the Home fleet card is told only a live list, and a forgotten Mac keeps none', () => {
    expect(portal).toContain('knownCommunity={communityDevicesCachedAt===null?communityDevices:NO_COMMUNITY_DEVICES}');
    expect(portal).toContain('forgetRemoteCommunityDeviceCache(portalLocalStorage(), hostId);');
  });
});

import {afterEach,describe,expect,test} from 'bun:test';
import {DEFAULT_DEVICE_NAME,deviceNameClash,DeviceRenameError,describeRenameResult,deviceHostName,renameThisDevice,validateDeviceName} from '../src/deviceName';
import {connectionDisplayName,internetConnectionLabelKey,lanConnectionLabelKey,readConnectionLabel,writeConnectionLabel} from '../src/RemoteConnectionLabel';

const apiSource=await Bun.file(new URL('../api-server.ts',import.meta.url)).text();
const appSource=await Bun.file(new URL('../src/App.tsx',import.meta.url)).text();

const originalLocalStorage=globalThis.localStorage;
afterEach(()=>{Object.defineProperty(globalThis,'localStorage',{configurable:true,value:originalLocalStorage});});

function storageFixture(seed:Record<string,string>={}) {
  const values=new Map(Object.entries(seed));
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>{values.set(key,value);},
    removeItem:(key:string)=>{values.delete(key);},
  }});
  return values;
}

describe('device display names',()=>{
  test('normalizes safe names and rejects empty, overlong, control, and bidi-spoofing input',()=>{
    expect(validateDeviceName('  Cafe\u0301 Mac  ')).toEqual({ok:true,value:'Café Mac'});
    for(const value of ['', ' '.repeat(4), 'a'.repeat(41), 'line\nbreak', 'Mac\u202ebook'])expect(validateDeviceName(value).ok).toBe(false);
    expect(validateDeviceName('😀'.repeat(40))).toEqual({ok:true,value:'😀'.repeat(40)});
  });

  test('uses only a validated portal device name for LAN and internet host labels',()=>{
    expect(deviceHostName({deviceName:'  회사 MacBook  '})).toBe('회사 MacBook');
    expect(deviceHostName({deviceName:'Mac\u202ebook'})).toBe(DEFAULT_DEVICE_NAME);
    expect(deviceHostName({deviceName:'a'.repeat(41)})).toBe(DEFAULT_DEVICE_NAME);
    expect(deviceHostName(null)).toBe(DEFAULT_DEVICE_NAME);
  });

  test('wires the same live device name into LAN QR, internet QR, and phone links',()=>{
    expect(apiSource).toContain('hostName: remoteControlDeviceHostName()');
    // The LAN and internet QR hosts; the Screen-registered agent is a third, checked in its own case below.
    const screenStart=apiSource.indexOf('function createScreenWorkroomAgent('),screenEnd=apiSource.indexOf('\n}\n',screenStart);
    expect(screenStart).toBeGreaterThan(-1);
    expect((apiSource.slice(0,screenStart)+apiSource.slice(screenEnd)).match(/hostName: remoteControlDeviceHostName\(\)/g)).toHaveLength(2);
    expect(apiSource.match(/hostName: remoteControlDeviceHostName\(\)/g)).toHaveLength(3);
    expect(apiSource).toContain('remoteControlLanServer?.setHostName(remoteControlDeviceHostName())');
    expect(apiSource).toContain('remoteControlInternetAgent?.setHostName(remoteControlDeviceHostName())');
    expect(appSource).toContain("const [portalDeviceName, setPortalDeviceName] = useState('')");
    expect(appSource).toContain('hostLabel={portalDeviceName || null}');
  });

  test('the Screen-registered Workroom agent names this Mac with the same live device name',()=>{
    const screenStart=apiSource.indexOf('function createScreenWorkroomAgent('),screenEnd=apiSource.indexOf('\n}\n',screenStart);
    expect(screenStart).toBeGreaterThan(-1);
    expect(screenEnd).toBeGreaterThan(screenStart);
    const screenAgent=apiSource.slice(screenStart,screenEnd);
    expect(screenAgent.match(/hostName: remoteControlDeviceHostName\(\)/g)).toHaveLength(1);
    expect(screenAgent).not.toContain('hostName: \'');
  });

  test('saves the exact local device before propagation and preserves unrelated portal fields',async()=>{
    let portal:Record<string,unknown>={deviceId:'device-one',deviceName:'Old',items:[{id:'keep'}],supabaseUrl:'https://fixture.invalid'};
    const events:string[]=[];
    const result=await renameThisDevice({deviceId:'device-one',name:'  새 Mac  '},{
      loadPortal:async()=>({...portal}),
      savePortal:async next=>{events.push('local');portal={...next};},
      notify:change=>events.push('notify:'+change.deviceName),
      updateRemoteName:async(saved,id,name)=>{events.push('remote');expect(saved).toEqual(portal);expect([id,name]).toEqual(['device-one','새 Mac']);return 'updated';},
    });
    expect(events).toEqual(['local','notify:새 Mac','remote']);
    expect(portal).toMatchObject({deviceId:'device-one',deviceName:'새 Mac',items:[{id:'keep'}]});
    expect(result).toEqual({deviceName:'새 Mac',changed:true,remote:'updated'});
  });

  test('fails closed on identity or local-write mismatch without notifying or touching remote',async()=>{
    let effects=0;
    await expect(renameThisDevice({deviceId:'screen-device',name:'New'},{loadPortal:async()=>({deviceId:'disk-device'}),savePortal:async()=>{effects++;},notify:()=>{effects++;},updateRemoteName:async()=>{effects++;return 'updated';}})).rejects.toBeInstanceOf(DeviceRenameError);
    await expect(renameThisDevice({deviceId:'device-one',name:'New'},{loadPortal:async()=>({deviceId:'device-one'}),savePortal:async()=>{throw new Error('disk full');},notify:()=>{effects++;},updateRemoteName:async()=>{effects++;return 'updated';}})).rejects.toThrow('disk full');
    expect(effects).toBe(0);
  });

  test('keeps a successful local rename when remote propagation fails and explains the retry',async()=>{
    let saved:Record<string,unknown>|null=null;
    const result=await renameThisDevice({deviceId:'device-one',name:'Offline Mac'},{loadPortal:async()=>({deviceId:'device-one'}),savePortal:async next=>{saved=next;},notify:()=>{},updateRemoteName:async()=>{throw new Error('offline');}});
    expect(saved).toMatchObject({deviceName:'Offline Mac'});
    expect(result.remote).toBe('failed');
    expect(describeRenameResult(result)).toMatchObject({kind:'error'});
    expect(describeRenameResult(result).message).toContain('다음 올리기(Push)');
  });

  test('stores connection aliases under stable transport-specific keys and ignores unsafe legacy values',()=>{
    const internet=internetConnectionLabelKey('session-1234'),lan=lanConnectionLabelKey('2026-09-27T00:00:00Z');
    const values=storageFixture({[internet]:'Legacy\u202ePhone'});
    expect(internet).not.toBe(lan);expect(readConnectionLabel(internet)).toBe('');
    expect(writeConnectionLabel(lan,' iPhone 17 ')).toBe('iPhone 17');
    expect(values.get(lan)).toBe('iPhone 17');
    expect(connectionDisplayName(lan,'AgentsToZ 앱')).toBe('iPhone 17');
    expect(()=>writeConnectionLabel(lan,'bad\nname')).toThrow('제어 문자');
  });
});

// A name is not an identity, so a clashing name is never refused and nothing else is renamed: the person is told and decides
// (audit 2026-12-12 A-3 · owner decision D-9 is still open).
describe('naming this device like another known device',()=>{
  test('an identical name is warned about, with the other name quoted',()=>{
    const clash=deviceNameClash('아젠투지 2호',['아젠투지 1호','아젠투지 2호']);
    expect(clash?.others).toEqual(['아젠투지 2호']);
    expect(clash?.message).toContain('이미 같은 이름의 기기가 있습니다(「아젠투지 2호」)');
    expect(clash?.message).toContain('어느 기기인지 다시 물어봅니다');
  });

  test('a name that differs only in spacing, case or full-width form is the same name',()=>{
    const spaced=deviceNameClash('아젠투지2호',['아젠투지 2호']);
    expect(spaced?.others).toEqual(['아젠투지 2호']);
    expect(spaced?.message).toContain('이미 「아젠투지 2호」 기기가 있습니다');
    expect(spaced?.message).toContain('「아젠투지2호」는 띄어쓰기·대소문자·전각 표기만 달라 같은 이름으로 취급됩니다');
    expect(deviceNameClash('macbook pro',['MacBook Pro'])?.others).toEqual(['MacBook Pro']);
    expect(deviceNameClash('ＭａｃＢｏｏｋ　Ｐｒｏ',['MacBook Pro'])?.others).toEqual(['MacBook Pro']);
    expect(deviceNameClash('아젠투지 2호',['아젠투지2호','아젠투지 2호','아젠투지2호'])?.others).toEqual(['아젠투지2호','아젠투지 2호']);
  });

  test('a different name, an empty list and empty entries raise nothing',()=>{
    expect(deviceNameClash('아젠투지 3호',['아젠투지 1호','아젠투지 2호'])).toBeNull();
    expect(deviceNameClash('아젠투지 2호',[])).toBeNull();
    expect(deviceNameClash('아젠투지 2호',[null,undefined,'','   '])).toBeNull();
    expect(deviceNameClash('   ',['','   '])).toBeNull();
  });

  test('the editor asks before saving, saves only on the confirm button, and renames nothing else',async()=>{
    const editor=await Bun.file(new URL('../src/components/DeviceNameEditor.tsx',import.meta.url)).text();
    // The warning replaces the save: the first press only shows it, and the confirm button is the one path past it.
    expect(editor).toContain("if(found&&!(acceptClash&&clash?.name===checked.value)){setError('');setClash({name:checked.value,message:found.message});return;}");
    expect(editor).toContain('data-testid={`${testIdPrefix}-clash-save`} onClick={()=>void save(true)}');
    expect(editor).toContain('data-testid={`${testIdPrefix}-clash-edit`}');
    expect(editor).toContain('role="alertdialog"');
    expect(editor).toContain('다른 기기의 이름은 바뀌지 않습니다.');
    // Enter and the plain save button never carry the confirmation, and typing withdraws the warning.
    expect(editor).toContain("if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();void save();}");
    expect(editor).toContain('data-testid={`${testIdPrefix}-save`} onClick={()=>void save()}');
    expect(editor).toContain('if(clash)setClash(null);');
    // One call to onSave, with the name as typed — no second device is touched from here.
    expect(editor.match(/onSave\(/g)?.length).toBe(1);
    // No colour literal: the warning uses the warn tokens.
    expect(editor).toContain('var(--warn-soft)');
    expect(editor).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba\(/);
  });

  test('every place that names a device hands the editor the other devices, never this one',async()=>{
    const read=(path:string)=>Bun.file(new URL(path,import.meta.url)).text();
    const [dialogue,memory,portal,wizard]=await Promise.all([read('../src/AgentDialoguePanel.tsx'),read('../src/PortalMemoryDirectory.tsx'),read('../src/PortalManager.tsx'),read('../src/SetupWizard.tsx')]);
    expect(dialogue).toContain('otherDeviceNames={otherDeviceNames}');
    expect(memory).toContain('otherDeviceNames={deviceFilters.filter(device=>device.deviceId!==deviceId&&!device.legacyDeviceIds.includes(deviceId)).map(device=>device.deviceName)}');
    // The settings form confirms through the app's own dialog and stops when the person declines; the save is not blocked.
    expect(portal).toContain('deviceNameClash(savedName,knownDevices.filter(device=>device.device_id!==data.deviceId).map(device=>device.device_name))');
    // The first name of a new PC, chosen on this Mac: confirmed before the invite is copied.
    expect(wizard).toContain('if (inviteNameClash && !acceptClash) { setInviteClashShown(true); return; }');
    expect(wizard).toContain('data-testid="onboarding-invite-name-clash-copy" onClick={() => void copyInvite(true)}');
    expect(wizard).toContain('setDeviceName(event.target.value); setInviteClashShown(false);');
  });
});

import {expect,test} from 'bun:test';
import {LiveHands,type HandsLaunchGuard} from '../src/liveHands';
import {bindRunningHandsApp,handsLaunchProof} from '../src/macSetupEffects';

const name='Sample Reader',path='/Applications/Sample Reader.app',bundle='example.reader';
const launch='ASN:0x0-0x111',replacement='ASN:0x0-0x222';
const details='"CFBundleIdentifier"="'+bundle+'"\n"LSBundlePath"="'+path+'"';

async function confirmedLaunch(switchDuringCheck=false,state={serial:launch}){
  let guard:HandsLaunchGuard|undefined;
  const confirmed=await handsLaunchProof(async args=>{
    if(args[0]==='front')return state.serial+':';
    if(switchDuringCheck)state.serial=replacement;
    return details;
  },path,bundle,captured=>{guard=captured;}).inFront();
  expect(confirmed).toBe(!switchDuringCheck);
  return guard;
}

test('the launch proof requires a stable foreground registration, path and bundle',async()=>{
  expect(await confirmedLaunch(true)).toBeUndefined();
  const guard=await confirmedLaunch();
  expect(await guard?.(path,bundle,launch)).toBe(true);
  expect(await guard?.('/Applications/Other.app',bundle,launch)).toBe(false);
  expect(await guard?.(path,'example.other',launch)).toBe(false);
  expect(await guard?.(path,bundle,replacement)).toBe(false);
});

test.each(['press','fill'])('%s stays with the launched app while the person types or switches apps',async kind=>{
  for(const scenario of ['stable','before lookup','after lookup','user changes focus','cancel','missing proof','standalone']){
    const state={serial:launch};
    const launched=await confirmedLaunch(false,state);
    expect(launched).toBeDefined();
    let active=true,serial=['before lookup','standalone'].includes(scenario)?replacement:launch;
    const guard=scenario==='standalone'?undefined:scenario==='missing proof'?()=>false:launched;
    const lookup=()=>bindRunningHandsApp(path,bundle,name,async args=>args[0]==='find'
      ?serial+'-"Sample Reader":'
      :details+'\n"pid"=72\n"CFBundleExecutablePath"="'+path+'/Contents/MacOS/'+name+'"',guard);
    const events:string[]=[];
    const control={
      async observe(){
        events.push('observe');
        if(scenario==='after lookup')serial=replacement;
        if(scenario==='user changes focus')state.serial=replacement;
        if(scenario==='cancel')active=false;
        return {success:true,observationId:'obs',observation:{
          application:{id:'app',bundleId:bundle},scope:{kind:'application',application:{bundleId:bundle,pid:72}},
          elements:[{role:'window'},{role:'button',name:'Next',ref:'e1'},{role:'searchfield',empty:true,ref:'e2'}],
        }};
      },
      async press(){events.push('press');return {success:true,receipt:{requestId:'req',state:'confirmed'}};},
      async setValue(){events.push('fill');return {success:true,receipt:{requestId:'req',state:'confirmed'}};},
    };
    const hands=new LiveHands(),open=async()=>control,allowed=()=>active;
    const result=kind==='press'
      ?await hands.press('owner','voice',{installedName:name,mode:'auto',label:'Next'},'req',open,allowed,lookup)
      :await hands.fill('owner',{app:{installedName:name},field:'검색',text:'sample'},'req',open,allowed,lookup);
    const success=['stable','user changes focus','standalone'].includes(scenario);
    expect(result.success).toBe(success);
    expect(events).toEqual(success?['observe',kind]:['before lookup','missing proof'].includes(scenario)?[]:['observe']);
  }
});

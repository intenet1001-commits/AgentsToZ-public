import {handsLaunchApps} from './liveHandsCommand';
import {handsAgentLaunchTarget,type HandsAgent,type HandsAgentApp,type HandsAgentDeps,type HandsMeaning} from './handsAgent';
import {installedHandsAliases,spokenAppKey,usualHandsAppNames,usualHandsBundles} from './handsAppNames';
import {soundMatchedApp} from './handsAppSound';
import type {VoiceHostDependencies} from './voiceSessionHost';
import type {HandsAppRequest} from './liveHandsCommand';
import type {HandsInstalledInstance} from './liveHands';

/** What the step-by-step Hands needs from this Mac besides Control: which app is meant, opening it, a web address, sound. */
export interface HandsAgentHost {
  /** Runs a fixed system program with separate arguments, never through a shell. */
  run(executable:string,args:string[]):Promise<string>;
  installed(name:string,active:()=>boolean):Promise<HandsInstalledInstance|undefined>;
  open(app:HandsAppRequest,active:()=>boolean):Promise<{opened:boolean;notice:string}>;
  /** The installed apps by every name they give (src/macSetupEffects.ts listInstalledHandsApps), narrowed to `find`. */
  installedApps?(find?:string):Promise<{name:string;also?:string[]}[]>;
}
/** The usual app a spoken name stands for: 노션 → notion, 메모 → notes. Its own name when there is none. */
const usualKey=(name:string)=>{const key=spokenAppKey(name.replace(/\s*(?:앱|어플)$/u,''));return spokenAppKey(installedHandsAliases.get(key)??usualHandsAppNames.get(key)??key);};
/**
 * The one running app a spoken name means, by its shown name, its usual name or, for a Korean name, its sound. Used when no
 * installed copy of that name is the one running: a copy started from a disk image or a download is still the app the
 * person sees, and an MCP agent works it by its bundle the same way. Two apps that fit are none.
 */
export function runningAppNamed(said:string,apps:readonly HandsAgentApp[]):HandsAgentApp|undefined{
  const key=usualKey(said),bundle=usualHandsBundles.get(spokenAppKey(said));
  const fits=apps.filter(app=>usualKey(app.name)===key||spokenAppKey(app.name)===spokenAppKey(said)||bundle!==undefined&&app.bundleId===bundle);
  const one=(list:readonly HandsAgentApp[])=>new Set(list.map(app=>app.bundleId)).size===1?list[0]:undefined;
  if(fits.length)return one(fits);
  const heard=soundMatchedApp(said,apps.map(app=>({system:false,names:[app.name]})));
  return heard.found===undefined?undefined:apps[heard.found];
}
// The call window is in front while the person types to it. 「이 앱」 is the one right behind.
const ourOwn=/^com\.(?:intenet\.agentstoz|portmanager\.)/i;
const ASN=/ASN:0x[0-9a-f]+-0x[0-9a-f]+/gi;
const field=(text:string,key:string)=>text.match(new RegExp(`"${key}"="([^"\\n]{1,200})"`))?.[1];
const signed=(value:number)=>Math.max(0,Math.min(100,Math.round(value)));

export type VoiceHandsSteps=NonNullable<NonNullable<VoiceHostDependencies['hands']>['steps']>;
/** The call's Hands steps on whichever agent this Mac holds now. Every argument goes through: an answer without the AI's
 * meaning would leave a yes it read in the person's words unheard, and the asked step would never run. */
export function voiceHandsSteps(agent:()=>HandsAgent|undefined):VoiceHandsSteps{
  return {
    run:(owner,name,args,requestId,allowed)=>agent()!.run(owner,name,args,requestId,allowed),
    answer:(owner,text,requestId,allowed,meaning?:HandsMeaning)=>agent()!.answer(owner,text,requestId,allowed,meaning),
    asking:owner=>agent()?.asking(owner),
    drop:owner=>{agent()?.drop(owner);},
    forget:owner=>agent()?.forget(owner),
  };
}

export function handsAgentApps(host:HandsAgentHost):Omit<HandsAgentDeps,'control'|'wait'|'now'>{
  const info=async(asn:string)=>{
    const text=await host.run('/usr/bin/lsappinfo',['info','-only','bundleid,name',asn]),bundleId=field(text,'CFBundleIdentifier'),name=field(text,'LSDisplayName');
    return bundleId&&/^[A-Za-z0-9.-]+$/.test(bundleId)?{bundleId,name:name??bundleId}:undefined;
  };
  /** The apps with a window, front to back, leaving out AgentsToZ itself. Each keeps its own launch: a relaunch is another app. */
  const visible=async(active:()=>boolean,limit=40)=>{
    const apps:(HandsAgentApp&{asn:string})[]=[];
    for(const asn of [...new Set((await host.run('/usr/bin/lsappinfo',['visibleProcessList'])).match(ASN)??[])].slice(0,limit)){
      if(!active())break;
      const app=await info(asn);
      if(app&&!ourOwn.test(app.bundleId)&&!apps.some(seen=>seen.bundleId===app.bundleId))
        apps.push({...app,asn,current:async()=>(await host.run('/usr/bin/lsappinfo',['find','bundleID='+app.bundleId])).match(ASN)?.includes(asn)===true});
    }
    return apps;
  };
  const running=async(name:string,active:()=>boolean):Promise<HandsAgentApp|undefined>=>{
    const app=handsAgentLaunchTarget(name);
    if(typeof app==='string'){
      const known=handsLaunchApps[app];
      return (await host.run('/usr/bin/lsappinfo',['find','bundleID='+known.bundleId])).match(ASN)?known:undefined;
    }
    const instance=await host.installed(app?.installedName??name,active);
    if(!instance){
      if(!active())return undefined;
      const seen=runningAppNamed(app?.installedName??name,await visible(active));
      return seen&&{name:seen.name,bundleId:seen.bundleId,current:seen.current!};
    }
    // Rules go by what the app is, not by what it was called: 「그 은행 앱」 may arrive under any name.
    const asn=(await host.run('/usr/bin/lsappinfo',['find','bundleID='+instance.bundleId])).match(ASN)?.[0],own=asn&&await info(asn);
    return {name:own&&own.bundleId===instance.bundleId?own.name:name,bundleId:instance.bundleId,current:()=>instance.current()};
  };
  return {
    running,
    apps:async(find,active)=>{
      const shown=await visible(active);
      const installed=host.installedApps?await host.installedApps(find).catch(()=>undefined):undefined;
      return {...(shown[0]?{front:shown[0].name}:{}),running:shown.map(app=>app.name),...(installed?{installed}:{})};
    },
    front:async active=>{
      // Front to back, as the windows are stacked.
      for(const asn of ((await host.run('/usr/bin/lsappinfo',['visibleProcessList'])).match(ASN)??[]).slice(0,12)){
        if(!active())return undefined;
        const app=await info(asn);
        if(app&&!ourOwn.test(app.bundleId))return app;
      }
      return undefined;
    },
    open:(name,active)=>host.open(handsAgentLaunchTarget(name)??{installedName:name},active),
    openUrl:async(url,name,active)=>{
      const site=new URL(url).hostname.replace(/^www\./,'');
      if(!name){
        if(!active())return {opened:false,notice:'핸즈 · 주소를 열기 전에 멈췄습니다.'};
        await host.run('/usr/bin/open',[url]);
        return {opened:true,notice:`핸즈 · 기본 브라우저에서 ${site} 주소를 열었습니다.`};
      }
      // The app is opened first, with every check a spoken 「열어」 has. Only then does it get the address.
      const opened=await host.open(handsAgentLaunchTarget(name)??{installedName:name},active);
      if(!opened.opened)return opened;
      const app=await running(name,active);
      if(!app||!active())return {opened:false,notice:`핸즈 · ${name}에 주소를 넘기지 못했습니다.`};
      await host.run('/usr/bin/open',['-b',app.bundleId,url]);
      return {opened:true,notice:`핸즈 · ${name}에서 ${site} 주소를 열었습니다.`};
    },
    volume:async change=>{
      const read=async()=>{
        const text=await host.run('/usr/bin/osascript',['-e','get volume settings']);
        return {level:Number(text.match(/output volume:(\d+)/)?.[1]??NaN),muted:/output muted:true/.test(text)};
      };
      const before=await read();
      if(!Number.isFinite(before.level))return '이 출력 장치는 소리를 여기서 조절할 수 없습니다.';
      const set=(words:string)=>host.run('/usr/bin/osascript',['-e','set volume '+words]);
      if(change.muted!==undefined)await set(`output muted ${change.muted}`);
      else{
        const to=signed(change.to??before.level+(change.by??0));
        await set(`output volume ${to}`);
        if(to>0&&before.muted)await set('output muted false');
      }
      const after=await read();
      return after.muted?'소리를 껐습니다.':`소리 크기는 ${before.level}에서 ${after.level}로 바뀌었습니다.`;
    },
  };
}

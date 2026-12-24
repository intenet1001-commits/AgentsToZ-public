import {PHONE_AI_INTRO,type PhoneDriver,type PhoneLine} from './delegatedPhone';

export type PhoneDemoScenario='success'|'unanswered'|'dial-unknown'|'audio-unavailable';
/** Explicit fixture. No native URL, network, microphone, provider key or actual recipient. */
export function simulatedPhoneDriver(scenario:PhoneDemoScenario='success'):PhoneDriver{
  const delay=(ms:number,signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{
    if(signal.aborted){reject(Error('cancelled'));return;}
    const abort=()=>{clearTimeout(timer);reject(Error('cancelled'));};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    signal.addEventListener('abort',abort,{once:true});
  });
  return {
    async dial(_plan,signal){
      await delay(180,signal);
      if(scenario==='dial-unknown')throw Error('fixture unknown');
      let ended=false;const listeners=new Set<()=>void>();
      const line:PhoneLine={
        async connected(signal){await delay(350,signal);return scenario!=='unanswered'&&!ended;},
        onEnded(listener){listeners.add(listener);return()=>listeners.delete(listener);},
        async giveToHuman(signal){await delay(100,signal);return !ended;},
        async end(signal){await delay(100,signal);ended=true;for(const listener of listeners)listener();return true;},
      };
      return line;
    },
    relay(_line,_purpose,signal,events){
      let stopped=false;const timers=new Set<ReturnType<typeof setTimeout>>();
      const later=(ms:number,fn:()=>void)=>{const timer=setTimeout(()=>{timers.delete(timer);if(!stopped)fn();},ms);timers.add(timer);};
      const stop=()=>{stopped=true;for(const timer of timers)clearTimeout(timer);timers.clear();};
      const ready=delay(140,signal).then(()=>{
        if(stopped||signal.aborted||scenario==='audio-unavailable')throw Error('fixture missing routes');
        events.caption({speaker:'ai',text:PHONE_AI_INTRO,final:true});
        later(500,()=>events.caption({speaker:'peer',text:'토요일 일곱 시는…',final:false}));
        later(1050,()=>events.caption({speaker:'peer',text:'토요일 저녁 7시는 두 분 자리가 있습니다.',final:true}));
      });
      return {ready,stop,steer:()=>{if(!stopped)later(230,()=>events.caption({speaker:'ai',text:'요청자가 방금 추가한 조건도 확인하겠습니다.',final:true}));}};
    },
  };
}

import {invoke} from '@tauri-apps/api/core';
import {useEffect,useState} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {routingActive,routingEnable,routingView,useRoutingReview,type EnableWrite} from './externalAiRoutingReview';
import {requestComputerUseNative} from './computerUseClient';
import {EXTERNAL_AI_PATH,EXTERNAL_AI_SERVICE_IDS,EXTERNAL_AI_SERVICES,type ExternalAiServiceId,
  type ExternalAiServiceView,type ExternalAiState,type ExternalAiView} from './external-ai/protocol';
import {readTextConsent,readVoiceConsent,readVoiceRecord,voicePreferenceStorage,writeTextConsent,writeVoiceConsent} from './voicePreferences';

type Copy=readonly [korean:string,english:string];
const unknownStatus:Copy=['확인할 수 없음','Unavailable'];
const separate:Copy=['별도 확인','Check separately'];
const serviceCopy={
  jev:{name:'Jev',description:['핸즈에서 Jev를 쓰면 방향 표현과 네 모서리 후보를 TypeSafe로 보냅니다. 연습 화면에서는 합성 도형을 보냅니다. 화면, 앱 이름, 버튼 이름, 음성 원본은 전송 대상에서 제외합니다.','Hands sends direction wording and four corner choices to TypeSafe when it uses Jev. Practice uses synthetic shapes. Screens, app names, button names, and original audio are excluded.']},
  tavily:{name:'Tavily',description:['공개 웹을 검색할 때 이 Mac에서 공개 검색어를 Tavily로 보냅니다.','This Mac sends public search terms to Tavily for web searches.']},
} as const;
const effortCopy:Copy=['자동 에포트가 켜진 워크룸과 데스크톱 앱에서는 판단하기 어려운 로컬 요청의 짧은 일부를 TypeSafe에 보냅니다. 코드 블록과 알려진 식별자를 가립니다.','When automatic effort is on, Workroom and desktop app routing sends a short portion of ambiguous local requests to TypeSafe. Code blocks and recognized identifiers are masked.'];
const serviceState:Record<ExternalAiState,Copy>={
  on:['켜짐','On'],off:['꺼짐','Off'],'paused-after-restart':['재시작 후 일시 정지','Paused after restarting'],
  'no-key':['키 미등록','No key'],'needs-consent':['동의 갱신 필요','Consent update required'],
  'all-keys-exhausted':['사용 한도 도달','Usage limit reached'],cap:['사용 한도 도달','Usage limit reached'],
  unreadable:unknownStatus,'unsupported-host':['이 기기에서 지원하지 않음','Unavailable on this device'],
  'key-unavailable':['키 확인 필요','Key unavailable'],'key-rejected':['키 인증 거절됨','Key rejected'],
  'network-override':['네트워크 설정 확인 필요','Check network settings'],'not-ready':['연결 준비 필요','Connection not ready'],
};
const providers=[['openai','OpenAI Realtime'],['gemini','Gemini Live']] as const;
type Provider=typeof providers[number][0];
type VoiceMode='audio'|'text';
type VoiceChoice={id:`${Provider}-${VoiceMode}`;provider:Provider;mode:VoiceMode;name:string};
type Selection=ExternalAiServiceId|VoiceChoice['id'];
const voiceModes=['audio','text'] as const;
const voiceModeName:Record<VoiceMode,Copy>={audio:['음성','Voice'],text:['텍스트','Text']};
const voiceConsentCopy:Record<VoiceMode,Copy>={
  audio:['이 대화의 음성, 필요한 OPS 기억·워크룸 출력을 이 제공자로 전송합니다. 원음 파일은 앱에 저장하지 않습니다. 음성 허용에는 기본적으로 텍스트 전송도 포함되며, 별도로 저장한 텍스트 설정이 우선합니다.','This sends the conversation’s audio and relevant OPS memory and Workroom output to this provider. The app does not save original audio files. Voice consent also covers text by default, and a separately saved text setting takes precedence.'],
  text:['입력한 글과 필요한 OPS 기억·워크룸 출력을 이 제공자로 전송합니다. 마이크 권한은 요청하지 않습니다.','This sends typed input and relevant OPS memory and Workroom output to this provider. It does not request microphone access.'],
};
const button='min-h-11 rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';

type EnableResult={service:ExternalAiServiceId;status?:number;body?:{view?:ExternalAiServiceView};error?:string};
type ServiceStatus={label:Copy;enable?:EnableWrite};
type Snapshot={accessibility:boolean|null;screenRecording:boolean|null;services:Record<ExternalAiServiceId,ServiceStatus>;voice:ReturnType<typeof readVoiceStatus>};
type Receipt={id:Selection;label:Copy;message:Copy};

function externalServiceStatus(result:ExternalAiView|null,service:ExternalAiServiceId):ServiceStatus {
  const view=routingView(result,service);
  if(!view||!Object.hasOwn(serviceState,view.state))return {label:unknownStatus};
  const hasKey=Array.isArray(view.keys)&&view.keys.some(key=>key?.state==='ready');
  const label:Copy=view.state==='off'&&!hasKey?['꺼짐 · 계정에서 키 연결 확인','Off · verify a key in Accounts']:serviceState[view.state];
  if(view.state==='on'&&!routingActive(view))return {label:unknownStatus};
  return {label,enable:routingEnable(view)};
}

function readVoiceStatus(){
  const store=voicePreferenceStorage();
  if(!store)return null;
  return {providers:providers.map(([id,name])=>({id,name,audio:readVoiceConsent(store,id),text:readTextConsent(store,id)})),record:readVoiceRecord(store)};
}

export function AuthorizationStatusPanel({ko,onOpenComputerUse}:{ko:boolean;onOpenComputerUse?:()=>void}){
  const t=(copy:Copy)=>copy[ko?0:1];
  const review=useRoutingReview();
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState<Selection[]>([]);
  const [approving,setApproving]=useState(false);
  const [reviewMessage,setReviewMessage]=useState<Copy|null>(null);
  const [receipt,setReceipt]=useState<Receipt[]>([]);

  useEffect(()=>{
    const controller=new AbortController();
    void Promise.resolve().then(async()=>{
      if(controller.signal.aborted)return;
      // Control's scope-status starts a screen-permission watcher. The legacy native status is a one-shot read.
      const [control,external]=await Promise.all([
        requestComputerUseNative('status').catch(()=>null),
        terminalLocalRequest(EXTERNAL_AI_PATH,{},controller.signal).catch(()=>null),
      ]);
      if(controller.signal.aborted)return;
      const accessibility=control?.success===true&&typeof control.accessibility==='boolean'?control.accessibility:null;
      const screenRecording=control?.success===true&&typeof control.screenRecording==='boolean'?control.screenRecording:null;
      setSnapshot({accessibility,screenRecording,services:{jev:externalServiceStatus(external,'jev'),tavily:externalServiceStatus(external,'tavily')},voice:readVoiceStatus()});
    });
    return ()=>controller.abort();
  },[refresh]);

  function refreshStatus(){
    setSelected([]);
    setSnapshot(null);
    setRefresh(value=>value+1);
  }

  const writes=EXTERNAL_AI_SERVICE_IDS.flatMap(service=>{
    const write=snapshot?.services[service]?.enable;
    return write&&selected.includes(service)?[write]:[];
  });
  const voiceChoices=snapshot?.voice?.providers.flatMap<VoiceChoice>(({id,name,...consent})=>voiceModes.flatMap<VoiceChoice>(mode=>consent[mode]?[]:[{
    id:`${id}-${mode}`,provider:id,mode,name,
  }]))??[];
  const selectedVoice=voiceChoices.filter(choice=>selected.includes(choice.id));
  const eligible:Selection[]=[...EXTERNAL_AI_SERVICE_IDS.filter(service=>snapshot?.services[service].enable),...voiceChoices.map(choice=>choice.id)];
  const selectedCount=writes.length+selectedVoice.length;

  function changeSelection(id:Selection,checked:boolean){
    setSelected(previous=>checked?[...previous,id]:previous.filter(value=>value!==id));
  }

  function saveSelectedVoice():Receipt[]{
    const store=voicePreferenceStorage();
    for(const {provider,mode} of selectedVoice){
      (mode==='audio'?writeVoiceConsent:writeTextConsent)(store,provider,true);
    }
    return selectedVoice.map(({id,provider,mode,name})=>{
      const saved=(mode==='audio'?readVoiceConsent:readTextConsent)(store,provider);
      return {id,label:[`${name} ${voiceModeName[mode][0]}`,`${name} ${voiceModeName[mode][1]}`],
        message:saved?['동의 저장됨','Consent saved']:['저장 결과 미확인','Consent not confirmed']};
    });
  }

  async function approveSelected(){
    if(approving||!selectedCount)return;
    setReviewMessage(null);
    setReceipt([]);
    if(!writes.length){
      setReceipt(saveSelectedVoice());
      setSelected([]);
      setSnapshot(current=>current?{...current,voice:readVoiceStatus()}:current);
      return;
    }
    setApproving(true);
    try{
      const checked=await review(writes);
      if(!checked)return;
      if(checked.changed){
        setReviewMessage(['설정을 확인할 수 없거나 변경됐습니다. 현재 상태를 확인하고 다시 선택해 주세요.','Settings changed or could not be verified. Review the current status and select again.']);
        refreshStatus();
        return;
      }
      const reply=checked.pending.length?await invoke<{results:EnableResult[]}>('external_ai_owner_enable_selected',{writes:checked.pending}):{results:[]};
      const results=Array.isArray(reply?.results)?reply.results:[];
      const externalReceipt=writes.map(({service}):Receipt=>{
        const {name}=serviceCopy[service];
        if(checked.already.includes(service))return {id:service,label:[name,name],message:['이미 켜짐','Already on']};
        const rows=results.filter(row=>row?.service===service);
        const result=rows.length===1?rows[0]:undefined;
        const message:Copy=result?.status===200&&result.body?.view?.service===service&&routingActive(result.body.view)?['변경 저장됨','Change saved']
          :result?.status&&result.status>=400&&result.status<500?['변경 거절됨','Change declined']
          :['변경 결과 미확인','Change unconfirmed'];
        return {id:service,label:[name,name],message};
      });
      if(!checked.pending.length&&selectedVoice.length){
        // The button promised a verification step. Do not silently persist a
        // mixed voice choice if every external service became active meanwhile.
        setReceipt(externalReceipt);
        setReviewMessage(['외부 서비스가 이미 켜져 있습니다. 대화 동의를 저장하려면 다시 선택해 주세요.','External services are already on. Select the conversation consents again to save them.']);
      }else if(results.length===checked.pending.length&&checked.pending.every(({service})=>results.filter(row=>row?.service===service).length===1)){
        setReceipt([...externalReceipt,...saveSelectedVoice()]);
      }else{
        setReceipt(externalReceipt);
        if(selectedVoice.length)setReviewMessage(['본인 확인 결과를 확인하지 못했습니다. 대화 동의를 다시 선택해 주세요.','The verification result could not be confirmed. Select the conversation consents again.']);
      }
      refreshStatus();
    }catch{
      setReviewMessage(['본인 확인을 완료하지 못했습니다.','Owner verification did not complete.']);
    }finally{setApproving(false);}
  }

  const confirmed:Copy=['허용','Allowed'],denied:Copy=['허용 안 됨','Not allowed'];
  const granted=(value:boolean|null)=>t(value===null?unknownStatus:value?confirmed:denied);
  const rowClass='flex flex-wrap justify-between gap-x-3 gap-y-1 border-b border-[var(--line)] py-2 text-sm';
  return <section className="space-y-5" data-testid="authorization-status">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t(['이 Mac의 권한과 동의','Permissions and consent on this Mac'])}</h3>
      <button type="button" className={button} disabled={!snapshot||approving} onClick={refreshStatus}>{t(['상태 새로고침','Refresh status'])}</button>
    </div>
    {!snapshot&&<p role="status">{t(['현재 설정 확인 중…','Checking current settings…'])}</p>}
    <section aria-label="AgentsToZ Control">
      <h4 className="font-semibold">AgentsToZ Control</h4>
      <dl>
        <div className={rowClass}><dt>{t(['macOS 손쉬운 사용','macOS Accessibility'])}</dt><dd>{snapshot?granted(snapshot.accessibility):'…'}</dd></div>
        <div className={rowClass}><dt>{t(['macOS 화면 기록','macOS Screen Recording'])}</dt><dd>{snapshot?snapshot.screenRecording===null?t(separate):granted(snapshot.screenRecording):'…'}</dd></div>
        <div className={rowClass}><dt>{t(['이 Mac에서 허용한 제어 범위','Allowed control scope on this Mac'])}</dt><dd>{t(separate)}</dd></div>
        <div className={rowClass}><dt>{t(['다른 기기의 제어 승인','Remote device authorization'])}</dt><dd>{t(separate)}</dd></div>
      </dl>
      <p className="mt-2 text-xs leading-5 text-[var(--ink-3)]">{t(['제어 범위와 원격 승인은 컴퓨터 유즈에서, 화면 기록 권한은 macOS 시스템 설정에서 확인하세요.','Check scope and remote authorization in Computer Use, and Screen Recording in macOS System Settings.'])}</p>
      {onOpenComputerUse&&<button type="button" className={`${button} mt-2`} onClick={onOpenComputerUse}>{t(['컴퓨터 유즈 열기','Open Computer Use'])}</button>}
    </section>
    <fieldset className="space-y-3">
      <legend className="font-semibold">{t(['외부 서비스','External services'])}</legend>
      {EXTERNAL_AI_SERVICE_IDS.some(service=>snapshot?.services[service].enable)&&<p className="text-sm leading-5">
        {t(['선택한 외부 서비스는 한 번에 본인 확인을 합니다. 재시작 후에는 기존 동의를 유지하고 이 Mac에서 한 번 확인해 다시 켭니다.',
          'Verify once for the selected services. After a restart, consent stays saved. Verify once on this Mac to resume.'])}
      </p>}
      {EXTERNAL_AI_SERVICE_IDS.map(service=>{
        const {name,description}=serviceCopy[service];
        const status=snapshot?.services[service];
        const id=`authorization-external-${service}`;
        return <div key={service} className="space-y-2 rounded-lg border border-[var(--line)] p-3">
          <div className="flex flex-wrap justify-between gap-2 text-sm"><h4 className="font-semibold">{name}</h4><span data-testid={id}>{status?t(status.label):'…'}</span></div>
          <div id={`${id}-description`} className="space-y-2 text-sm leading-5">
            <p>{t(description)}</p>
            {service==='jev'&&EXTERNAL_AI_SERVICES.jev.consentVersion>=4&&<p>{t(effortCopy)}</p>}
          </div>
          {status?.enable&&<label className="flex items-start gap-2 text-sm">
            <input type="checkbox" aria-describedby={`${id}-description`} disabled={approving} checked={selected.includes(service)}
              onChange={event=>changeSelection(service,event.currentTarget.checked)}/>
            {t(status.enable.operation==='arm'?[`${name} 다시 켜기 · 기존 동의 유지`,`Resume ${name} with existing consent`]
              :[`${name} 전송에 동의하고 켜기`,`Agree to data transfer and enable ${name}`])}
          </label>}
        </div>;
      })}
    </fieldset>
    <section aria-labelledby="authorization-conversation-title" className="space-y-3">
      <h4 id="authorization-conversation-title" className="font-semibold">{t(['아젠투지 호출','AgentsToZ Call'])}</h4>
      {snapshot?.voice?<>
        <dl>{snapshot.voice.providers.map(({name,audio,text})=><div key={name} className={rowClass}>
          <dt>{name}</dt><dd>{t(['음성','Voice'])} {granted(audio)} · {t(['텍스트','Text'])} {granted(text)}</dd>
        </div>)}
        <div className={rowClass}><dt>{t(['음성 세션 기록 저장 설정','Voice session history setting'])}</dt><dd>{t(snapshot.voice.record?['켜짐','On']:['꺼짐','Off'])}</dd></div></dl>
      </>:<p className="mt-2 text-sm">{snapshot?t(unknownStatus):'…'}</p>}
      {voiceChoices.map(({id,name,mode})=><div key={id} className="space-y-2 rounded-lg border border-[var(--line)] p-3">
        <p id={`authorization-${id}-description`} className="text-sm leading-5">{t(voiceConsentCopy[mode])}</p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" aria-describedby={`authorization-${id}-description`} disabled={approving} checked={selected.includes(id)}
            onChange={event=>changeSelection(id,event.currentTarget.checked)}/>
          {t([`${name} ${voiceModeName[mode][0]} 전송에 동의`, `Agree to ${name} ${mode==='audio'?'voice':'text'} transfer`])}
        </label>
      </div>)}
    </section>
    <div className="flex flex-wrap gap-2">
      {eligible.length>1&&<button type="button" className={button} disabled={approving||selectedCount===eligible.length} onClick={()=>setSelected(eligible)}>
        {t(['허용 가능한 기능 모두 선택','Select all available permissions'])}
      </button>}
      <button type="button" className={button} data-testid="authorization-apply" disabled={approving||!selectedCount} onClick={()=>void approveSelected()}>
        {t(approving?['본인 확인 중…','Verifying owner…']:writes.length?['본인 확인 후 선택한 기능 적용','Verify and apply selected permissions']:['선택한 기능 적용','Apply selected permissions'])}
      </button>
    </div>
    {reviewMessage&&<p role="status" className="text-sm">{t(reviewMessage)}</p>}
    {!!receipt.length&&<div role="status"><ul className="space-y-1 text-sm">{receipt.map(({id,label,message})=><li key={id}>{t(label)} · {t(message)}</li>)}</ul></div>}
  </section>;
}

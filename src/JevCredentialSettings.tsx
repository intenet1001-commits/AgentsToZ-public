import {invoke} from '@tauri-apps/api/core';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {terminalLocalRequest} from './aiTerminalClient';
import {routingEnable,routingView,useRoutingReview} from './externalAiRoutingReview';
import {EXTERNAL_AI_MESSAGES,EXTERNAL_AI_PATH,EXTERNAL_AI_SERVICES,type ExternalAiErrorCode,type ExternalAiServiceView,type ExternalAiView} from './external-ai/protocol';

type WriteResult={
  status:number;
  body:{view?:ExternalAiServiceView;code?:ExternalAiErrorCode;checkResult?:'ready'|'rejected'|'unknown'};
};
const button='rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';

export function JevCredentialSettings({ko,visible=true}:{ko:boolean;visible?:boolean}) {
  const review=useRoutingReview(visible);
  const field=useRef<HTMLInputElement>(null);
  const writing=useRef(false);
  const [view,setView]=useState<ExternalAiServiceView>();
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [readAgain,setReadAgain]=useState(0);

  useEffect(()=>{if(!visible)setNotice('');},[visible]);
  useEffect(()=>{
    if(!visible)return;
    const controller=new AbortController();
    const read=async()=>{
      try{
        const result:ExternalAiView=await terminalLocalRequest(EXTERNAL_AI_PATH,{service:'jev',operation:'view'},controller.signal);
        if(!controller.signal.aborted)setView(routingView(result,'jev'));
      }catch{
        if(!controller.signal.aborted)setView(undefined);
      }
    };
    void read();
    return ()=>controller.abort();
  },[readAgain,visible]);

  async function write(operation:'add-key'|'remove-key'|'check'|'on'|'arm'|'off',args:Record<string,string|number>={}) {
    if(writing.current)return;
    writing.current=true;
    setBusy(true);
    setNotice('');
    try{
      if(operation==='off'){
        const disabled:ExternalAiServiceView=await terminalLocalRequest(EXTERNAL_AI_PATH,{service:'jev',operation:'off',source:'card'});
        setView(disabled);
        setNotice(ko?'Jev 라우팅을 껐습니다.':'Jev routing is off.');
        return;
      }
      if(operation==='on'||operation==='arm'){
        const change=routingEnable(view,true);
        if(!change||change.operation!==operation)return;
        const checked=await review([change],true);
        if(!checked)return;
        if(!checked.pending.length){
          setNotice(checked.changed?(ko?'현재 설정을 다시 확인해 주세요.':'Review the current settings.')
            :(ko?'이미 켜져 있어 본인 확인을 생략했습니다.':'Already on. No further verification is needed.'));
          setReadAgain(n=>n+1);
          return;
        }
        args=change.args;
      }
      const command=operation==='check'?'external_ai_ui_write':'external_ai_owner_write';
      const {status,body}=await invoke<WriteResult>(command,{write:{service:'jev',operation,args}});
      if(status!==200||!body.view){
        setNotice(ko&&body.code&&Object.hasOwn(EXTERNAL_AI_MESSAGES,body.code)
          ?EXTERNAL_AI_MESSAGES[body.code]
          :ko?'작업 결과를 확인하지 못했습니다. 저장 상태를 다시 읽었습니다.':'Could not confirm the operation. The saved status was refreshed.');
        setReadAgain(n=>n+1);
        return;
      }
      setView(body.view);
      if(operation==='add-key')setNotice(ko?'이 Mac의 키체인에 저장했습니다. 연결 확인을 눌러 검사하세요.':'Saved to this Mac’s Keychain. Check the connection to verify it.');
      if(operation==='remove-key')setNotice(ko?'이 Mac에서 키를 제거했습니다.':'Removed the key from this Mac.');
      if(operation==='on'||operation==='arm')setNotice(body.view.state==='on'
        ?(ko?'Jev 라우팅을 켰습니다.':'Jev routing is on.')
        :(ko?'Jev 라우팅을 대기 상태로 두었습니다.':'Jev routing is on standby.'));
      if(operation==='check')setNotice(body.checkResult==='ready'?(ko?'Jev API 연결 확인 완료':'Jev API connection verified')
        :body.checkResult==='rejected'?(ko?'TypeSafe가 인증을 거절했습니다. 콘솔에서 키를 확인하세요.':'TypeSafe rejected authentication. Check the key in its console.')
        :(ko?'이번 연결을 확인하지 못했습니다. 잠시 후 다시 확인하세요.':'This check could not confirm the connection. Try again shortly.'));
    }catch{
      setNotice(ko?'인증을 마치지 못했거나 결과를 받지 못했습니다. 저장 상태를 다시 읽었습니다.':'Authentication did not finish or the result was unavailable. The saved status was refreshed.');
      setReadAgain(n=>n+1);
    }finally{
      writing.current=false;
      setBusy(false);
    }
  }

  function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(!field.current||!view?.revision||writing.current)return;
    const key=field.current.value.trim();
    field.current.value='';
    if(!EXTERNAL_AI_SERVICES.jev.keyShape.test(key)){
      setNotice(ko?'TypeSafe 콘솔에서 발급한 키를 확인한 뒤 다시 입력하세요.':'Check the key in the TypeSafe console and enter it again.');
      field.current.focus();
      return;
    }
    void write('add-key',{key,label:'Jev',expectedRevision:view.revision});
  }

  const enable=routingEnable(view,true);
  const saved=view?.keys[0];
  const available=view?.credentialSetupAvailable===true&&view.ownerProof==='available'&&!!view.revision;
  return <section className="mt-5 space-y-3 border-t border-[var(--line)] pt-5" aria-label="Jev">
    <h3 className="font-semibold">{ko?'Jev API 연결':'Jev API connection'}</h3>
    <p className="text-sm">{ko?'호출 한도는 TypeSafe 서비스 기준을 따릅니다. 사용량에 따라 비용이 발생할 수 있습니다.':'TypeSafe sets the request limits. Usage charges may apply.'}</p>
    <p className="text-sm">{ko?'키는 이 Mac의 키체인에 저장됩니다. 연결 확인을 누르면 예시 문장으로 TypeSafe에 짧은 요청을 한 번 보냅니다.':'The key stays in this Mac’s Keychain. A connection check sends one short sample request to TypeSafe.'}</p>
    {!available&&<button className={button} type="button" onClick={()=>setReadAgain(n=>n+1)}>{ko?'저장 준비 다시 확인':'Refresh key setup status'}</button>}
    {available&&(!saved?<form className="flex flex-wrap items-end gap-2" onSubmit={save}>
      <label className="flex flex-col gap-1 text-sm">Jev API key
        <input ref={field} type="password" autoComplete="off" spellCheck={false} minLength={20} maxLength={512} required disabled={busy}
          className="rounded-lg border border-[var(--line)] bg-[var(--bg-input)] px-3 py-2"/>
      </label>
      <button className={button} type="submit" disabled={busy}>{ko?'키 저장':'Save key'}</button>
    </form>:<div className="flex flex-wrap gap-2">
      <p className="w-full text-sm">{saved.state==='ready'?(ko?'연결 확인됨':'Connection verified')
        :(ko?'키 저장됨 · 연결 확인 필요':'Key saved · connection check needed')}</p>
      <button className={button} type="button" disabled={busy} onClick={()=>void write('check',{keyId:saved.keyId})}>{ko?'연결 확인':'Check connection'}</button>
      <button className={button} type="button" disabled={busy} onClick={()=>void write('remove-key',{keyId:saved.keyId,expectedRevision:view!.revision!})}>{ko?'이 Mac에서 키 제거':'Remove key from this Mac'}</button>
    </div>)}
    {available&&view?.available&&saved&&<div className="space-y-2">
      <p className="text-sm">{ko?'핸즈는 정확한 버튼 이름과 지원하는 위치 표현을 이 Mac에서 판단합니다. “핸즈, 제브로”라고 시작하면 방향 표현과 네 모서리 후보만 TypeSafe에 보냅니다. 연습 화면에서는 합성 도형을 보냅니다.'
        :'Hands resolves exact labels and supported directions on this Mac. Start with “핸즈, Jev로” to send only the direction and four corner choices to TypeSafe. Practice uses synthetic shapes.'}</p>
      <p className="text-sm">{ko?'자동 에포트가 켜진 워크룸과 데스크톱 앱에서 판단하기 어려운 로컬 요청의 짧은 일부를 TypeSafe에 보냅니다. 코드 블록과 알려진 식별자는 가립니다. 응답이 늦거나 확신이 낮으면 앱의 규칙으로 이어갑니다.'
        :'With automatic effort enabled, Workroom and desktop app routing sends a short portion of ambiguous local requests to TypeSafe. Code blocks and recognized identifiers are masked. The app uses its local rules when a decision is late or uncertain.'}</p>
      {view.mode==='on'&&<button className={button} type="button" disabled={busy} onClick={()=>void write('off')}>{ko?'Jev 라우팅 끄기':'Turn off Jev routing'}</button>}
      {enable&&<button className={button} type="button" disabled={busy} onClick={()=>void write(enable.operation)}>
        {enable.operation==='arm'?(ko?'Jev 라우팅 다시 켜기':'Resume Jev routing'):(ko?'Jev 라우팅 켜기':'Turn on Jev routing')}
      </button>}
      {view.mode==='on'&&<p role="status" className="text-sm">{view.state==='on'
        ?(ko?`Jev 라우팅 켜짐 · 오늘 ${view.today.calls}회 호출`:`Jev routing is on · ${view.today.calls} calls today`)
        :view.state==='paused-after-restart'?(ko?'재시작 후 일시 정지 · 기존 동의는 유지됩니다. 다시 켜려면 이 Mac에서 본인 확인을 한 번 하세요.':'Paused after restarting. Your consent is saved. Verify once on this Mac to resume.')
        :view.state==='needs-consent'?(ko?'전송 항목이 바뀌어 동의를 갱신해야 합니다.':'Review the updated data transfer terms to continue.')
        :(ko?'Jev 라우팅 대기 중':'Jev routing is on standby.')}</p>}
    </div>}
    <p role="status" className="text-sm">{busy?(ko?'처리 중…':'Working…'):notice||(!view?(ko?'이 앱의 보안 연결을 확인하는 중입니다.':'Checking the app’s secure connection.')
      :!available?(ko?'키 입력칸은 설치된 AgentsToZ 앱의 보안 연결이 준비되면 나타납니다. 「저장 준비 다시 확인」으로도 안 보이면 앱을 다시 여세요.'
        :'The key field appears once the installed AgentsToZ app’s secure link is ready. If refreshing does not show it, reopen the app.'):null)}</p>
  </section>;
}

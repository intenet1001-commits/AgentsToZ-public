import {useLayoutEffect,useRef,useState} from 'react';
import {OPS_STATE_LABELS,type OpsRequestState} from '../opsRequestProtocol';
import {OPS_VOICE_RECOVERY_AMBIGUOUS} from '../opsSentLedgerModel';
import type {Lang} from '../i18n';
import type {VoiceTransport} from '../voiceSessionClient';
import type {VoiceOpsReceipt} from '../voiceSessionProtocol';

type ReceiptView={kind:'closed'|'loading'|'error'|'empty'|'ambiguous'}|{kind:'receipt';receipt:VoiceOpsReceipt};

const EN_STATE_LABELS:Record<OpsRequestState,string>={
  queued:'Queued',starting:'Starting',running:'In progress','needs-attention':'Needs attention',
  completed:'Completed',failed:'Failed',unknown:'Outcome unconfirmed',
};

export function DockVoiceOpsReceipt({transport,requestId,lang}:{transport:VoiceTransport;requestId?:string;lang:Lang}){
  const [view,setView]=useState<ReceiptView>({kind:'closed'});
  const generation=useRef(0),busy=useRef(false);
  const recovered=useRef<string|null>(null);
  const english=lang==='en';
  useLayoutEffect(()=>{
    busy.current=false;
    recovered.current=null;
    setView({kind:'closed'});
    return()=>{generation.current++;};
  },[transport,requestId]);
  const close=()=>{generation.current++;busy.current=false;setView({kind:'closed'});};
  const read=async()=>{
    if(busy.current)return;
    const current=++generation.current;
    busy.current=true;
    setView({kind:'loading'});
    try{
      const originalId=requestId??recovered.current??await transport.ownedOpsReceipt?.recover();
      if(generation.current!==current)return;
      if(!originalId){setView({kind:'empty'});return;}
      if(!requestId)recovered.current=originalId;
      const {opsReceipt}=await transport({action:'ops.receipt',requestId:crypto.randomUUID(),originalOpsRequestId:originalId});
      if(opsReceipt?.requestId!==originalId)throw Error('Wrong OPS receipt');
      if(generation.current===current)setView({kind:'receipt',receipt:opsReceipt});
    }catch(error){
      if(generation.current===current)setView({kind:!requestId&&error instanceof Error&&error.message===OPS_VOICE_RECOVERY_AMBIGUOUS?'ambiguous':'error'});
    }finally{
      if(generation.current===current)busy.current=false;
    }
  };
  const title=requestId
    ?english?'Check original request':'원래 요청 확인'
    :english?'Check last voice request':'마지막 음성 요청 확인';
  const receipt=view.kind==='receipt'?view.receipt:null;
  return <section className="az-voice-dock__ops-receipt" aria-label={title} data-testid="voice-dock-ops-receipt">
    <div>
      <button type="button" onClick={()=>void read()} disabled={view.kind==='loading'} data-testid={requestId?'voice-dock-ops-receipt-read':'voice-dock-ops-receipt-recover'}>{title}</button>
      {view.kind!=='closed'&&<button type="button" onClick={close} data-testid="voice-dock-ops-receipt-close">{english?'Close':'닫기'}</button>}
    </div>
    {view.kind!=='closed'&&<div className="az-voice-dock__ops-receipt-status" role="status" aria-live="polite">
      {view.kind==='loading'&&(english?'Checking the request…':'원래 요청을 확인하는 중…')}
      {view.kind==='empty'&&(english?'No voice requests from this paired device are available.':'이 기기에서 보낸 최근 음성 요청이 없습니다.')}
      {(view.kind==='ambiguous'||view.kind==='error')&&<>
        {view.kind==='ambiguous'?(english?'These requests were recorded at the same time. Their order is unknown.':OPS_VOICE_RECOVERY_AMBIGUOUS):english?'Could not check this request. Check the connection or access and try again.':'요청을 확인하지 못했습니다. 연결과 권한을 확인한 뒤 다시 조회해 주세요.'}
        {!requestId&&<p>{english?'On the connected Mac, open the receiving device’s room in AgentsToZ Conversations. Expand Details to check the original request ID.':'연결한 Mac의 「아젠투지 대화」에서 상대 기기 방을 열고 「자세히」에서 원래 요청 ID를 확인하세요.'}</p>}
      </>}
      {receipt&&<>
        <strong>{(english?EN_STATE_LABELS:OPS_STATE_LABELS)[receipt.state]}</strong>
        {receipt.message&&<p>{receipt.message}</p>}
        {receipt.result&&<p>{receipt.result}</p>}
        {receipt.evidence&&<p>{english?'Evidence':'근거'} · {receipt.evidence}</p>}
      </>}
    </div>}
  </section>;
}

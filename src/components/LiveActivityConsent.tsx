import {useEffect,useState} from 'react';

interface LiveActivitySettings {
  enabled:boolean;
  configured:boolean;
  lastDelivery:string|null;
}

export function LiveActivityConsent({read,change,storageKey}:{
  read():LiveActivitySettings|Promise<LiveActivitySettings>;
  change(enabled:boolean):Promise<LiveActivitySettings>;
  storageKey?:string;
}){
  const [settings,setSettings]=useState<LiveActivitySettings|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    let mounted=true;
    const refresh=async()=>{
      try{const value=await read();if(mounted){setSettings(value);setError('');}}
      catch{if(mounted)setError('라이브 동작 보고 설정을 확인하지 못했습니다.');}
    };
    const sync=(event:StorageEvent)=>{if(event.key===null||event.key===storageKey)void refresh();};
    void refresh();
    if(storageKey)window.addEventListener('storage',sync);
    return ()=>{mounted=false;if(storageKey)window.removeEventListener('storage',sync);};
  },[read,storageKey]);
  async function toggle(){
    if(!settings||busy)return;
    setBusy(true);setError('');
    try{setSettings(await change(!settings.enabled));}
    catch{setError('라이브 동작 보고 설정을 저장하지 못했습니다.');}
    finally{setBusy(false);}
  }
  return <section aria-label="라이브 동작 보고" className="rounded-lg border border-[var(--line)] p-3 text-xs space-y-2">
    <h3 className="font-semibold">라이브 동작 보고</h3>
    <p>켜면 호출 시작, 지시 접수, 실행과 완료 확인 상태, 앱 빌드를 개발자에게 보냅니다. 대화 내용과 프로젝트 이름은 포함하지 않습니다.</p>
    {settings&&<>
      <button type="button" data-testid="live-activity-consent" aria-pressed={settings.enabled}
        className="rounded-md border border-[var(--line)] px-3 py-2 disabled:opacity-50"
        disabled={busy||(!settings.configured&&!settings.enabled)} onClick={()=>void toggle()}>
        {settings.enabled?'동작 보고 끄기':'동의하고 동작 보고 켜기'}
      </button>
      <p role="status">{settings.enabled?'동작 보고 켜짐':'동작 보고 꺼짐'}
        {settings.enabled&&settings.lastDelivery==='sent'&&' · 최근 동작 보고 전송됨'}
        {!settings.configured&&' · 개발자 수신함 연결 필요'}</p>
    </>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}

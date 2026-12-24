import React,{useEffect,useId,useRef,useState} from 'react';
import {recordPhoneVoice} from '../delegatedPhoneRecording';
import {PHONE_CONSENT_KO,PHONE_CLOUD_PROJECT_ID_HELP,validPhoneCloudProjectId} from '../delegatedPhonePilotProtocol';

export function DockDelegatedPhoneVoice({registered,request,onChange}:{registered:boolean;
  request(body:Record<string,unknown>):Promise<any>;onChange():void}) {
  const [project,setProject]=useState('');
  const [recordings,setRecordings]=useState<{consent?:string;reference?:string}>({});
  const [recording,setRecording]=useState<'consent'|'reference'>();
  const [preview,setPreview]=useState<{id:string;wav:string}>();
  const [heard,setHeard]=useState(false);
  const [previewUrl,setPreviewUrl]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [access,setAccess]=useState('');
  const stop=useRef<AbortController|undefined>(undefined),lifetime=useRef<AbortController|undefined>(undefined);
  const locked=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();lifetime.current=controller;
    return()=>controller.abort();
  },[]);

  useEffect(()=>{
    if(!preview)return;
    const binary=atob(preview.wav);
    const bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
    const url=URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));setPreviewUrl(url);
    return()=>URL.revokeObjectURL(url);
  },[preview]);

  const record=(kind:'consent'|'reference')=>{
    const life=lifetime.current;
    if(!life||locked.current)return;
    const controller=stop.current=new AbortController();
    locked.current=true;setRecording(kind);setError('');
    setRecordings(previous=>({...previous,[kind]:undefined}));
    void recordPhoneVoice(controller.signal,life.signal).then(wav=>{
      if(!life.signal.aborted)setRecordings(previous=>({...previous,[kind]:wav}));
    }).catch(e=>{if(!life.signal.aborted)setError(e instanceof Error?e.message:'마이크 접근을 확인하세요.');})
      .finally(()=>{locked.current=false;stop.current=undefined;if(!life.signal.aborted)setRecording(undefined);});
  };
  const run=(action:string,fields:Record<string,unknown>={})=>{
    const life=lifetime.current;
    if(!life||locked.current)return;
    locked.current=true;setBusy(true);setError('');
    void request({action,...fields}).then(result=>{
      if(life.signal.aborted)return;
      if(action==='clone.workspace-project'){
        if(typeof result.projectId==='string'&&validPhoneCloudProjectId(result.projectId)){setProject(result.projectId);setAccess('');}
        else setError('계정 설정에 저장된 Google Workspace 프로젝트 ID가 없습니다.');
      }else if(action==='clone.check'){
        if(result.reachable)setAccess('음성 복제 API가 응답했습니다. 실제 합성 결과는 녹음을 보낸 뒤 확인할 수 있습니다.');
      }else if(action==='clone.prepare'){
        setPreview(result);setHeard(false);setRecordings({});
      }else{
        setPreview(undefined);setHeard(false);onChange();
      }
    }).catch(e=>{if(!life.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{locked.current=false;if(!life.signal.aborted)setBusy(false);});
  };
  const projectHelpId=useId(), requirementsId=useId();
  const projectId=project.trim();
  const validProject=validPhoneCloudProjectId(projectId);
  const missing=[
    ...(!validProject?['Google Cloud 프로젝트 ID']:[]),
    ...(!recordings.consent?['동의 문장 녹음']:[]),
    ...(!recordings.reference?['내 목소리 녹음']:[]),
  ];
  return <fieldset className="az-delegated-phone__voice">
    <legend>내 목소리 등록</legend>
    <p>동의와 목소리를 각각 최대 10초 녹음합니다. 합성 요청을 누르면 두 녹음을 Google Cloud에 전송합니다.</p>
    {registered&&<p role="status">내 목소리가 등록되어 있습니다.</p>}
    {preview?<div>
      <audio controls src={previewUrl||undefined} onEnded={()=>setHeard(true)} aria-label="내 합성 음성 미리 듣기"/>
      <button type="button" disabled={!heard||busy} onClick={()=>run('clone.approve',{id:preview.id})}>이 목소리 등록</button>{' '}
      <button type="button" disabled={busy} onClick={()=>run('clone.discard')}>미리듣기 취소</button>
    </div>:<>
      <label>Google Cloud 프로젝트 ID<input value={project} maxLength={30} placeholder="my-project-123"
        autoCapitalize="none" spellCheck={false} aria-describedby={projectHelpId}
        aria-invalid={!!projectId&&!validProject} onChange={e=>{setProject(e.target.value);setAccess('');setError('');}}/></label>
      <p id={projectHelpId}>{PHONE_CLOUD_PROJECT_ID_HELP}</p>
      <button type="button" disabled={busy||!!recording} onClick={()=>run('clone.workspace-project')}>계정 설정에서 프로젝트 ID 가져오기</button>
      {' '}<button type="button" disabled={!validProject||busy||!!recording}
        onClick={()=>{setAccess('');run('clone.check',{project:projectId});}}>음성 복제 API 확인</button>
      {access&&<p role="status">{access}</p>}
      <p>{PHONE_CONSENT_KO}</p>
      <button type="button" disabled={!!recording||busy} onClick={()=>record('consent')}>동의 문장 녹음{recordings.consent?' 완료':''}</button>
      <p>평소 통화하듯 짧은 문장을 말해 주세요.</p>
      <button type="button" disabled={!!recording||busy} onClick={()=>record('reference')}>내 목소리 녹음{recordings.reference?' 완료':''}</button>
      {recording&&<button type="button" onClick={()=>stop.current?.abort()}>녹음 끝내기</button>}
      <p id={requirementsId} role="status">{recording?'녹음 중…':missing.length?'남은 항목 · '+missing.join(', '):''}</p>
      <p><button type="button" aria-describedby={requirementsId} disabled={!!missing.length||!!recording||busy}
        onClick={()=>run('clone.prepare',{project:projectId,consent:recordings.consent,reference:recordings.reference})}>Google에 보내고 합성 음성 듣기</button></p>
      {registered&&<button type="button" disabled={busy||!!recording} onClick={()=>run('clone.delete')}>이 Mac에서 내 목소리 삭제</button>}
    </>}
    {busy&&<p role="status">내 목소리 처리 중…</p>}
    {error&&<p role="alert">{error}</p>}
  </fieldset>;
}

import {useRef, useState} from 'react';

export function browserProjectMemoryPrompt(notes: string) {
  return '이 프로젝트의 remember-session 절차로 사용자가 아래에 적은 웹 작업 결과와 반복할 절차를 프로젝트 장기기억에서 검토해 저장하세요. '
    + '작업 결과와 확인한 근거만 남기세요. 로그인 정보, 쿠키, 페이지 원문과 다른 프로젝트 정보는 제외하세요. '
    + '같은 교훈이 있으면 기존 항목을 확인하고 중복 저장하지 마세요. 기억을 찾을 위치와 로컬 저장·백업 결과를 알려 주세요.\n\n'
    + '사용자가 검토한 웹 작업 메모\n' + notes.trim();
}

export function BrowserProjectMemoryDraft({projects, initialProjectId, onDraft}: {
  projects: readonly {targetId:string;label:string}[];
  initialProjectId?: string;
  onDraft: (projectId:string,title:string,prompt:string)=>void|Promise<void>;
}) {
  const [target,setTarget] = useState<string>();
  const [notes,setNotes] = useState('');
  const [ready,setReady] = useState(false);
  const [sending,setSending] = useState(false);
  const [error,setError] = useState('');
  const active=useRef(false);
  const project=projects.find(project=>project.targetId===(target??initialProjectId));
  return <details className="browser-hub-note">
    <summary>웹 작업을 프로젝트에 기억하기</summary>
    <form className="browser-hub-field" onSubmit={async event=>{
      event.preventDefault();
      if(active.current||!project||!notes.trim())return;
      active.current=true;
      setSending(true);
      setError('');
      try{
        await onDraft(project.targetId,`${project.label} · 기억 저장 검토`,browserProjectMemoryPrompt(notes));
        setReady(true);
      }catch(error){
        setError(error instanceof Error?error.message:'워크룸 초안을 열지 못했습니다.');
      }finally{active.current=false;setSending(false);}
    }}>
      <label>저장할 프로젝트
        <select aria-label="저장할 프로젝트" required disabled={sending} value={project?.targetId??''} onChange={event=>{setTarget(event.target.value);setReady(false);}}>
          <option value="">프로젝트 선택</option>
          {projects.map(project=><option key={project.targetId} value={project.targetId}>{project.label}</option>)}
        </select>
      </label>
      <label>남길 결과와 절차<textarea aria-label="남길 결과와 절차" required disabled={sending} value={notes} maxLength={3000} onChange={event=>{
        if(target===undefined&&project)setTarget(project.targetId);
        setNotes(event.target.value);
        setReady(false);
      }}/></label>
      <button type="submit" className="wb-control-btn" disabled={!project||!notes.trim()||ready||sending}>워크룸에 저장 초안 열기</button>
      {error&&<p role="alert">{error}</p>}
      {ready&&<p role="status">초안을 열었습니다. 워크룸에서 저장할 내용을 확인해 주세요.</p>}
    </form>
  </details>;
}

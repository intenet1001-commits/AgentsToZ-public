import {showAgentstozMain} from './agentstozBrowserWindow';

const channelName = 'agentstoz:browser-memory-draft';
type Draft = {id:string;projectId:string;title:string;prompt:string};

export function normalizeBrowserMemoryDraft(value: unknown): Draft | null {
  if (!value || typeof value!=='object') return null;
  const {id, projectId, title, prompt}=value as Partial<Draft>;
  if (typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||
    typeof projectId!=='string'||!/^[a-zA-Z0-9_-]{8,128}$/.test(projectId)||
    typeof title!=='string'||title.length<1||title.length>240||
    typeof prompt!=='string'||prompt.length<1||prompt.length>3600||/[\x00-\x08\x0b-\x1f\x7f]/.test(prompt)) return null;
  return {id,projectId,title,prompt};
}

export async function openBrowserMemoryDraft(projectId:string,title:string,prompt:string) {
  if (typeof BroadcastChannel==='undefined') throw Error('이 창에서 앱의 워크룸으로 초안을 넘길 수 없습니다.');
  const request={id:crypto.randomUUID(),projectId,title,prompt};
  if (!normalizeBrowserMemoryDraft(request)) throw Error('프로젝트와 저장할 메모의 범위를 확인해 주세요.');
  await showAgentstozMain('terminal');
  const channel=new BroadcastChannel(channelName);
  try {
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('워크룸 초안 접수를 확인하지 못했습니다. 작성한 메모는 보존했습니다.')),2500);
      channel.onmessage=event=>{
        if(event.data?.receipt!==request.id)return;
        clearTimeout(timer);
        if(event.data.accepted===true)resolve();
        else reject(Error('앱에서 이 프로젝트의 등록 상태를 확인해 주세요.'));
      };
      channel.postMessage(request);
    });
  } finally {channel.close();}
}

export function listenBrowserMemoryDraft(open:(draft:Draft)=>boolean):()=>void {
  if (typeof BroadcastChannel==='undefined')return ()=>{};
  const channel=new BroadcastChannel(channelName);
  channel.onmessage=event=>{
    const draft=normalizeBrowserMemoryDraft(event.data);
    if(!draft)return;
    channel.postMessage({receipt:draft.id,accepted:open(draft)});
  };
  return ()=>channel.close();
}

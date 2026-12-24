import React from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteWorkroomFilesEntry,RemoteWorkroomFilesPanel} from '../../../src/RemoteWorkroomFilesPanel';
import {MOBILE_FILES_PERMISSION} from '../../../src/mobileWorkroomFilesProtocol';
import type {MobileWorkspaceRequest,MobileWorkspaceResult} from '../../../src/mobileWorkspaceProtocol';
const requests:MobileWorkspaceRequest[]=[];
// What the entry told its holder about its dialog (onOpenChange), in order.
const openChanges:boolean[]=[];
Object.assign(window,{requests,openChanges});
const search=new URLSearchParams(location.search);
// 「변경 보기」 (2026-12-07): a single-hunk diff as the Mac sends it (src/mobileWorkroomFilesHost.ts), whole or cut.
const DIFF='@@ -1,4 +1,5 @@\n export const a = 1;\n-export const name = "old";\n+export const name = "new";\n+export const more = true;\n+// --- not a header\n export const z = 0;';
const transport=async(request:MobileWorkspaceRequest):Promise<MobileWorkspaceResult>=>{
  requests.push(request);
  const action=request.workspace.action;
  if(search.has('old'))throw Error('모바일 작업 요청 형식이 올바르지 않습니다.');
  if(search.has('denied'))throw Error(MOBILE_FILES_PERMISSION);
  if(action==='identity.read')return {kind:'workspace',action,identity:{kind:'project',value:'registered-project-2'}};
  const row={id:'1'.repeat(64),label:'src/app.ts',staged:'modified' as const,worktree:'modified' as const};
  if(search.has('entry')){
    // The Mac narrows a list by the query (src/mobileWorkroomFilesHost.ts): here, by the label.
    const query=request.workspace.query??'';
    const entries=[row,{...row,id:'2'.repeat(64),label:'src/b.ts',staged:'unchanged' as const}].filter(entry=>entry.label.includes(query));
    if(action.endsWith('.list'))return {kind:'workspace',action,files:{entries,more:search.has('more')}};
    const state=search.has('withheld')?'withheld' as const:'ready' as const;
    return {kind:'workspace',action,files:{content:{label:row.label,state,text:state==='ready'?DIFF:'',truncated:search.has('cut')}}};
  }
  return {kind:'workspace',action,files:action.endsWith('.list')?{entries:[row],more:false}:{content:{label:row.label,state:'ready',text:'<script>window.injected=true</script>',truncated:false}}};
};
createRoot(document.getElementById('root')!).render(search.has('entry')
  ?<RemoteWorkroomFilesEntry startView="changes" triggerLabel="변경 보기" triggerTestId="workroom-live-changes" targetId="project-0001" label="테스트 프로젝트"
    availability="ready" online={true} transport={transport} onOpenChange={open=>openChanges.push(open)}/>
  :<RemoteWorkroomFilesPanel availability="ready" online={true} transport={transport}
  projects={[{targetId:'project-0001',label:'테스트 프로젝트'}]}/>);

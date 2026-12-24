import {commonMemoryUpdateAdvice,commonMemoryTracking,rememberCommonMemoryNavigation,recallCommonMemoryNavigation,peekCommonMemoryNavigation,type CommonMemoryWorkroomBridge,type CommonMemoryActiveProject,type CommonMemoryRecommendation,type CommonMemoryUpdate} from './commonMemoryFollowup';
import MetaCommonMemoryPanel from './MetaCommonMemoryPanel';
import {type MetaMemoryRequester} from './metaCommonMemoryClient';
import {readCommonMemoryIntents,retainCommonMemoryIntent,forgetCommonMemoryIntent,commonMemoryIntentPayload,type CommonMemoryIntent} from './commonMemoryIntent';
import {commonMemoryUuid} from './commonMemoryCrypto';
import React,{useState,useRef,useEffect,useMemo} from 'react';
import {isTauri} from '@tauri-apps/api/core';
import {isDeployedWeb} from './lib/env';
import {commonMemoryHttpTransport,createCommonMemoryClient,type CommonMemoryClient} from './commonMemoryClient';
import type {CommonMemory,CommonMemoryGoal,CommonMemorySourceEntry,CommonMemorySelection} from './commonMemory';

const defaultApi=createCommonMemoryClient(commonMemoryHttpTransport(isTauri()?'http://127.0.0.1:3001/api/common-memory':undefined));
const split=(text:string)=>text.split('\n').map(s=>s.trim()).filter(Boolean);
const input='min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--bg)] p-2 text-base text-[var(--ink)]';
const button='min-h-11 rounded-lg border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-40';
type SourceChoice={memoryId:string;name:string;githubUrl?:string|null};
type PanelSnapshot={scopeId:string;groups:any[];groupsNext:number|null;legacyPending:any[];updates:CommonMemoryUpdate[];hostCapabilities:string[]};
/** A phone's last list per connected Mac: shown at once when the tab comes back, then refreshed in the background. */
const phoneSnapshots=new Map<string,PanelSnapshot>();
/** Source-change advice (`updates`) only concerns groups that track source memories; a list without any needs no call. */
const tracksSources=(groups:any[])=>groups.some(r=>!r.state.archived&&((r.state.sourceMemoryIds?.length??0)>0||(r.state.knowledgeSourceHeads?.length??0)>0));
export function CommonMemoryPanel({memories:provided=[],client=defaultApi,initiallyOpen=false,onProjectsChanged,workroom,workroomUnavailable,activeProjects=[],phoneCacheKey,focusGroupId,focusMemoryId,recommendation,onFocusHandled,onCloudList,onOpenOps,onOpenCloudSettings}:{
  memories?:SourceChoice[];client?:CommonMemoryClient;initiallyOpen?:boolean;onProjectsChanged?:()=>void;workroom?:CommonMemoryWorkroomBridge;activeProjects?:CommonMemoryActiveProject[];
  /** Why AI work cannot start here (a phone whose connection has no OPS project); replaces the default no-OPS line. */workroomUnavailable?:string;
  /** Set by the phone: requests run one after another over the relay, and the last list is cached per Mac. */phoneCacheKey?:string;
  /** Opens this group when the panel opens (instead of the remembered selection). */focusGroupId?:string;
  /** Opens the first live group linking this long-term memory, or knowledge creation with it preset when none does. */focusMemoryId?:string;
  /** Recommendations carried from the notification, scoped to the cloud that produced them. */recommendation?:CommonMemoryRecommendation;
  /** Called once a focus prop has been acted on, so a parent that remounts this panel can drop it instead of focusing again. */onFocusHandled?:()=>void;
  /** After each list read: whether the cloud list really answered, and (a phone) how many of the Mac's local groups the cloud does not hold yet (null from an older Mac). */onCloudList?:(state:{ok:boolean;localPending:number|null})=>void;
  /** Mac only: opens 아젠투지 settings, where an OPS workroom is set up. */onOpenOps?:()=>void;
  /** Mac only: opens the long-term memory cloud connection settings. */onOpenCloudSettings?:()=>void;
}){
  const api=client;const remote=client!==defaultApi;const [memories,setMemories]=useState(provided),[scope,setScope]=useState<string|undefined>(),[after,setAfter]=useState<string|null>(null),[pending,setPending]=useState<{operation:string;input:any}|null>(null);const working=useRef(false),scopeRef=useRef<string|undefined>(undefined),loadSeq=useRef(0),catalogLoading=useRef<string|undefined>(undefined);const [intents,setIntents]=useState<CommonMemoryIntent[]>([]);
  useEffect(()=>{if(!initiallyOpen)return;const cached=phoneCacheKey?phoneSnapshots.get(phoneCacheKey):undefined;if(!cached){void run(openList);return;}
    applySnapshot(cached);setOpen(true);void load().catch(e=>setError(e instanceof Error?e.message:'공통기억 목록을 새로 확인하지 못했습니다.'));
    if(focusGroupId||focusMemoryId){void run(()=>focusTarget(cached));return;}
    const saved=recallCommonMemoryNavigation(cached.scopeId);if(saved)void run(()=>inspect(saved));},[initiallyOpen,client]);
  const [open,setOpen]=useState(false),[groups,setGroups]=useState<any[]>([]),[groupsNext,setGroupsNext]=useState<number|null>(null),[selected,setSelected]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [name,setName]=useState(''),[objective,setObjective]=useState(''),[include,setInclude]=useState(''),[exclude,setExclude]=useState(''),[conditions,setConditions]=useState(''),[checks,setChecks]=useState(''),[sdkModules,setSdkModules]=useState(''),[sources,setSources]=useState<string[]>([]);
  const [entry,setEntry]=useState<CommonMemorySourceEntry|null>(null),[rule,setRule]=useState(''),[reason,setReason]=useState(''),[itemConditions,setItemConditions]=useState(''),[itemId,setItemId]=useState<string|undefined>(),[page,setPage]=useState(0),[sourceOffsets,setSourceOffsets]=useState<number[]>([0]);
  const [task,setTask]=useState(''),[outcome,setOutcome]=useState('observed'),[evidence,setEvidence]=useState(''),[checkId,setCheckId]=useState(''),[appliedIds,setAppliedIds]=useState<string[]>([]),[history,setHistory]=useState<any[]>([]);
  const [search,setSearch]=useState(''),[showArchived,setShowArchived]=useState(false),[checkedGroups,setCheckedGroups]=useState<string[]>([]),[legacyPending,setLegacyPending]=useState<any[]>([]),[creating,setCreating]=useState(false),[creatingKnowledge,setCreatingKnowledge]=useState(false),[knowledgeBlocked,setKnowledgeBlocked]=useState(false);
  const searchRef=useRef<HTMLInputElement|null>(null);
  const [sourceSearch,setSourceSearch]=useState(''),[managingList,setManagingList]=useState(false),[updates,setUpdates]=useState<CommonMemoryUpdate[]>([]);
  const [topicDiscovery,setTopicDiscovery]=useState<any>(null),[catalogScope,setCatalogScope]=useState<string|undefined>(),[sourcesOpen,setSourcesOpen]=useState(false),[hostCapabilities,setHostCapabilities]=useState<string[]>([]);
  const [presetMember,setPresetMember]=useState<string|undefined>(),focusedKey=useRef('');
  // Why the list could not open (its error code, '' without one), and whether it is opening now.
  const [openFailure,setOpenFailure]=useState<string|null>(null),[opening,setOpening]=useState(false);
  // Groups this panel just created through the previous goal model, whose review section opens right away.
  const legacyCreated=useRef(new Set<string>()),sectionRef=useRef<HTMLElement|null>(null);
  const target=workroom?.targetId;
  const blocked=busy||knowledgeBlocked||!!pending||intents.length>0;
  const knowledgeRequest=useMemo<MetaMemoryRequester>(()=>async(request)=>api.request('knowledge',{request,scopeId:scope}),[api,scope]);
  const knowledgeCatalog=useMemo(()=>(after:string|null)=>api.catalog(after),[api]);
  const visibleGroups=groups.filter(r=>r.state.archived===showArchived&&`${r.state.name} ${r.state.goal.objective} ${(r.state.knowledgeSummary?.tags??[]).join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  const knownSources:SourceChoice[]=[...memories,...(selected?.sourceChoices??[]).filter((m:SourceChoice)=>!memories.some(other=>other.memoryId===m.memoryId))];
  const sourceChoices:SourceChoice[]=[...knownSources,...sources.filter(id=>!knownSources.some(m=>m.memoryId===id)).map(memoryId=>({memoryId,name:`조회가 필요한 이전 원본: ${memoryId} · 연결 해제 가능`}))];
  const matchingSources=sourceChoices.filter(m=>`${m.name} ${m.githubUrl??''} ${m.memoryId}`.toLowerCase().includes(sourceSearch.trim().toLowerCase()));
  // The list carries the scope; the source catalog loads only when sources are chosen (an older Mac without a scope in
  // list or updates still answers it here).
  const applySnapshot=(snapshot:PanelSnapshot)=>{if(scopeRef.current&&scopeRef.current!==snapshot.scopeId){setSelected(null);setCheckedGroups([]);setPending(null);setCreating(false);setCreatingKnowledge(false);setCatalogScope(undefined);setMemories(provided);setAfter(null);}scopeRef.current=snapshot.scopeId;setGroups(snapshot.groups);setLegacyPending(snapshot.legacyPending);setGroupsNext(snapshot.groupsNext);setUpdates(snapshot.updates);setHostCapabilities(snapshot.hostCapabilities);setScope(snapshot.scopeId);setIntents(readCommonMemoryIntents().filter(i=>i.scopeId===snapshot.scopeId&&['manage','report'].includes(i.kind)));};
  const load=async()=>{const seq=++loadSeq.current;let result:any,followups:any=null;
    const listed=()=>api.list().catch((e:unknown)=>{onCloudList?.({ok:false,localPending:null});throw e;});
    if(phoneCacheKey){result=await listed();if(result.nextOffset!=null||tracksSources(result.groups))followups=await api.updates().catch(()=>null);}
    else [result,followups]=await Promise.all([listed(),api.updates().catch(()=>null)]);
    onCloudList?.({ok:true,localPending:typeof result.localPending==='number'?result.localPending:null});
    let scopeId:string|undefined=result.scopeId??followups?.scopeId,catalog:any=null;if(!scopeId){catalog=await api.catalog();scopeId=catalog.scopeId as string;}
    if(seq!==loadSeq.current)return;
    const fresh=followups?.scopeId===scopeId?followups:null;
    const byGroup=new Map<string,CommonMemoryUpdate>();
    // The panel reloads only page one. Keep banner results from later pages until their group is read.
    if(recommendation?.scopeId===scopeId&&(!fresh||fresh.nextOffset!=null)){
      for(const update of recommendation.updates)byGroup.set(update.groupId,update);
    }
    for(const update of fresh?.updates??[])byGroup.set(update.groupId,update);
    const snapshot:PanelSnapshot={scopeId,groups:result.groups,groupsNext:result.nextOffset??null,legacyPending:result.legacyPending??[],updates:[...byGroup.values()],hostCapabilities:Array.isArray(result.hostCapabilities)?result.hostCapabilities:[]};
    applySnapshot(snapshot);if(phoneCacheKey)phoneSnapshots.set(phoneCacheKey,snapshot);if(catalog){setMemories(catalog.sources);setAfter(catalog.nextAfter);setCatalogScope(scopeId);}return snapshot;};
  const refreshIntents=()=>setIntents(readCommonMemoryIntents().filter(i=>i.scopeId===scopeRef.current&&['manage','report'].includes(i.kind)));
  /** After one group changes, its fresh read replaces (or adds) that list row; the rest of the list is not re-read. */
  const patchGroup=(r:any)=>setGroups(old=>{const prior=old.find(g=>g.state.id===r.state.id),row={...(prior??{}),state:r.state,version:r.version},next=prior?old.map(g=>g.state.id===r.state.id?row:g):[...old,row];if(phoneCacheKey){const cached=phoneSnapshots.get(phoneCacheKey);if(cached&&cached.scopeId===r.scopeId)phoneSnapshots.set(phoneCacheKey,{...cached,groups:next});}return next;});
  const edit=(state:CommonMemory)=>{setName(state.name);setObjective(state.goal.objective);setInclude(state.goal.include.join('\n'));setExclude(state.goal.exclude.join('\n'));setConditions(state.goal.conditions.join('\n'));setChecks(state.goal.checks.join('\n'));setSdkModules((state.goal.sdkModules??[]).join('\n'));setAppliedIds([]);setHistory([]);setSources(state.sourceMemoryIds);setEntry(null);setPage(0);setSourceOffsets([0]);};
  // A new version of the open group makes the embedded knowledge panel re-read; block actions until it reports back.
  const showGroup=(r:any,groupId:string)=>{if(selected?.state.id===groupId&&selected.version!==r.version)setKnowledgeBlocked(true);setCreating(false);setCreatingKnowledge(false);setManagingList(false);setSelected((prior:any)=>{const same=prior?.state.id===groupId&&prior.version===r.version&&prior.scopeId===r.scopeId;return {...r,projectStatus:same?prior.projectStatus:null,projectStatusWarning:same?prior.projectStatusWarning:''};});edit(r.state);rememberCommonMemoryNavigation(r.scopeId,groupId);patchGroup(r);};
  const inspect=async(groupId:string)=>showGroup(await api.inspect(groupId,0),groupId);
  const updateAdvice=(r:any)=>commonMemoryUpdateAdvice({groupId:r.state.id,name:r.state.name,version:r.version,...commonMemoryTracking(r.state),heads:r.currentTrackedSourceHeads??r.sourceHeads??[],publishedAt:r.state.publication?.publishedAt,archived:r.state.archived});
  const reviewUpdate=async(groupId:string,expectedScope:string)=>{
    const group=await api.inspect(groupId,0);
    if(group.scopeId!==expectedScope||scopeRef.current!==expectedScope)throw Error('클라우드 연결이 바뀌었습니다. 공통기억 목록을 새로고침하세요.');
    const advice=updateAdvice(group);
    setUpdates(current=>current.map(update=>update.groupId===groupId?advice:update));
    if(advice.suggested)showGroup(group,groupId);
    else setNotice(group.state.archived?'보관된 공통기억을 추천에서 제외했습니다.':advice.reason);
  };
  const needCatalog=open&&!!scope&&catalogScope!==scope&&(creating&&!creatingKnowledge||sourcesOpen||!!topicDiscovery);
  useEffect(()=>{if(!needCatalog||catalogLoading.current===scope)return;const wanted=scope;catalogLoading.current=wanted;
    void api.catalog().then((c:any)=>{if(scopeRef.current!==wanted||c.scopeId&&c.scopeId!==wanted)return;setMemories(c.sources);setAfter(c.nextAfter);setCatalogScope(wanted);}).catch(e=>setError(e instanceof Error?e.message:'원본 장기기억 목록을 확인하지 못했습니다.')).finally(()=>{if(catalogLoading.current===wanted)catalogLoading.current=undefined;});},[needCatalog,scope,api]);
  // A remembered selection is read together with the list; it is shown only if both answered for the same scope.
  // A focused group is read in parallel with the list too; a focused long-term memory needs the list's capabilities first.
  const openPanel=async()=>{
    if(recommendation){
      const snapshot=await load();
      setOpen(true);
      if(snapshot?.scopeId!==recommendation.scopeId){
        setNotice('클라우드 연결이 바뀌어 이전 추천을 열 수 없습니다. 현재 공통기억 목록에서 확인하세요.');
      }else if(recommendation.updates.length===1){
        const groupId=recommendation.updates[0]!.groupId;
        const current=snapshot.updates.find(update=>update.groupId===groupId);
        if(!current?.suggested)setNotice(current?.reason??'현재 확인한 범위에 이 공통기억의 추천 업데이트가 없습니다.');
        else await reviewUpdate(groupId,snapshot.scopeId);
      }else if(!snapshot.updates.some(update=>update.suggested)){
        setNotice('현재 확인한 범위에 추천 업데이트가 없습니다.');
      }
      return;
    }
    const saved=focusGroupId||focusMemoryId?null:peekCommonMemoryNavigation(),wanted=focusGroupId??saved?.groupId;
    const [snapshot,picked]=await Promise.all([load(),wanted?api.inspect(wanted,0).catch(()=>null):Promise.resolve(null)]);
    if(focusGroupId){focusedKey.current=focusKey;if(picked&&picked.scopeId===scopeRef.current)showGroup(picked,focusGroupId);else setError('선택한 공통기억을 찾지 못했습니다. 목록에서 다시 선택하세요.');onFocusHandled?.();}
    // A failed lookup must not keep the panel shut: report it and open the list, as a missing focused group does.
    else if(focusMemoryId)await focusTarget(snapshot).catch(()=>setError('이 장기기억을 연결한 공통기억을 확인하지 못했습니다. 목록에서 선택하세요.'));
    else if(saved&&picked&&saved.scopeId===scopeRef.current&&picked.scopeId===scopeRef.current)showGroup(picked,saved.groupId);
    setOpen(true);};
  const openList=async()=>{setOpening(true);try{await openPanel();setOpenFailure(null);}catch(e){setOpenFailure(String((e as any)?.code??''));throw e;}finally{setOpening(false);}};
  const focusKey=`${focusGroupId??''}|${focusMemoryId??''}`;
  /** Which live group links this long-term memory: one host lookup, or (an older Mac) the linking groups read one by one. */
  const groupForMemory=async(snapshot:PanelSnapshot,memoryId:string):Promise<string|undefined>=>{
    const live=(id:string)=>!snapshot.groups.some(g=>g.state.id===id&&g.state.archived);
    if(snapshot.hostCapabilities.includes('project-links-by-memory')){
      const links=await api.request('project-links',{memoryId});const groups=(Array.isArray(links?.groups)?links.groups:[]).filter((g:any)=>typeof g?.id==='string'&&live(g.id));
      // A knowledge member carries the knowledge revision; a group chosen only by the older goal binding does not.
      return (groups.find((g:any)=>g.knowledgeRevision!=null)??groups[0])?.id;
    }
    for(const row of snapshot.groups.filter(g=>!g.state.archived&&(g.state.knowledgeSummary?.memberCount??0)>0).slice(0,32)){
      const read=await api.request('knowledge',{request:{operation:'read',memoryId:row.state.id},scopeId:snapshot.scopeId});
      if((read?.memory?.members??[]).some((m:any)=>m.memoryId===memoryId&&m.mode==='include'))return row.state.id;
    }
    return undefined;
  };
  const startKnowledgeCreate=(member?:string)=>{setSelected(null);setCreating(true);setCreatingKnowledge(true);setPresetMember(member);setName('');setObjective('');setInclude('');setExclude('');setConditions('');setChecks('');setSdkModules('');setSources([]);setEntry(null);};
  const focusTarget=async(snapshot:PanelSnapshot|undefined)=>{
    if(!snapshot)return;focusedKey.current=focusKey;
    try{await focusOn(snapshot);}finally{onFocusHandled?.();}
  };
  const focusOn=async(snapshot:PanelSnapshot)=>{
    if(focusGroupId){await inspect(focusGroupId);return;}
    if(!focusMemoryId)return;
    // Over the phone relay an older Mac (no memory lookup) would need one read per group: show the list instead.
    if(phoneCacheKey&&!snapshot.hostCapabilities.includes('project-links-by-memory')){setNotice('연결한 Mac을 업데이트하면 이 장기기억의 공통기억을 바로 찾습니다. 지금은 목록에서 선택하세요.');return;}
    const groupId=await groupForMemory(snapshot,focusMemoryId);
    if(groupId){await inspect(groupId);return;}
    startKnowledgeCreate(focusMemoryId);setNotice('이 장기기억을 연결한 공통기억이 없습니다. 새 공통기억을 만들어 연결할 수 있습니다.');
  };
  // A later jump (the props change while the panel is open) focuses again, once per target.
  useEffect(()=>{if(!open||!scope||!(focusGroupId||focusMemoryId)||focusedKey.current===focusKey)return;
    void run(()=>focusTarget({scopeId:scope,groups,groupsNext,legacyPending,updates,hostCapabilities}));},[open,scope,focusKey]);
  const continueInWorkroom=async(kind:'recommend'|'update',groupId?:string)=>{
    if(!scope||!workroom||!target)throw Error('공통기억 정리는 연결된 OPS 워크룸에서 진행합니다. OPS 연결을 확인하세요.');
    const selectedId=groupId??selected?.state.id;
    const draft=await api.prepareWorkroom({kind,scopeId:scope,...(selectedId?{groupId:selectedId}:{})});
    if(draft.scopeId!==scope||draft.target!=='ops')throw Error('공통기억의 클라우드·정리 워크룸 연결을 다시 확인하세요.');
    rememberCommonMemoryNavigation(scope,selectedId??null);workroom.open(target,draft.title,draft.prompt);
  };
  const sourceNames=selected?commonMemoryTracking(selected.state).sourceMemoryIds.map((id:string)=>knownSources.find(m=>m.memoryId===id)?.name??`기억 ${id.slice(0,8)}`):[];
  const useNames=selected?(selected.state.portableKnowledge?.current.members??[]).filter((m:any)=>m.mode==='include').map((m:any)=>m.name):[];
  const advice=selected?updateAdvice(selected):null;
  // The goal/source-review/publication model ('이전 방식') shows only for a group that carries it, and opens by default
  // only when the group has nothing else (no knowledge entries, candidates or linked memories) and either holds reviewed
  // items or a publication, or was just created here through that model. Sources alone (a topic made from the
  // intersection candidates) leave it collapsed.
  const legacy=!!selected&&((selected.state.sourceMemoryIds?.length??0)>0||(selected.state.items?.length??0)>0||(selected.itemCount??0)>0||!!selected.state.publication);
  const knowledgeUsed=!!selected?.state.knowledgeSummary&&(selected.state.knowledgeSummary.entryCount+selected.state.knowledgeSummary.candidateCount+selected.state.knowledgeSummary.memberCount)>0;
  const legacyOpen=legacy&&!knowledgeUsed&&((selected.state.items?.length??0)>0||(selected.itemCount??0)>0||!!selected.state.publication||legacyCreated.current.has(selected.state.id));
  // Recall reads a group's knowledge only through a linked long-term memory or a category (a previous-model publication
  // has its own binding): without either, no project AI reads it, whatever the card says.
  const summary=selected?.state.knowledgeSummary;
  const unread=!!selected&&!selected.state.archived&&!selected.state.publication&&(summary?.memberCount??0)===0&&!(summary?.categories?.length)&&(knowledgeUsed||!legacy);
  /** Opens the knowledge panel's link picker natively, so its own toggle handler loads the long-term memories (deferred on a phone). */
  const openLinkPicker=()=>{const picker=sectionRef.current?.querySelector('[data-testid="meta-memory-use-projects"]')?.closest('details');
    if(!picker){setNotice('아래 「연결할 장기기억·이름·태그 수정」을 열어 장기기억을 선택하세요.');return;}
    if(!picker.open)picker.open=true;picker.scrollIntoView({block:'start'});picker.querySelector('summary')?.focus({preventScroll:true});};
  const workroomHelp=target?'클라우드 원본을 주제별로 정리할 요청을 OPS 대화에 준비합니다. AI와 계정을 선택해 요청을 보내고, 근거 있는 후보를 이 화면에서 검토합니다.'
    :workroomUnavailable?workroomUnavailable:!selected?'AI 정리에는 OPS 대화 연결이 필요합니다. 클라우드 원본의 교집합 후보는 아래에서 먼저 확인할 수 있습니다.'
    :selected.state.archived?'AI 정리에는 OPS 대화 연결이 필요합니다.':'AI 정리에는 OPS 대화 연결이 필요합니다. 기억 항목은 아래에서 직접 작성할 수 있습니다.';
  const showSources=legacy||sourceNames.length>0;
  const run=async(fn:()=>Promise<any>)=>{if(working.current)return;working.current=true;setBusy(true);setError('');setNotice('');try{await fn();}catch(e){setError(e instanceof Error?e.message:'공통기억 작업을 확인하지 못했습니다.');}finally{working.current=false;setBusy(false);}};
  const readPage=async(offset:number,itemOffset=0)=>{const r=await api.inspect(selected.state.id,offset,itemOffset);if(r.version!==selected.version||r.scopeId!==selected.scopeId)throw Error('다른 작업에서 공통기억이 바뀌었습니다. 기억을 다시 선택해 내용을 확인하세요.');return r;};
  const goal=():CommonMemoryGoal=>({objective:objective.trim()||name.trim(),include:split(include),exclude:split(exclude),conditions:split(conditions),checks:split(checks),sdkModules:split(sdkModules)});
  const sendMutation=async(payload:{operation:string;input:any})=>{await retainCommonMemoryIntent(payload,payload.input.scopeId??scope!,payload.input.groupId,payload.operation==='report'?payload.input.application.id:payload.input.requestId);setIntents(readCommonMemoryIntents().filter(i=>i.scopeId===scope&&['manage','report'].includes(i.kind)));setPending(payload);loadSeq.current++;try{const r=await api.request(payload.operation,payload.input);setPending(null);forgetCommonMemoryIntent(payload.operation==='report'?payload.input.application.id:payload.input.requestId);refreshIntents();await inspect(r.state?.id??payload.input.groupId);setNotice('공통기억 관리 내용을 저장했습니다.');return r;}catch(e){if(!(e as any)?.uncertain&&!(e as any)?.unknownOutcome){setPending(null);forgetCommonMemoryIntent(payload.operation==='report'?payload.input.application.id:payload.input.requestId);setIntents(readCommonMemoryIntents().filter(i=>i.scopeId===scope&&['manage','report'].includes(i.kind)));}throw e;}};
  const mutate=async(operation:string,extra:Record<string,unknown>={})=>sendMutation({operation:'manage',input:{operation,...(selected?{scopeId:selected.scopeId,groupId:selected.state.id,expectedVersion:selected.version}:{groupId:commonMemoryUuid(),scopeId:scope}),requestId:commonMemoryUuid(),...extra}});
  const goalEditor=()=><details key={selected?.state.id??'new'} open={!selected} onToggle={e=>{if(e.currentTarget.open)setSourcesOpen(true);}}><summary className="min-h-11 cursor-pointer text-sm font-semibold">{selected?'주제·가져올 기억 수정':'공통기억 초기 설정'}</summary><fieldset disabled={busy||knowledgeBlocked||!!pending||intents.length>0} className="mt-3 grid gap-3"><legend className="mb-2 text-sm font-bold">{selected?'주제와 참고 자료':'공통기억 초기 설정'}</legend>
      {!selected?.state.portableKnowledge&&<label className="text-sm">공통기억 이름<input aria-label="공통기억 이름" className={input} value={name} onChange={e=>setName(e.target.value)} placeholder="셀프트레이닝 / 교통수단게임"/></label>}
      <details><summary className="min-h-11 cursor-pointer text-sm">주제 설명·세부 설정</summary><label className="text-sm">공통기억의 목표 · 선택<textarea aria-label="공통기억의 목표" className={input} value={objective} onChange={e=>setObjective(e.target.value)} placeholder="공유할 내용과 적용 범위를 적으세요. 비우면 이름을 주제로 사용합니다."/></label>
      <details><summary className="min-h-11 text-sm">범위·적용 조건·점검 기준 설정</summary><div className="grid gap-3 sm:grid-cols-2">{[['포함할 주제',include,setInclude],['제외할 주제',exclude,setExclude],['적용 조건',conditions,setConditions],['적용 점검 기준',checks,setChecks],['관련 SDK 모듈 키',sdkModules,setSdkModules]].map(([label,value,set])=><label className="text-sm" key={label as string}>{label as string}<textarea aria-label={label as string} className={input} value={value as string} onChange={e=>(set as (s:string)=>void)(e.target.value)} placeholder="한 줄에 하나씩"/></label>)}</div></details>
      </details><div data-testid="common-memory-source-selection" className="rounded-lg border border-[var(--line)] p-3"><h4 className="m-0 text-sm font-semibold">어떤 기억에서 가져올까요? · {sources.length}/16개</h4><p className="text-sm">선택한 장기기억을 읽고 이 주제에 함께 쓸 내용을 정리합니다.</p><p className="text-xs text-[var(--ink-3)]">같은 자료를 여러 공통기억에서 참고할 수 있습니다. 연결할 장기기억은 따로 선택합니다.</p><label className="text-sm">원본 장기기억 검색<input aria-label="원본 장기기억 검색" className={input} value={sourceSearch} onChange={e=>setSourceSearch(e.target.value)} placeholder="이름·저장소·기억 ID 검색"/></label><p className="text-xs">불러온 원본에서 검색합니다. 검색해도 이미 선택한 원본은 유지됩니다.</p><div className="max-h-56 overflow-auto grid gap-2">{matchingSources.map(m=><label className="flex min-h-11 items-center gap-2 text-sm" key={m.memoryId}><input type="checkbox" aria-label={sourceChoices.filter(s=>s.name===m.name).length>1?`${m.name} · 기억 ${m.memoryId.slice(0,8)}`:m.name} aria-describedby={`common-source-${m.memoryId}`} disabled={!sources.includes(m.memoryId)&&sources.length>=16} checked={sources.includes(m.memoryId)} onChange={e=>setSources(old=>e.target.checked?[...old,m.memoryId]:old.filter(id=>id!==m.memoryId))}/><span className="min-w-0"><span className="block">{m.name}</span><span id={`common-source-${m.memoryId}`} className="block break-all text-xs text-[var(--ink-3)]">{m.githubUrl?.replace('https://github.com/','')??'저장소 연결 없음'} · 기억 {m.memoryId.slice(0,8)}</span></span></label>)}</div>{after&&<button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(async()=>{const r=await api.catalog(after);setMemories(m=>[...m,...r.sources]);setAfter(r.nextAfter);})}>원본 장기기억 더 보기</button>}</div>
      <button className={button} disabled={!name.trim()||!sources.length&&!selected?.state.portableKnowledge} onClick={()=>void run(async()=>{if(selected)await mutate('configure',{name,goal:goal(),sourceMemoryIds:sources});else{const groupId=commonMemoryUuid();legacyCreated.current.add(groupId);await mutate('create',{groupId,name,goal:goal(),sourceMemoryIds:sources});}})}>{selected?'주제·가져올 기억 저장':'만들고 원본 항목 검토'}</button>
    </fieldset></details>;
  const listActions=<div className="flex flex-wrap gap-2"><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>startKnowledgeCreate()}>공통기억 만들기</button><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(load)}>목록 새로고침</button></div>;
  return <section ref={sectionRef} data-testid="common-memory-panel" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-[var(--ink)]">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="m-0 text-sm font-bold">클라우드 공통기억</h3><p className="m-0 mt-1 text-xs">여러 기기의 클라우드 장기기억에서 주제별 교훈을 모으고 검토합니다.</p></div><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0||isDeployedWeb()&&!remote} onClick={()=>void run(async()=>{if(!open)await openList();else setOpen(false);})}>{open?'관리 닫기':openFailure!==null?'다시 불러오기':'공통기억 관리'}</button></div>
    {isDeployedWeb()&&!remote&&<p role="status" className="text-xs">연결한 Mac을 통해 클라우드 공통기억을 관리할 수 있습니다.</p>}
    {opening&&!open&&<p role="status" className="m-0 mt-2 text-xs" data-testid="common-memory-opening">{phoneCacheKey?'연결한 Mac을 거쳐 공통기억 목록을 불러오는 중…':'공통기억 목록을 불러오는 중…'}</p>}
    {error&&<p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}{notice&&<p role="status" className="text-sm">{notice}</p>}
    {!open&&!opening&&(openFailure==='COMMON_MEMORY_CLOUD_REQUIRED'||openFailure==='COMMON_MEMORY_MIGRATION_REQUIRED')&&<div role="status" data-testid="common-memory-cloud-setup" className="grid gap-2 rounded-lg border border-[var(--line)] p-3 text-sm">
      <p className="m-0">{openFailure==='COMMON_MEMORY_CLOUD_REQUIRED'
        ?`공통기억은 장기기억과 같은 클라우드(Supabase)에 저장됩니다. ${remote?'연결한 Mac의 장기기억 연결 설정에서':'장기기억 연결 설정에서'} 클라우드를 연결한 뒤 「다시 불러오기」를 누르세요.`
        :`클라우드 DB의 공통기억 표를 최신으로 맞춰야 합니다. ${remote?'연결한 Mac의 장기기억 연결 설정에서':'장기기억 연결 설정에서'} Supabase 안내를 확인한 뒤 「다시 불러오기」를 누르세요. 기존 장기기억은 그대로입니다.`}</p>
      {onOpenCloudSettings&&<button type="button" className={button} onClick={onOpenCloudSettings}>장기기억 연결 설정 열기</button>}
    </div>}
    {intents.filter(i=>i.requestId!==(pending?.input.requestId??pending?.input.application?.id)).map(i=><div key={i.requestId} role="status"><p>이전 공통기억 저장 결과를 확인해야 합니다.</p><button className={button} disabled={busy} onClick={()=>void run(async()=>{const r=i.kind==='report'?await api.applicationStatus(i.groupId,i.requestId,i.scopeId):await api.operationStatus(i.groupId,i.requestId,i.requestHash,i.scopeId);if(r.found){forgetCommonMemoryIntent(i.requestId);refreshIntents();await inspect(i.groupId);setNotice('이전 요청의 저장을 확인했습니다.');}else{const p=commonMemoryIntentPayload(i.requestId);if(p)setPending(p);setNotice('완료 영수증이 아직 없습니다. 원래 요청의 결과를 다시 확인하세요. 새 요청을 자동 실행하지 않습니다.');}})}>이전 저장 영수증 확인</button></div>)}
    {pending&&<div role="status" className="grid gap-2"><p>{busy?'공통기억 요청을 처리하고 있습니다. 결과를 기다려주세요.':'저장 결과가 미확정입니다. 같은 요청으로 확인하면 중복 저장을 막을 수 있습니다.'}</p><button className={button} disabled={busy} onClick={()=>void run(()=>sendMutation(pending))}>같은 요청으로 결과 확인</button></div>}
    {open&&<div className="mt-4 grid gap-4">
      {!creating&&!selected&&updates.some(u=>u.suggested)&&<div className="grid gap-2" data-testid="common-memory-update-suggestions"><h4 className="m-0 text-sm font-semibold">지금 정리하면 좋은 공통기억</h4>{updates.filter(u=>u.suggested).map(u=><button key={u.groupId} className={`${button} text-left`} disabled={blocked} onClick={()=>void run(()=>reviewUpdate(u.groupId,scope!))}><b className="block">{u.name}</b><span className="block text-xs">{u.reason}</span></button>)}</div>}
      {/* Without an AI target the AI actions below are disabled, so what can be done now comes first. */}
      {!creating&&!selected&&!target&&listActions}
      {!creating&&selected&&!selected.state.archived&&<p className="m-0 text-xs text-[var(--ink-3)]">자동 갱신을 지원하는 클라우드에서는 같은 변경이 원본 두 곳 이상에서 확인되면 확정 항목에 반영됩니다.</p>}
      {!creating&&<div className="flex flex-wrap gap-2"><button className={`${button} bg-[var(--accent-soft)]`} disabled={blocked||!target||!scope||selected?.state.archived} onClick={()=>void run(async()=>continueInWorkroom(selected?'update':'recommend'))}>{selected?'AI로 정리·업데이트':'AI로 공통기억 추천받기'}</button>{selected&&<button className={button} disabled={blocked} onClick={()=>void run(async()=>{await inspect(selected.state.id);setNotice('현재 기억과 새 검토 후보를 확인했습니다.');})}>진행 내용 확인</button>}</div>}
      {!creating&&<p className="m-0 text-xs text-[var(--ink-3)]" data-testid="common-memory-workroom-help">{workroomHelp}</p>}
      {!creating&&!target&&onOpenOps&&<div><button type="button" className={button} onClick={onOpenOps}>아젠투지 설정 열기</button></div>}
      {!creating&&!selected&&<section data-testid="common-memory-cloud-topics" className="grid gap-3 rounded-xl border border-[var(--line)] p-3">
        <div><h4 className="m-0 text-sm font-semibold">클라우드 원본의 교집합·카테고리</h4><p className="m-0 mt-1 text-xs text-[var(--ink-3)]">현재 Mac에 없는 장기기억도 분석합니다. 서로 다른 원본의 실제 항목이 만나는 주제를 찾아, 공통 규칙과 예외는 AI 정리 후 사람이 판단합니다.</p><p className="m-0 mt-1 text-xs text-[var(--ink-3)]">다음 원본을 이어 확인하면 이전 페이지의 관련 교훈도 함께 비교합니다. 발견한 근거는 현재 원본에서 다시 확인합니다.</p></div>
        <div className="flex flex-wrap gap-2"><button className={button} disabled={blocked||!scope} onClick={()=>void run(async()=>setTopicDiscovery(await api.topicCandidates()))}>교집합·카테고리 후보 확인</button>{topicDiscovery?.nextAfter&&<button className={button} disabled={blocked} onClick={()=>void run(async()=>setTopicDiscovery(await api.topicCandidates(topicDiscovery.nextAfter)))}>다음 클라우드 원본 확인</button>}</div>
        {topicDiscovery&&<><p role="status" className="m-0 text-xs">이번 조회에서 원본 {topicDiscovery.checkedMemoryIds.length}개 확인 · {topicDiscovery.scanComplete?'선택한 범위 조회 완료':'전체 원본 중 확인한 범위의 추천'}</p>{topicDiscovery.warnings.map((warning:any,index:number)=><p role="status" key={`${warning.memoryId}:${index}`} className="m-0 text-xs">기억 {warning.memoryId.slice(0,8)}: {warning.message}</p>)}{!topicDiscovery.candidates.length&&<p className="m-0 text-sm">확인한 원본에서 두 개 이상의 기억이 만나는 주제 후보를 찾지 못했습니다. 다른 원본을 이어 보거나 AI로 주제를 분석할 수 있습니다.</p>}{topicDiscovery.candidates.map((candidate:any)=><article key={candidate.key} className="grid gap-2 rounded-lg border border-[var(--line)] p-3"><div><b className="text-sm">{candidate.name}</b><p className="m-0 mt-1 text-xs">추천 분류: {candidate.category} · 원본 장기기억 {candidate.sourceMemoryIds.length}개</p></div><ul className="m-0 pl-5 text-xs">{candidate.evidence.map((entry:any)=><li key={`${entry.memoryId}:${entry.entryId}`}>{memories.find(source=>source.memoryId===entry.memoryId)?.name??`기억 ${entry.memoryId.slice(0,8)}`} · {entry.title}</li>)}</ul><p className="m-0 text-xs text-[var(--ink-3)]">{candidate.method==='cross-memory-lesson-cluster'?'여러 장기기억에 비슷하게 적힌 교훈 후보입니다.':'주제와 분류의 후보입니다.'} 같은 규칙인지, 조건과 충돌이 있는지는 원본을 읽고 검토합니다.</p><div className="flex flex-wrap gap-2">{candidate.existingGroups.length?candidate.existingGroups.map((group:any)=><button key={group.id} className={button} disabled={blocked} onClick={()=>void run(()=>inspect(group.id))}>기존 {group.name}에서 검토</button>):<button className={button} disabled={blocked||!target} onClick={()=>void run(async()=>{if(topicDiscovery.scopeId!==scope)throw Error('추천한 원본의 클라우드 연결이 바뀌었습니다.');const result=await mutate('create',{name:candidate.name,goal:{objective:candidate.name,include:[candidate.category],exclude:[],conditions:[],checks:[],sdkModules:[]},sourceMemoryIds:candidate.sourceMemoryIds});await continueInWorkroom('update',result.state.id);})}>이 주제로 만들고 AI 정리 요청 준비</button>}</div></article>)}</>}
      </section>}
      {selected&&<article className="grid gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4" data-testid="common-memory-context">
        <p className="m-0 text-xs text-[var(--ink-3)]">함께 기억할 주제</p><h3 className="m-0 text-base font-semibold break-words">{selected.state.goal.objective||selected.state.name}</h3>
        <p className="m-0 text-xs text-[var(--ink-3)]">{showSources?'가져올 기억 → 공통기억 → 연결할 장기기억':'공통기억 → 연결할 장기기억'}</p>
        <div className={showSources?'grid gap-2 sm:grid-cols-2':'grid gap-2'}>
          {showSources&&<div data-testid="common-memory-source-context" className="rounded-lg border border-[var(--line)] p-3"><h4 className="m-0 text-sm font-semibold">가져올 기억 · {sourceNames.length}개</h4><p className="m-0 mt-1 break-words text-sm">{sourceNames.join(' · ')||'선택한 장기기억 없음'}</p><p className="m-0 mt-1 text-xs text-[var(--ink-3)]">공통 내용을 정리할 때 참고하는 자료</p></div>}
          <div data-testid="common-memory-use-context" className="rounded-lg border border-[var(--line)] p-3"><h4 className="m-0 text-sm font-semibold">연결된 장기기억 · 직접 선택 {useNames.length}개</h4><p className="m-0 mt-1 break-words text-sm">{useNames.join(' · ')||'직접 연결한 장기기억 없음'}</p>{!!selected.state.knowledgeSummary?.categories.length&&<p className="m-0 mt-1 text-xs">카테고리 자동 적용: {selected.state.knowledgeSummary.categories.join(', ')} · 개별 선택 우선</p>}<p className="m-0 mt-1 text-xs text-[var(--ink-3)]">이 장기기억을 쓰는 프로젝트가 정리된 공통기억을 함께 읽습니다</p></div>
        </div>
        <p className="m-0 text-sm">함께 쓸 기억 {selected.state.knowledgeSummary?.entryCount??0}개 · 검토 후보 {selected.state.knowledgeSummary?.candidateCount??0}개{selected.itemCount>0?` · 원본 검토 규칙 ${selected.itemCount}개`:''}</p>
        {advice&&showSources&&<p role="status" className="m-0 text-sm">{sourceNames.length?advice.reason:'가져올 기억을 선택하면 변경 시점을 확인할 수 있습니다.'}</p>}
        {selected.state.publication?.publishedAt&&<p className="m-0 text-xs text-[var(--ink-3)]">원본 검토 규칙 마지막 게시 {new Date(selected.state.publication.publishedAt).toLocaleDateString()}</p>}
        {unread?<div role="status" data-testid="common-memory-unread-warning" className="grid gap-2 rounded-lg border border-[var(--warn)] bg-[var(--warn-soft)] p-3"><p className="m-0 text-sm">아직 어떤 장기기억에도 연결되지 않아 프로젝트 AI가 이 내용을 읽지 않습니다.</p><button type="button" className={button} disabled={blocked} onClick={openLinkPicker}>연결할 장기기억 선택</button></div>
          :(selected.state.knowledgeSummary?.entryCount??0)>0&&<p className="m-0 text-xs text-[var(--ink-3)]">공통 항목을 연결된 장기기억에서 함께 읽습니다.</p>}
      </article>}

      {!creating&&!selected?target&&listActions:<div className="flex flex-wrap items-center justify-between gap-2"><h4 className="m-0 text-base font-semibold">{selected?`${selected.state.name} 관리·수정`:'새 공통기억 만들기'}</h4><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>{rememberCommonMemoryNavigation(scope??'',null);setSelected(null);setCreating(false);setCreatingKnowledge(false);setEntry(null);}}>목록으로 돌아가기</button><p className="m-0 w-full text-xs">목록으로 돌아가면 미저장 입력은 취소됩니다.</p></div>}
      {creating&&!selected&&<details>
        <summary className="min-h-11 cursor-pointer text-sm">만들기 방식 변경</summary>
        <fieldset disabled={busy||knowledgeBlocked||!!pending||intents.length>0} className="grid gap-2 rounded-lg border border-[var(--line)] p-3">
          <legend className="text-sm font-semibold">기억 항목을 어떻게 준비할까요?</legend>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="common-memory-creation" checked={creatingKnowledge} onChange={()=>setCreatingKnowledge(true)}/>직접 작성하기</label>
          <label className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="common-memory-creation" checked={!creatingKnowledge} onChange={()=>setCreatingKnowledge(false)}/>기존 장기기억에서 가져오기</label>
          <p className="m-0 text-xs">{creatingKnowledge
            ?'공유할 규칙·노하우를 작성하고 장기기억에 연결합니다. 여러 원본의 공통 주제는 목록 화면의 「교집합·카테고리 후보 확인」에서 기억 항목 후보로 가져올 수 있습니다.'
            :'이전 방식: 목표를 정하고 원본 장기기억의 항목을 직접 검토해 게시합니다. 같은 원본을 여러 공통기억에 사용할 수 있습니다.'}</p>
        </fieldset>
      </details>}
      {!creating&&!selected&&<>
      <label className="text-sm">공통기억 검색<input ref={searchRef} className={input} aria-label="공통기억 검색" placeholder="이름·목표·태그 검색" value={search} onChange={e=>setSearch(e.target.value)}/></label><details onToggle={e=>setManagingList(e.currentTarget.open)}><summary className="min-h-11 cursor-pointer text-sm">목록 관리·휴지통</summary><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={showArchived} onChange={e=>{setShowArchived(e.target.checked);setCheckedGroups([]);}}/>휴지통·보관된 공통기억 보기</label>
      <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>setCheckedGroups(visibleGroups.map(r=>r.state.id))}>검색 결과 모두 선택</button><button className={button} disabled={busy||!checkedGroups.length||!!pending||intents.length>0} onClick={()=>void run(async()=>{for(const id of checkedGroups){const row=groups.find(r=>r.state.id===id);if(!row)continue;const request={operation:showArchived?'unarchive':'archive',groupId:id,scopeId:scope,expectedVersion:row.version,requestId:commonMemoryUuid()};await retainCommonMemoryIntent({operation:'manage',input:request},scope!,id,request.requestId);await api.manage(request);forgetCommonMemoryIntent(request.requestId);}setCheckedGroups([]);setSelected(null);await load();})}>선택한 {checkedGroups.length}개 {showArchived?'복원':'휴지통으로 이동'}</button></div></details>
      {legacyPending.map(m=><article key={m.id} className="rounded-lg border border-[var(--line)] p-3 text-sm"><b>{m.name}</b> · 이 Mac의 보존 사본 {m.entryCount}개<button className={button} disabled={busy} onClick={()=>void run(async()=>{const preview=await api.request('migration-preview',{groupId:m.id});const requestId=commonMemoryUuid();await api.request('migration-execute',{plan:preview.plan,requestId});await load();await inspect(m.id);setNotice(preview.plan.mode==='follow-cloud'?'클라우드 정본에 연결했습니다. 이 Mac의 원본과 변경 이력은 보존했으며, 차이는 별도 검토합니다.':'원본과 변경 이력을 보존하고 클라우드로 통합했습니다.');})}>{groups.some(r=>r.state.id===m.id)?'이미 있는 클라우드 정본에 연결':'원본을 보존하고 클라우드로 통합'}</button></article>)}
      {scope&&!blocked&&!error&&visibleGroups.length===0&&<div role="status" data-testid="common-memory-list-empty" className="rounded-lg border border-[var(--line)] p-3 text-sm">
        {/* No group at all (not a search or filter that matched nothing): say what a common memory is for. */}
        {groups.length===0&&!search&&!showArchived&&groupsNext===null?<><p className="m-0">아직 공통기억이 없습니다.</p>
        <p className="mt-1 text-xs">여러 프로젝트가 함께 쓸 규칙·노하우를 주제로 묶어 장기기억에 연결하면, 그 장기기억을 쓰는 프로젝트의 AI가 작업 전에 함께 읽습니다. 위의 「공통기억 만들기」로 시작하세요.</p></>:<>
        <p className="m-0">현재 불러온 목록에서 조건에 맞는 공통기억이 없습니다.</p>
        <p className="mt-1 text-xs">{groupsNext!==null?'공통기억 더 보기로 남은 목록을 확인하세요.':showArchived?'목록 관리·휴지통에서 보관된 공통기억 보기를 해제하면 사용 중인 기억을 찾을 수 있습니다.':'검색어를 줄이거나 목록 관리·휴지통에서 보관된 기억을 확인하세요. 새 기억은 공통기억 만들기로 시작합니다.'}</p></>}
        {search.length>0&&<button type="button" className={button} onClick={()=>{setSearch('');searchRef.current?.focus();}}>검색어 지우기</button>}
      </div>}
      {/* Columns follow the panel's own width (a narrow Mac window keeps one), not the viewport. */}
      <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))]">{visibleGroups.map(r=><div key={r.state.id} className="flex min-w-0 items-start gap-2 rounded-xl border border-[var(--line)] p-2">{managingList&&<button type="button" role="checkbox" aria-label={`${r.state.name} 선택`} aria-checked={checkedGroups.includes(r.state.id)} className={`${button} min-w-11 shrink-0 px-0`} onClick={()=>setCheckedGroups(ids=>ids.includes(r.state.id)?ids.filter(id=>id!==r.state.id):[...ids,r.state.id])}><span aria-hidden="true">{checkedGroups.includes(r.state.id)?'✓':'□'}</span></button>}<button className={`${button} min-w-0 flex-1 text-left break-words`} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>inspect(r.state.id))}><b className="block">{r.state.name}{r.state.archived?' · 보관됨':''}<span className="sr-only">{r.state.knowledgeSummary?` · 기억 항목 ${r.state.knowledgeSummary.entryCount}개`:''}{r.state.knowledgeSummary?.candidateCount>0?` · 검토 후보 ${r.state.knowledgeSummary.candidateCount}개`:''}</span></b><span className="mt-1 block text-xs text-[var(--ink-3)]" aria-hidden="true">{r.state.goal.objective}</span><span className="mt-1 block text-xs" aria-hidden="true">{r.state.knowledgeSummary&&`기억 항목 ${r.state.knowledgeSummary.entryCount}개 · `}{r.state.knowledgeSummary?.candidateCount>0&&<><b data-testid="common-memory-card-candidates">검토 후보 {r.state.knowledgeSummary.candidateCount}개</b> · </>}가져올 기억 {r.state.sourceMemoryIds.length}개{r.state.knowledgeSummary?` · 연결된 장기기억 ${r.state.knowledgeSummary.memberCount}개`:''}</span></button></div>)}</div>
      {groupsNext!==null&&<button className={button} disabled={busy} onClick={()=>void run(async()=>{const r=await api.list(groupsNext);setGroups(old=>[...old,...r.groups.filter((g:any)=>!old.some(o=>o.state.id===g.state.id))]);setGroupsNext(r.nextOffset);})}>공통기억 더 보기</button>}
      </>}
      {creating&&creatingKnowledge&&!selected&&<MetaCommonMemoryPanel key={'create:'+(presetMember??'')} createOnly presetMemberId={presetMember} cloud request={knowledgeRequest} catalog={knowledgeCatalog} remote={remote} hostCapabilities={hostCapabilities} onBlockedChange={setKnowledgeBlocked} onSaved={id=>{setCreating(false);setCreatingKnowledge(false);if(id)void run(async()=>{await inspect(id);});}}/>}
      {selected&&<MetaCommonMemoryPanel key={'knowledge:'+selected.state.id} leanRead={!!phoneCacheKey&&hostCapabilities.includes('lean-read')} version={selected.version} fixedMemoryId={selected.state.id} compact cloud request={knowledgeRequest} catalog={knowledgeCatalog} remote={remote} hostCapabilities={hostCapabilities} onBlockedChange={setKnowledgeBlocked} onSaved={()=>void run(async()=>{await inspect(selected.state.id);})}/>}
      {selected?.sourceWarning&&<p role="alert" className="text-sm">{selected.sourceWarning} 원본 연결을 수정해 다시 검토하세요. 원본 조회를 완료한 상태가 아닙니다.</p>}
      {selected?.reviewSignals?.length>0&&<p role="status" className="text-sm">현재 게시본에 실패·미적용 근거가 {selected.reviewSignals.length}건 있습니다. 아래 근거의 항목·조건을 점검한 뒤 수정·재게시하세요.</p>}
      {creating&&!creatingKnowledge&&!selected&&goalEditor()}
      {selected&&legacy&&<details data-testid="common-memory-legacy" key={'legacy:'+selected.state.id} open={legacyOpen} className="grid gap-3 rounded-xl border border-[var(--line)] p-3">
        <summary className="min-h-11 cursor-pointer text-sm font-semibold">이전 방식 (목표·원본 검토·게시)</summary>
        <p className="m-0 text-xs text-[var(--ink-3)]">목표를 정하고 원본 항목을 검토해 게시하던 이전 방식입니다. 기억 항목과 연결할 장기기억은 위에서 관리합니다.</p>
        {(selected.state.items.length>0||selected.state.publication)&&<p role="status">{selected.state.goalConfigured===false?'기억 항목 사용 중 · 주제에 따른 원본 검토를 추가할 수 있습니다.':selected.ready?'게시됨 · 새 작업에 사용 가능':'정리할 내용을 검토한 뒤 게시하세요.'}</p>}
        {selected.state.archived?<div className="grid gap-2" data-testid="common-memory-legacy-readonly">
          <p className="m-0 text-xs">보관된 공통기억은 읽기만 할 수 있습니다. 수정하려면 보관을 해제하세요.</p>
          <p className="m-0 text-sm break-words">목표: {selected.state.goal.objective||selected.state.name}</p>
          <h4 className="m-0 text-sm">검토한 규칙 · {selected.itemCount??selected.state.items.length}개</h4>
          {selected.state.items.map((item:any)=><article key={item.id} className="rounded-xl border border-[var(--line)] p-3"><b className="text-sm">{item.title}</b><p className="m-0 whitespace-pre-wrap text-sm">{item.rule}</p></article>)}
          {selected.itemNextOffset!=null&&<button className={button} disabled={busy} onClick={()=>void run(async()=>setSelected(await readPage(sourceOffsets[page]??0,selected.itemNextOffset)))}>다음 규칙 보기</button>}
        </div>:<>
        {goalEditor()}
        {selected.state.goalConfigured!==false&&<details><summary className="min-h-11 cursor-pointer text-sm">출처 검토·게시 관리</summary>
          {!selected.ready&&<button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0||!selected.state.items.length} onClick={()=>void run(()=>mutate('publish'))}>검토한 항목 게시</button>}
          <details><summary className="min-h-11 cursor-pointer text-sm">원본 갱신·보관·이력</summary><div className="flex flex-wrap gap-2"><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>mutate('refresh'))}>새 원본 반영·재검토</button><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>mutate('archive'))}>공통기억 보관</button></div>
          <button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(async()=>setHistory((await api.history(selected.state.id)).revisions))}>이전 게시 이력 보기</button>
          {history.map((revision:any)=><div key={revision.revision_id} className="text-sm">목표 버전 {revision.goalVersion} · {revision.goal.objective} · {revision.created_at}<button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>mutate('restore-draft',{revisionId:revision.revision_id}))}>이 게시본을 재검토 후보로 복구</button></div>)}
          <p className="text-xs">목표·원본 변경 후에는 재검토가 필요합니다. 게시된 이전 기억과 원본은 보존합니다.</p></details>
          <details key={selected.version}><summary className="min-h-11 cursor-pointer font-bold text-sm">원본에서 직접 항목 선택 · {selected.sourceEntryCount??selected.sourceEntries.length}개</summary><div className="mt-2 grid gap-2">{selected.sourceEntries.map((source:CommonMemorySourceEntry)=><button key={`${source.memoryId}:${source.entryId}`} className={button+' text-left'} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>{setEntry(source);setRule(source.excerpt);setReason('');setItemConditions(conditions);setItemId(undefined);}}>{source.title}<span className="block text-xs opacity-70">{source.section} · {knownSources.find(m=>m.memoryId===source.memoryId)?.name??source.memoryId}</span></button>)}</div><div className="mt-2 flex gap-2"><button className={button} disabled={page===0} onClick={()=>void run(async()=>{const next=Math.max(0,page-1);const r=await readPage(sourceOffsets[next]??0,selected.itemOffset??0);setSelected(r);setPage(next);})}>이전 항목</button><button className={button} disabled={busy||!selected.nextOffset} onClick={()=>void run(async()=>{const r=await readPage(selected.nextOffset,selected.itemOffset??0);setSelected(r);setSourceOffsets(old=>[...old.slice(0,page+1),selected.nextOffset]);setPage(p=>p+1);})}>다음 항목</button></div></details>
          {entry&&<fieldset disabled={busy||knowledgeBlocked||!!pending||intents.length>0} className="grid gap-2 border border-[var(--line)] rounded-xl p-3"><legend className="text-sm font-bold">{entry.title} · 목표 관련성 검토</legend><label className="text-sm">공통기억에 남길 규칙<textarea aria-label="공통기억에 남길 규칙" className={input} value={rule} onChange={e=>setRule(e.target.value)} rows={5}/></label><label className="text-sm">이 목표에 필요한 이유<textarea aria-label="이 목표에 필요한 이유" className={input} value={reason} onChange={e=>setReason(e.target.value)}/></label><label className="text-sm">이 규칙의 적용 조건<textarea aria-label="이 규칙의 적용 조건" className={input} value={itemConditions} onChange={e=>setItemConditions(e.target.value)}/></label><button className={button} disabled={!reason.trim()||!rule.trim()} onClick={()=>void run(()=>mutate('review',{itemId,evidence:[{memoryId:entry.memoryId,entryId:entry.entryId,contentHash:entry.contentHash}],rule,reason,conditions:split(itemConditions)}))}>관련성 검토를 저장</button></fieldset>}
          <div className="grid gap-2"><h4 className="m-0 text-sm">목표에 맞춰 검토한 항목 · {selected.itemCount}개</h4><div className="flex gap-2"><button className={button} disabled={busy||(selected.itemOffset??0)===0} onClick={()=>void run(async()=>setSelected(await readPage(sourceOffsets[page]??0,0)))}>처음 공통 항목</button><button className={button} disabled={busy||selected.itemNextOffset===null} onClick={()=>void run(async()=>setSelected(await readPage(sourceOffsets[page]??0,selected.itemNextOffset)))}>다음 공통 항목</button></div>{selected.state.items.map((item:any)=><article key={item.id} className="rounded-xl border border-[var(--line)] p-3"><b className="text-sm">{item.title} · {selected.needsReview.includes(item.id)||item.state==='needs-review'?'재검토 필요':'검토됨'}</b><p className="whitespace-pre-wrap text-sm">{item.rule}</p><p className="text-xs">목표 관련성: {item.reason}</p><div className="flex gap-2"><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>{const source=selected.sourceEntries.find((s:CommonMemorySourceEntry)=>item.evidence.some((e:any)=>e.memoryId===s.memoryId&&e.entryId===s.entryId));if(source){setEntry(source);setRule(item.rule);setReason(item.reason);setItemConditions(item.conditions.join('\n'));setItemId(item.id);}else{const ref=item.evidence[0];void run(async()=>{const r=await api.readSource(selected.state.id,ref.memoryId,ref.entryId,ref.contentHash,selected.scopeId);setEntry(r.entry);setRule(item.rule);setReason(item.reason);setItemConditions(item.conditions.join('\n'));setItemId(item.id);});}}}>규칙 수정·재검토</button><button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>mutate('remove-item',{itemId:item.id}))}>게시 후보에서 제외</button></div></article>)}</div>
          {selected.state.publication&&<details><summary className="min-h-11 cursor-pointer text-sm">적용 결과 기록·개선 근거</summary><fieldset disabled={busy||knowledgeBlocked||!!pending||intents.length>0} className="grid gap-2"><legend className="text-sm font-bold">실제 적용 점검·개선 근거</legend><p className="text-xs">실제 작업·검사 결과를 기록합니다. 회상만으로 적용 성공을 판정하지 않습니다.</p><div>{selected.state.publication.items.map((item:any)=><label key={item.id} className="flex min-h-11 gap-2 text-sm"><input type="checkbox" checked={appliedIds.includes(item.id)} onChange={e=>setAppliedIds(ids=>e.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id))}/>실제 적용한 항목: {item.title}</label>)}</div><input aria-label="공통기억 적용 작업" className={input} value={task} onChange={e=>setTask(e.target.value)} placeholder="어떤 작업에 적용했나요?"/><select aria-label="공통기억 적용 결과" className={input} value={outcome} onChange={e=>setOutcome(e.target.value)}><option value="observed">적용 관찰</option><option value="passed">관련 검사 통과</option><option value="failed">실패·개선 필요</option><option value="not-applied">적용하지 못함</option></select><input aria-label="관련 검사 식별자" className={input} value={checkId} onChange={e=>setCheckId(e.target.value)} placeholder="통과를 기록할 때 실제 검사 식별자"/><textarea aria-label="공통기억 적용 근거" className={input} value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder="검사·관찰 근거와 오적용·누락 내용"/><button className={button} disabled={!appliedIds.length||!task.trim()||!evidence.trim()||outcome==='passed'&&!checkId.trim()} onClick={()=>void run(async()=>{const pub=selected.state.publication;await sendMutation({operation:'report',input:{groupId:selected.state.id,application:{id:commonMemoryUuid(),groupId:selected.state.id,revisionId:pub.id,goalVersion:pub.goalVersion,itemIds:appliedIds,task,outcome:outcome as any,evidence,checkId:checkId||undefined,recordedAt:new Date().toISOString()},scopeId:selected.scopeId}});setNotice('적용 근거를 기록했습니다. 실패·누락을 규칙 수정과 다음 검토에 반영하세요.');})}>적용 근거 기록</button>{selected.applications.map((a:any)=><p key={a.id} className="text-xs">{a.outcome} · {a.task} · {a.evidence}</p>)}</fieldset></details>}
        </details>}
        </>}
      </details>}
      {selected?.state.archived&&<button className={button} disabled={busy||knowledgeBlocked||!!pending||intents.length>0} onClick={()=>void run(()=>mutate('unarchive'))}>보관 해제 후 검토</button>}
    </div>}
  </section>;
}

export function ProjectCommonMemoryChoice({goal,onGoalChange,selectedIds,onSelectedIdsChange,client=defaultApi}:{client?:CommonMemoryClient;goal:string;onGoalChange:(goal:string)=>void;selectedIds:string[];onSelectedIdsChange:(ids:string[],publications?:CommonMemorySelection[])=>void}){
  const api=client;const [result,setResult]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);const request=useRef(0);
  return <section className="grid gap-2" data-testid="project-common-memory-choice"><label className="text-sm text-[var(--ink)]">무엇을 만들까요?<textarea aria-label="무엇을 만들까요?" className={input} value={goal} onChange={e=>{request.current++;onGoalChange(e.target.value);onSelectedIdsChange([],[]);setResult(null);setError('');}} placeholder="예: SwiftUI로 아이폰 운전 연습 게임 만들기"/></label><p className="m-0 text-xs text-[var(--ink-3)]">목표를 입력하면 시작에 사용할 공통기억을 추천받을 수 있습니다. 원하는 기억만 선택하세요.</p><button className={button} disabled={busy||!goal.trim()} onClick={()=>{setBusy(true);setError('');const token=++request.current;void api.recommend(goal).then(value=>{if(request.current===token)setResult(value);}).catch(e=>{if(request.current===token)setError(e.message);}).finally(()=>setBusy(false));}}>{busy?'추천 확인 중…':'목표에 맞는 공통기억 추천'}</button>{error&&<p role="alert" className="text-sm text-[var(--danger)]">{error}</p>}{result&&<div className="grid gap-2">{result.recommendations.length===0&&<p className="text-sm">{result.scanComplete&&result.blocked.length===0?'현재 목표의 검색 조건에 맞는 게시된 공통기억 후보가 없습니다.':'현재 확인한 후보에서 추천을 확정하지 못했습니다. 아래 원본 검토 상태를 확인하세요.'}</p>}{result.recommendations.map((r:any)=><label key={r.groupId} className="rounded-lg border border-[var(--line)] p-3 text-sm"><span className="flex gap-2"><input type="checkbox" checked={selectedIds.includes(r.groupId)} onChange={e=>{const ids=e.target.checked?[...selectedIds,r.groupId]:selectedIds.filter(id=>id!==r.groupId);onSelectedIdsChange(ids,result.recommendations.filter((c:any)=>ids.includes(c.groupId)).map((c:any)=>({groupId:c.groupId,revisionId:c.revisionId,goalVersion:c.goalVersion,...(c.scopeId?{scopeId:c.scopeId}:{})})));}}/><b>{r.name}</b></span><span className="block mt-1">{r.goal.objective}</span><span className="block text-xs mt-1">관련 SDK: {(r.goal.sdkModules??[]).join(', ')||'지정 없음'} · {r.reason} · 적용 조건: {r.conditions.join(' / ')||'목표와 작업 조건을 확인하세요.'}</span></label>)}{!result.scanComplete&&<p className="text-xs">추천은 관련성 상위 후보를 제한해 확인한 결과입니다. 전체 목록도 확인할 수 있습니다.</p>}{result.blocked.map((r:any)=><p key={r.groupId} className="text-xs">{r.name}: {r.reason}</p>)}</div>}</section>;
}

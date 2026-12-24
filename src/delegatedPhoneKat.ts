import {PhonePilotError} from './delegatedPhonePilotHost';
import {KAT_CLOUD_KEY_MAX_LENGTH,type KatCloudConnection,type KatCloudGroup,type KatDialField,type KatDialForm,type KatDialReceipt} from './delegatedPhonePilotProtocol';
import {boundedVoiceResponse} from './voiceRealtimeProvider';

const gateway = 'https://studio-gateway.zerocall.kr';
/** The KAT key's keychain item; the 인증키 백업 파일 (src/deviceKeyBackupSources.ts) reads and writes the same one. */
export const KAT_CLOUD_KEYCHAIN = {service:'com.agentstoz.call.kat-cloud.v1',name:'api-key'} as const;
const keychain = KAT_CLOUD_KEYCHAIN;
const groupLimit = 20;
const identifier = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const requestIdPattern = /^[a-zA-Z0-9_-]{1,128}$/;

interface KeyStore {
  get(): Promise<string | null>;
  set(key: string): Promise<void>;
  remove(): Promise<void>;
}

const macKeychain: KeyStore = {
  get: async () => await Bun.secrets.get(keychain) ?? null,
  set: async value => { await Bun.secrets.set({...keychain,value}); },
  remove: async () => { await Bun.secrets.delete(keychain); },
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function groupId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function createDelegatedPhoneKat(store: KeyStore = macKeychain, request: typeof fetch = fetch) {
  // One KAT request at a time. A request that arrives while another runs waits its turn (an automatic status check
  // must not make a manual click fail with "in progress"); a deep queue is refused instead of growing.
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  const serial = <T,>(busyCopy: string, run: () => Promise<T>): Promise<T> => {
    if (waiting >= 4) return Promise.reject(new PhonePilotError(busyCopy));
    waiting++;
    const next = tail.then(run).finally(() => { waiting--; });
    tail = next.then(() => {}, () => {});
    return next;
  };
  let dialForm: {key:string;expires:number;form:KatDialForm; groups:number[]} | undefined;
  let receipt: {key:string;groupId:number|undefined;value:KatDialReceipt} | undefined;

  async function mcp(key:string,method:'tools/list'|'tools/call',params:Record<string,unknown>) {
    const id = crypto.randomUUID();
    const response = await request(gateway+'/mcp',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'x-api-key':key,'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id,method,params}),
    });
    const payload = record(await boundedVoiceResponse(response,256*1024).then(JSON.parse).catch(()=>undefined));
    if (!response.ok || payload?.id !== id || payload.jsonrpc !== '2.0') throw Error('KAT MCP response');
    return record(payload.result);
  }

  async function loadDialForm():Promise<KatDialForm> {
    dialForm = undefined;
    const key=await store.get();
    if (!key) throw new PhonePilotError('KAT Cloud API 키를 먼저 저장하세요.');
    const groups=await authenticate(key);
    if (!groups.length) throw new PhonePilotError('KAT Cloud에서 이 API 키에 발신 그룹을 연결하세요.');
    const tools=await mcp(key,'tools/list',{}).catch(()=>undefined);
    const entries=Array.isArray(tools?.tools)?tools.tools.map(record):[];
    const matches=entries.filter(entry=>entry?.name==='create_ai_outbound_call');
    const schema=matches.length===1?record(matches[0]?.inputSchema):undefined;
    const properties=record(schema?.properties);
    const required=schema?.required??[];
    if (schema?.type!=='object'||!properties||!Object.hasOwn(properties,'idempotencyKey')||
      !Array.isArray(required)||required.some(name=>typeof name!=='string'||!Object.hasOwn(properties,name))||
      Object.keys(properties).length>30) {
      throw new PhonePilotError('KAT Cloud에서 이 키의 발신 도구를 확인하지 못했습니다. 그룹의 AI 발신 권한을 확인하세요.');
    }
    const fields:KatDialField[]=[];
    for (const [name,definition] of Object.entries(properties)) {
      if (name==='idempotencyKey') continue;
      if (!identifier.test(name)||name==='constructor'||name==='prototype') throw new PhonePilotError('KAT Cloud의 발신 항목을 읽을 수 없습니다.');
      const def=record(definition);
      const type=def?.type;
      const supported=type==='string'||type==='number'||type==='integer'||type==='boolean'||type==='object'||type==='array';
      fields.push({
        name,title:typeof def?.title==='string'?def.title.slice(0,100):name,
        description:typeof def?.description==='string'?def.description.slice(0,350):undefined,
        type:name==='groupId'?'integer':supported?type:'json',required:required.includes(name)||(name==='groupId'&&groups.length>1),
        ...(name==='groupId'?{group:true}:{}),
      });
    }
    if (groups.length>1&&!fields.some(field=>field.group)) {
      throw new PhonePilotError('KAT Cloud 발신 도구에서 그룹을 지정할 수 없습니다. 발신 그룹 하나가 연결된 키를 사용하세요.');
    }
    const visibleGroups=groups.slice(0,groupLimit);
    const agents=fields.some(field=>field.name==='agentId')?await Promise.all(visibleGroups.map(async group=>{
      const reply=await read(`/group/${group}/agent?direction=OUTBOUND`,key,AbortSignal.timeout(5000)).catch(()=>undefined);
      if (!Array.isArray(reply?.result))return [];
      return reply.result.slice(0,20).flatMap(item=>{
        const agent=record(item),id=agent?.id??agent?.agentId;
        if (!groupId(id)||agent?.direction!=='OUTBOUND'||agent.status!=='ACTIVE')return [];
        return [{groupId:group,id,name:typeof agent.name==='string'?agent.name.slice(0,100):String(id)}];
      });
    })): [];
    const form={token:crypto.randomUUID(),fields,groups:visibleGroups,agents:agents.flat()};
    dialForm={key,expires:Date.now()+5*60_000,form,groups:visibleGroups};
    return form;
  }

  async function dial(token:unknown,values:unknown):Promise<KatDialReceipt> {
    const review=dialForm;
    const input=record(values);
    if (!review||token!==review.form.token||review.expires<Date.now()||!input||Object.keys(input).length>30) {
      throw new PhonePilotError('발신 양식이 만료되었습니다. 다시 불러와 확인하세요.');
    }
    const fields=review.form.fields;
    if (fields.some(field=>field.required&&!Object.hasOwn(input,field.name))||
      fields.some(field=>Object.hasOwn(input,field.name)&&!matchesKatType(field.type,input[field.name]))||
      Object.keys(input).some(name=>!fields.some(field=>field.name===name))||JSON.stringify(input).length>12_000) {
      throw new PhonePilotError('KAT Cloud 발신 항목을 확인하세요.');
    }
    const groupId=typeof input.groupId==='number'?input.groupId:undefined;
    if (Object.hasOwn(input,'groupId')&&(groupId===undefined||!review.groups.includes(groupId))) {
      throw new PhonePilotError('이 키에 연결된 KAT Cloud 그룹을 선택하세요.');
    }
    if ((await store.get())!==review.key) throw new PhonePilotError('KAT Cloud API 키가 변경되었습니다. 발신 양식을 다시 불러오세요.');
    if (receipt?.value.phase==='unknown') throw new PhonePilotError('이전 요청의 접수 결과를 KAT Cloud에서 확인한 뒤 새로 발신하세요.');
    dialForm=undefined;
    const value:KatDialReceipt={phase:'unknown'};
    receipt={key:review.key,groupId,value};
    const args={...input,idempotencyKey:review.form.token};
    const result=await mcp(review.key,'tools/call',{name:'create_ai_outbound_call',arguments:args}).catch(()=>undefined);
    const details=toolDetails(result);
    if (typeof details?.requestId==='string'&&requestIdPattern.test(details.requestId)&&result?.isError!==true) {
      value.phase='accepted';value.requestId=details.requestId;
    } else if (result?.isError===true && result.content instanceof Array &&
      result.content.some(content=>typeof content?.text==='string'&&/^\s*(AU017|AG002|PK004|AU011)\b/.test(content.text))) {
      value.phase='rejected';
    }
    return value;
  }

  async function result() {
    if (!receipt?.value.requestId) throw new PhonePilotError('조회할 KAT Cloud 발신 요청 번호가 없습니다.');
    const {key,groupId,value}=receipt;
    if ((await store.get())!==key) throw new PhonePilotError('이 발신에 사용한 API 키가 변경되었습니다.');
    const answer=await mcp(key,'tools/call',{name:'get_ai_outbound_call',arguments:{
      requestId:value.requestId,...(groupId===undefined?{}:{groupId}),
    }}).catch(()=>undefined);
    const details=toolDetails(answer);
    if (!details||answer?.isError===true) throw new PhonePilotError('KAT Cloud 통화 상태를 확인하지 못했습니다.');
    const status=details.callStatus??details.status??details.state;
    return {status:typeof status==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(status)?status:null};
  }

  async function read(path: string, key: string, signal: AbortSignal) {
    const response = await request(gateway + path, {
      method:'GET', headers:{'x-api-key':key,Accept:'application/json'}, redirect:'error', signal,
    });
    const body = record(await boundedVoiceResponse(response,256 * 1024).then(JSON.parse).catch(() => undefined));
    return {status:response.status,code:body?.code,result:response.ok && body?.code === '0' ? body.result : undefined};
  }

  async function authenticate(key: string): Promise<number[]> {
    const error = 'KAT Cloud 인증 응답을 확인할 수 없습니다. 잠시 후 다시 시도하세요.';
    const response = await read('/auth-check',key,AbortSignal.timeout(5000))
      .catch(() => { throw new PhonePilotError(error); });
    if (response.status === 401 || response.status === 403) {
      throw new PhonePilotError('KAT Cloud에서 API 키를 거부했습니다. 콘솔에서 키를 확인하세요.');
    }
    if (response.status === 429) throw new PhonePilotError('KAT Cloud 요청 한도에 도달했습니다. 잠시 후 다시 시도하세요.');
    const ids = record(response.result)?.groupIdList;
    if (!Array.isArray(ids) || !ids.every(groupId)) throw new PhonePilotError(error);
    return [...new Set<number>(ids)];
  }

  async function listGroup(id: number, key: string, signal: AbortSignal): Promise<KatCloudGroup> {
    try {
      const {status,code,result} = await read(`/group/${id}/agent?direction=OUTBOUND`,key,signal);
      if (status === 403 && code === 'AU017') return {id,state:'plan-required'};
      if (status === 403 && code === 'AG002') return {id,state:'ai-disabled'};
      if (Array.isArray(result)) {
        const agents = result.map(record);
        if (agents.every(agent => agent?.direction === 'OUTBOUND' && (agent.status === 'ACTIVE' || agent.status === 'DISABLED'))) {
          return {id,state:'listed',agents:agents.length,active:agents.filter(agent => agent?.status === 'ACTIVE').length};
        }
      }
    } catch {
      // A list failure does not invalidate a successfully authenticated key.
    }
    return {id,state:'unavailable'};
  }

  return {
    outbound(input:Record<string,unknown>) { return serial('KAT Cloud 요청이 진행 중입니다.',async () => {
      try {
        if (input.action==='kat.dial-form'&&Object.keys(input).length===1) return await loadDialForm();
        if (input.action==='kat.dial'&&Object.keys(input).length===3) return await dial(input.token,input.values);
        if (input.action==='kat.call-status'&&Object.keys(input).length===1) return await result();
        if (input.action==='kat.clear-unknown'&&Object.keys(input).length===1&&receipt?.value.phase==='unknown') {
          receipt=undefined;
          return {cleared:true};
        }
        if (input.action==='kat.call-receipt'&&Object.keys(input).length===1) return {receipt:receipt?.value??null};
        throw new PhonePilotError('KAT Cloud 발신 요청을 확인하세요.');
      } catch (error) {
        if (error instanceof PhonePilotError) throw error;
        throw new PhonePilotError('KAT Cloud 요청을 처리하지 못했습니다. 저장된 키와 권한을 확인하세요.');
      }
    }); },
    async perform(input: Record<string, unknown>): Promise<KatCloudConnection> {
      const action = input.action;
      const candidate = action === 'kat.save' && typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
      const valid = action === 'kat.save'
        ? Object.keys(input).length === 2 && candidate.length <= KAT_CLOUD_KEY_MAX_LENGTH && /^[\x21-\x7e]+$/.test(candidate)
        : Object.keys(input).length === 1 && (action === 'kat.status' || action === 'kat.check' || action === 'kat.remove');
      if (!valid) throw new PhonePilotError('KAT Cloud API 키와 요청 내용을 확인하세요.');
      return serial('KAT Cloud 확인이 진행 중입니다. 잠시 후 다시 시도하세요.',async () => {
      try {
        if (action === 'kat.remove') {
          dialForm=undefined;
          await store.remove();
          if (await store.get() !== null) throw new Error('Keychain delete failed');
          return {configured:false};
        }
        const key = candidate || await store.get();
        if (!key || action === 'kat.status') return {configured:!!key};
        const ids = await authenticate(key);
        if (action === 'kat.save') {
          dialForm=undefined;
          await store.set(key);
          if (await store.get() !== key) throw new Error('Keychain save failed');
        }
        const signal = AbortSignal.timeout(5000);
        const groups = await Promise.all(ids.slice(0,groupLimit).map(id => listGroup(id,key,signal)));
        return {configured:true,groups,remainingGroups:ids.length - groups.length};
      } catch (error) {
        if (error instanceof PhonePilotError) throw error;
        throw new PhonePilotError('Mac 키체인에서 KAT Cloud API 키를 처리하지 못했습니다. 키체인 상태를 확인하세요.');
      }
      });
    },
  };
}

function toolDetails(result:Record<string,unknown>|undefined):Record<string,unknown>|undefined {
  const structured=record(result?.structuredContent);
  if (structured) return record(structured.result)??structured;
  if (!Array.isArray(result?.content)||result.content.length!==1) return undefined;
  const block=record(result.content[0]);
  if (block?.type!=='text'||typeof block.text!=='string') return undefined;
  try { const parsed=record(JSON.parse(block.text)); return record(parsed?.result)??parsed; }
  catch { return undefined; }
}

function matchesKatType(type:KatDialField['type'],value:unknown):boolean {
  switch(type) {
    case 'json': return value!==undefined;
    case 'integer': return Number.isSafeInteger(value);
    case 'number': return typeof value==='number'&&Number.isFinite(value);
    case 'array': return Array.isArray(value);
    case 'object': return !!record(value);
    default: return typeof value===type;
  }
}

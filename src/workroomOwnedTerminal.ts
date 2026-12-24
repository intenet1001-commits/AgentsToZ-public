import {createHash, randomUUID} from 'node:crypto';
import {WorkroomPtyOwnerRefusal} from './workroomPtyOwner';
import type {WorkroomPtyRegistry} from './workroomPtyRegistry';

type Attached = Awaited<ReturnType<WorkroomPtyRegistry['attach']>>;
/** `prepare` is optional so a connection without it (an older fixture) still writes through `request`. */
type Connection = Omit<Attached,'prepare'> & Partial<Pick<Attached,'prepare'>>;
type Chunk = {seq:number; text:string};
const MAX_BURST_PAGES = 8;
const POLL_MS = 225;
const IDLE_POLL_MS = 800;

export function ownedWorkroomRequestId(requestId:string) {
  const hex=createHash('sha256').update('agentstoz-owned-start/v1\0').update(requestId).digest('hex');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-');
}

function grid(status: Record<string, unknown>): {cols:number;rows:number} {
  const {cols,rows}=status;
  if (status.answersTerminalQueries!==true || status.stableChunks!==true
    || typeof cols!=='number'||!Number.isInteger(cols)||cols<20||cols>300
    || typeof rows!=='number'||!Number.isInteger(rows)||rows<5||rows>150)
    throw Error('워크룸의 현재 터미널 크기와 재연결 방식을 확인하지 못했습니다.');
  return {cols,rows};
}

/** One controller's live view of the original PTY. Releasing this view never signals the CLI. */
export class WorkroomOwnedTerminal {
  readonly pid: number;
  readonly size: {cols:number;rows:number};
  readonly exited: Promise<number>;
  #end!: (code:number)=>void;
  #cursor=0;
  replaced=false;
  #closed=false;
  #pending?:Promise<boolean>;
  #timer?:ReturnType<typeof setTimeout>;
  #delay=POLL_MS;
  constructor(readonly connection:Connection, private readonly receive:(chunks:Chunk[],truncated:boolean)=>void) {
    this.pid=connection.childPid;
    this.size=grid(connection.status);
    this.exited=new Promise(resolve=>{this.#end=resolve;});
  }
  start() {
    const poll=async()=>{
      if(this.#closed)return;
      const updated=await this.refresh();
      this.#delay=updated?POLL_MS:Math.min(IDLE_POLL_MS, this.#delay+POLL_MS);
      if(!this.#closed){this.#timer=setTimeout(poll,this.#delay);this.#timer.unref();}
    };
    void poll();
  }
  refresh():Promise<boolean> {
    if(this.#closed)return Promise.resolve(false);
    return this.#pending??=(this.#read().finally(()=>{this.#pending=undefined;}));
  }
  async #read() {
    let updated=false;
    try {
      for(let page=0;page<MAX_BURST_PAGES&&!this.#closed;page++){
        const response=await this.connection.request({operation:'read',after:this.#cursor,stable:true});
        if(this.#closed)return updated;
        if(!Array.isArray(response.chunks))throw Error('워크룸 터미널 출력 형식을 확인하지 못했습니다.');
        const chunks:Chunk[]=[];
        let after=this.#cursor;
        for(const chunk of response.chunks){
          if(!chunk||!Number.isSafeInteger(chunk.seq)||chunk.seq<=after||typeof chunk.text!=='string')
            throw Error('워크룸 터미널 출력 순서를 확인하지 못했습니다.');
          chunks.push({seq:chunk.seq,text:chunk.text});after=chunk.seq;
        }
        if(response.nextCursor!==after)throw Error('워크룸 터미널 출력 위치를 확인하지 못했습니다.');
        if(chunks.length){this.receive(chunks,response.truncated===true);this.#cursor=after;updated=true;}
        if(response.hasMore===true)continue;
        if(typeof response.exitCode==='number'){this.close();this.#end(response.exitCode);}
        break;
      }
    }catch(error){
      if(error instanceof WorkroomPtyOwnerRefusal && error.message==='controller-replaced') {
        this.replaced=true;
        this.close();
        this.#end(-1);
      }
      // Transient transport and registration proof failures do not establish a process exit.
    }
    return updated;
  }
  async write(data:string, requestId:string=randomUUID(), beforeEffect?:()=>void) {
    const prepared=await this.prepareWrite(data,requestId);
    beforeEffect?.();
    prepared.commit();
    return prepared.confirmed();
  }
  /**
   * An input write in two steps (2026-12-20, owned Workrooms driven by the phone and MCP): `prepareWrite` proves the checkout
   * and account (async), then `commit()` sends synchronously and returns the byte count, so a caller's effect gate keeps its
   * synchronous check-then-effect with nothing awaited between them. `confirmed()` is the owner's answer (or its receipt).
   * An uncommitted preparation sends nothing.
   */
  async prepareWrite(data:string, requestId:string) {
    if(this.#closed)throw Error('워크룸 제어 연결이 종료되었습니다.');
    const operation={operation:'write' as const,requestId,data};
    const send=this.connection.prepare?await this.connection.prepare(operation):()=>this.connection.request(operation);
    const bytes=Buffer.byteLength(data);
    let sent:Promise<number>|undefined;
    return {
      commit:():number=>{
        if(sent)throw Error('같은 워크룸 쓰기를 두 번 보낼 수 없습니다.');
        if(this.#closed)throw Error('워크룸 제어 연결이 종료되었습니다.');
        sent=this.#confirm(send(),requestId,bytes);
        sent.catch(()=>{});
        return bytes;
      },
      confirmed:():Promise<number>=>sent??Promise.reject(Error('보내지 않은 워크룸 쓰기입니다.')),
    };
  }
  async #confirm(answer:Promise<any>, requestId:string, bytes:number) {
    let reply;
    try {
      reply=await answer;
    } catch(error) {
      if(error instanceof WorkroomPtyOwnerRefusal)throw error;
      const receipt=await this.connection.request({operation:'receipt',requestId}).catch(()=>null);
      if(receipt?.state!=='written')throw error;
      reply=receipt;
    }
    if(reply.state!=='written')throw Error('워크룸 쓰기의 완료를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.');
    return bytes;
  }
  async resize(cols:number,rows:number,beforeEffect?:()=>void) {
    if(this.#closed)throw Error('워크룸 제어 연결이 종료되었습니다.');
    const result=await this.connection.request({operation:'resize',cols,rows},beforeEffect);
    if(result.resized!==true)throw Error('워크룸 크기 변경을 확인하지 못했습니다.');
  }
  async terminate() {
    if(this.#closed)return;
    await this.connection.request({operation:'close'});
    await this.refresh();
  }
  close() {
    this.#closed=true;
    clearTimeout(this.#timer);
  }
}

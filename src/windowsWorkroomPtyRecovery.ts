import {randomUUID} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {HOST_CLI_ACCOUNT_ID} from './cliAccountProtocol';
import {ComputerUseLinkError,type ComputerUseMainLink} from './computerUseMainLink';
import {confirmWorkroomPtyProof,validWorkroomPtySubject,workroomPtyFingerprint,
  type WorkroomPtyProof,type WorkroomPtyLaunch,type WorkroomPtyLaunchRegistry,type WorkroomPtyRegistrationProof,type WorkroomPtySubject} from './workroomPtyRegistry';
import {isRetryableWorkroomPtyStatusError,WorkroomPtyOwnerRefusal,type WorkroomPtyOperation,type WorkroomPtyOwnerReply} from './workroomPtyOwner';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function registration(value: unknown): WorkroomPtyRegistrationProof {
  if (!object(value) || Object.keys(value).length !== 10 || typeof value.ownerId !== 'string' || !uuid.test(value.ownerId)
      || typeof value.targetFingerprint !== 'string' || !digest.test(value.targetFingerprint)
      || typeof value.accountFingerprint !== 'string' || !digest.test(value.accountFingerprint)
      || typeof value.launchFingerprint !== 'string' || !digest.test(value.launchFingerprint)) throw Error('워크룸 연결 기록을 확인하지 못했습니다.');
  const record = {...value,version:1} as unknown as WorkroomPtyRegistrationProof;
  if (!validWorkroomPtySubject(record) || value.sessionFingerprint !== workroomPtyFingerprint(record))
    throw Error('워크룸 연결 기록이 원래 실행과 다릅니다.');
  return record;
}

class WorkroomOwnerNotPublished extends WorkroomPtyOwnerRefusal {}

export class WindowsWorkroomPtyRecovery implements WorkroomPtyLaunchRegistry {
  constructor(private readonly link: Pick<ComputerUseMainLink, 'request'>) {}

  async #send(input: Record<string,unknown>, timeoutMs?: number) {
    try {
      const result = await this.link.request(input, timeoutMs === undefined ? undefined : {timeoutMs});
      if (result.success === true) return result;
      if (result.code === 'independent-launch-unavailable')
        throw new WorkroomPtyOwnerRefusal('이 Windows 환경에서는 독립 워크룸을 시작할 수 없습니다.');
      if (result.code === 'launch-already-reserved')
        throw new WorkroomPtyOwnerRefusal('이미 예약한 Windows 워크룸입니다. 같은 세션의 연결을 다시 확인하세요.');
      if (result.code === 'owner-not-found') throw new WorkroomOwnerNotPublished();
      if (result.code === 'status-unavailable') throw new DOMException('Workroom read unavailable','TimeoutError');
      throw new WorkroomPtyOwnerRefusal('등록한 Windows 워크룸 연결을 확인하지 못했습니다.');
    } catch (error) {
      if (error instanceof ComputerUseLinkError && (error.code === 'outcome-unknown' || error.code === 'queue-timeout'))
        throw new DOMException('Workroom read unavailable','TimeoutError');
      throw error;
    }
  }

  async #lookup(sessionId: string) {
    const result = await this.#send({operation:'workroom-lookup',sessionId});
    const record = registration(result.subject);
    if (record.sessionId !== sessionId) throw Error('선택한 Windows 워크룸과 연결 기록이 다릅니다.');
    return record;
  }

  async hasReservation(sessionId: string) {
    const result = await this.#send({operation:'workroom-reservation',sessionId});
    if (typeof result.reserved !== 'boolean') throw Error('Windows 워크룸 예약 상태를 확인하지 못했습니다.');
    return result.reserved;
  }

  async #owner(record: WorkroomPtyRegistrationProof, request: WorkroomPtyOperation, controllerId: string|null) {
    const result = await this.#send({operation:'workroom-owner-request',sessionId:record.sessionId,
      sessionFingerprint:workroomPtyFingerprint(record),request,controllerId});
    const {reply} = result;
    if (!object(reply) || reply.protocol !== 'workroom-pty-owner-v1' || reply.ownerId !== record.ownerId || typeof reply.status !== 'number')
      throw Error('Windows 워크룸의 실행자를 확인하지 못했습니다.');
    if (reply.status !== 200) throw new WorkroomPtyOwnerRefusal(typeof reply.error === 'string' ? reply.error : '원래 워크룸이 요청을 거절했습니다.');
    return reply as WorkroomPtyOwnerReply;
  }

  async #status(record: WorkroomPtyRegistrationProof) {
    const status = await this.#owner(record,{operation:'status'},null);
    const {ownerPid,childPid,controllerEpoch} = status;
    if (status.sessionFingerprint !== workroomPtyFingerprint(record) || status.closing !== false || status.exitCode !== null
        || typeof ownerPid !== 'number' || !Number.isSafeInteger(ownerPid) || ownerPid < 1
        || typeof childPid !== 'number' || !Number.isSafeInteger(childPid) || childPid < 1
        || typeof controllerEpoch !== 'number' || !Number.isSafeInteger(controllerEpoch) || controllerEpoch < 0 || controllerEpoch >= Number.MAX_SAFE_INTEGER)
      throw Error('원래 Windows 워크룸이 실행 중인지 확인하지 못했습니다.');
    return {status,ownerPid,childPid,controllerEpoch};
  }

  async *discoverPages(verify: WorkroomPtyProof, active = () => true,
    retry?: {sessionIds: ReadonlySet<string>|undefined;unavailable:(sessionId:string)=>void}) {
    const inspect = async (record: WorkroomPtyRegistrationProof) => {
      if (!active()) return null;
      try {
        confirmWorkroomPtyProof(record,await verify(record));
        if (!active()) return null;
        await this.#status(record);
        return record;
      } catch (error) {
        if (isRetryableWorkroomPtyStatusError(error)) retry?.unavailable(record.sessionId);
        return null;
      }
    };
    if (retry?.sessionIds) {
      for (const id of retry.sessionIds) {
        if (!active()) return;
        try {
          const record = await inspect(await this.#lookup(id));
          yield record ? [record] : [];
        } catch (error) {
          if (isRetryableWorkroomPtyStatusError(error)) retry.unavailable(id);
          yield [];
        }
      }
      return;
    }
    let reset = true;
    while (active()) {
      const response = await this.#send({operation:'workroom-catalog',reset});
      if (!Array.isArray(response.subjects) || response.subjects.length > 8 || typeof response.more !== 'boolean')
        throw Error('Windows 워크룸 연결 목록을 확인하지 못했습니다.');
      const page:WorkroomPtySubject[] = [];
      for (const value of response.subjects) {
        if (!active()) return;
        try {
          const record = await inspect(registration(value));
          if (record) page.push(record);
        } catch { /* A malformed record cannot block another Workroom. */ }
      }
      if (active()) yield page;
      if (!response.more) return;
      reset = false;
    }
  }

  async canLaunch(): Promise<boolean> {
    const result = await this.#send({operation:'workroom-launch-support'});
    return result.supported === true;
  }

  async launch(input: WorkroomPtyLaunch, verify: WorkroomPtyProof) {
    const {context, argv, env, launchFingerprint} = input;
    const {summary, targetFingerprint, accountFingerprint} = context;
    if (summary.agent !== 'codex' && summary.agent !== 'claude') throw Error('이 CLI의 워크룸 재연결을 지원하지 않습니다.');
    if (!launchFingerprint || summary.state !== 'running' || !isAbsolute(context.cwd) || !isAbsolute(argv[0] ?? ''))
      throw Error('Windows 워크룸의 실행 정보를 확인하지 못했습니다.');
    const ownerId = randomUUID();
    const subject = {sessionId: summary.id, targetId: summary.targetId, agent: summary.agent,
      accountId: summary.accountId ?? HOST_CLI_ACCOUNT_ID, createdAt: summary.createdAt,
      targetFingerprint, accountFingerprint, launchFingerprint};
    const record = {version:1 as const, ownerId, ...subject};
    if (!validWorkroomPtySubject(subject)) throw Error('Windows 워크룸의 실행 정보를 확인하지 못했습니다.');
    confirmWorkroomPtyProof(record, context);
    confirmWorkroomPtyProof(record, await verify(subject));
    input.beforeSpawn?.();
    const outcome = await this.#send({operation:'workroom-launch',subject,ownerId,
      worker:{cwd:context.cwd,argv,env,cols:summary.cols,rows:summary.rows}}, 20_000);
    if (outcome.admitted !== true) throw Error('Windows 워크룸의 시작 접수를 확인하지 못했습니다.');

    const deadline = Date.now() + 8_000;
    for (;;) {
      confirmWorkroomPtyProof(record, await verify(subject));
      try {
        const live = await this.#status(record);
        return this.#claim(record, live, verify);
      } catch (error) {
        if (!(error instanceof WorkroomOwnerNotPublished) && !isRetryableWorkroomPtyStatusError(error)) throw error;
        if (Date.now() >= deadline) throw Error('Windows 워크룸 시작 결과를 확인하지 못했습니다. 같은 세션의 연결을 다시 확인하세요.');
        await Bun.sleep(100);
      }
    }
  }

  async attach(sessionId:string,verify: WorkroomPtyProof) {
    const record=await this.#lookup(sessionId);
    const check=async()=>confirmWorkroomPtyProof(record,await verify(record));
    await check();
    return this.#claim(record, await this.#status(record), verify);
  }

  async #claim(record: WorkroomPtyRegistrationProof, live: {status:WorkroomPtyOwnerReply;ownerPid:number;childPid:number;controllerEpoch:number}, verify: WorkroomPtyProof) {
    const check=async()=>confirmWorkroomPtyProof(record,await verify(record));
    const sessionId=record.sessionId;
    const controllerId=randomUUID();
    const request=(op:WorkroomPtyOperation)=>this.#owner(record,op,controllerId);
    const claim={operation:'claim',expectedEpoch:live.controllerEpoch,controllerId} as const;
    await check();
    let response;
    try { response=await request(claim); }
    catch (error) {
      if (error instanceof WorkroomPtyOwnerRefusal) throw error;
      await check();
      const current=await this.#status(record);
      if (current.ownerPid!==live.ownerPid||current.childPid!==live.childPid||
          (current.controllerEpoch!==live.controllerEpoch&&current.controllerEpoch!==live.controllerEpoch+1)) throw error;
      response=await request(claim);
    }
    if(response.controllerEpoch!==live.controllerEpoch+1)throw Error('Windows 워크룸의 제어권 승계를 확인하지 못했습니다.');
    return {sessionId,ownerPid:live.ownerPid,childPid:live.childPid,status:live.status,
      epoch:live.controllerEpoch+1,launchFingerprint:record.launchFingerprint,
      request:async(op:Exclude<WorkroomPtyOperation,{operation:'claim'}>,beforeEffect?:()=>void)=>{
        await check();
        beforeEffect?.();
        const result=await request(op);
        if(op.operation==='read')await check();
        return result;
      },
      // Same as the Mac registry: the proof first, then a synchronous send for the caller's effect gate.
      prepare:async(op:Extract<WorkroomPtyOperation,{operation:'write'}>)=>{
        await check();
        return ()=>request(op);
      },
    };
  }
}

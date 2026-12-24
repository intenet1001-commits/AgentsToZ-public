import {randomUUID} from 'node:crypto';

const targets = ['upper', 'right', 'left'] as const;
export type LiveHandsTarget = typeof targets[number];
type Target = LiveHandsTarget;
type Color = 'slate' | 'blue';
const labels: Record<Target, string> = {upper:'위쪽 도형', right:'오른쪽 도형', left:'왼쪽 도형'};
const commands = ['status', 'start', 'point', 'paint', 'take-over', 'resume', 'stop'] as const;
type Command = typeof commands[number];
type Input = {operation: Command; requestId?: string; target?: Target};

export const LIVE_HANDS_PROTOTYPE_TOOL = {
  name: 'agentstoz_use_live_hands',
  description: 'Run Live Hands on the connected practice editor. Call only on direct user instructions. Start after the person connects this conversation in the editor. Point at the upper, right or left shape. Paint turns the last pointed shape blue. Take-over interrupts immediately, even during a point or paint. Resume requires a fresh instruction. Never repeat an uncertain operation with a new requestId.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      operation: {type:'string', enum:commands},
      target: {type:'string', enum:targets},
      requestId: {type:'string', minLength:8, maxLength:100},
    },
    required: ['operation'],
  },
} as const;

function parse(value: unknown): Input {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('화면 지시 형식을 확인하세요.');
  const {operation, target, requestId, ...extra} = value as Record<string, unknown>;
  if (!commands.includes(operation as Command) || Object.keys(extra).length) throw Error('지원하는 화면 지시를 사용하세요.');
  if (operation === 'status' && target === undefined && requestId === undefined) return {operation};
  if (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId)) throw Error('요청 ID를 확인하세요.');
  if (operation === 'point' ? !targets.includes(target as Target) : target !== undefined) throw Error('가리킬 도형을 확인하세요.');
  return {operation: operation as Command, requestId, ...(target ? {target: target as Target} : {})};
}

export type HandsSnapshot = {
  phase: 'idle' | 'active' | 'manual';
  pointed: Target | null;
  colors: Record<Target, Color>;
  revision: number;
  message: string;
};
type Receipt = {ok: boolean; state: HandsSnapshot};
type Decision = (target: Target, signal: AbortSignal) => Promise<Target | null>;

/** A deterministic editor used to exercise the conversation and input contract. */
export class LiveHandsPrototype {
  private state: HandsSnapshot = {
    phase:'idle', pointed:null, colors:{upper:'slate', right:'slate', left:'slate'},
    revision:0, message:'라이브 핸즈를 시작하세요.',
  };
  private connectedTo: string | null = null;
  private pending?: AbortController;
  private listeners = new Set<() => void>();
  private receipts = new Map<string, {input: string; result: Promise<Receipt>}>();

  constructor(private readonly decide: Decision = async target => target) {}

  snapshot(): HandsSnapshot {
    return {...this.state, colors:{...this.state.colors}};
  }

  /** Use one outstanding wait per visible panel and wake it on an actual state change. */
  waitAfter(revision: number, signal: AbortSignal): Promise<void> {
    if (revision !== this.state.revision || signal.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const wake = () => {
        this.listeners.delete(wake);
        signal.removeEventListener('abort',wake);
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(wake,8000);
      this.listeners.add(wake);
      signal.addEventListener('abort',wake,{once:true});
    });
  }

  connect(): string {
    const connection = randomUUID();
    this.change({phase:'idle', pointed:null, message:'이 대화에서 라이브 핸즈를 시작할 수 있습니다.'});
    this.connectedTo = connection;
    this.receipts.clear();
    return connection;
  }

  disconnect(message = '대화 연결을 종료했습니다.') {
    this.connectedTo = null;
    this.change({phase:'idle', pointed:null, message});
    this.receipts.clear();
  }

  reset() {
    this.change({phase:'idle', pointed:null, colors:{upper:'slate', right:'slate', left:'slate'}, message:'시험 화면을 초기화했습니다.'});
  }

  takeOver() {
    this.change({phase:'manual', pointed:null, message:'직접 편집 중입니다. 다시 켜기를 눌러 조작권을 돌려주세요.'});
  }

  manualPaint(target: Target, color: Color) {
    if (!targets.includes(target) || (color !== 'blue' && color !== 'slate')) throw Error('도형과 색을 확인하세요.');
    this.change({phase:'manual', pointed:null, colors:{...this.state.colors, [target]:color}, message:'직접 편집 중입니다.'});
  }

  private change(update: Partial<HandsSnapshot>) {
    this.pending?.abort();
    this.state = {...this.state, ...update, revision:this.state.revision + 1};
    for (const wake of this.listeners) wake();
  }

  async run(connection: string, value: unknown): Promise<Receipt> {
    if (this.connectedTo === null || connection !== this.connectedTo) throw Error('시험 화면에서 이 대화를 연결하세요.');
    const input = parse(value);
    if (input.operation === 'status') return {ok:true, state:this.snapshot()};
    const fingerprint = JSON.stringify(input);
    const prior = this.receipts.get(input.requestId!);
    if (prior) {
      if (prior.input !== fingerprint) throw Error('이 요청 ID는 다른 화면 지시에 사용되었습니다.');
      return prior.result;
    }
    const result = this.perform(input);
    this.receipts.set(input.requestId!, {input:fingerprint, result});
    return result;
  }

  private async perform({operation, target}: Input): Promise<Receipt> {
    if (operation === 'stop') this.change({phase:'idle', pointed:null, message:'라이브 핸즈를 종료했습니다.'});
    else if (operation === 'take-over') this.takeOver();
    else if (operation === 'start' && this.state.phase === 'idle') this.change({phase:'active', message:'가리킬 대상을 말하거나 입력하세요.'});
    else if (operation === 'resume' && this.state.phase === 'manual') this.change({phase:'active', pointed:null, message:'조작을 다시 켰습니다. 대상을 새로 골라주세요.'});
    else if (this.state.phase !== 'active') return this.refusal('라이브 핸즈를 켜고 새 지시를 보내세요.');
    else if (operation === 'point' && target) {
      // Clear the old selection immediately so paint can never apply before the new point completes.
      this.change({pointed:null, message:'가리킬 대상을 확인하는 중입니다.'});
      const fence = this.state.revision;
      const controller = this.pending = new AbortController();
      let selected: Target | null;
      try {
        selected = await this.decide(target, controller.signal);
      } catch {
        selected = null;
      }
      if (controller.signal.aborted || this.state.revision !== fence) return this.refusal('새 지시가 도착해 이전 지시를 종료했습니다.');
      this.pending = undefined;
      if (selected !== target) {
        this.change({message:'대상을 확정하지 못했습니다. 가리킬 도형을 말해 주세요.'});
        return {ok:false, state:this.snapshot()};
      }
      this.change({pointed:target, message:`${labels[target]}을 가리켰습니다.`});
    } else if (operation === 'paint') {
      if (!this.state.pointed) return this.refusal('도형을 먼저 가리켜 주세요.');
      const selected = this.state.pointed;
      this.change({colors:{...this.state.colors, [selected]:'blue'}, message:`${labels[selected]}의 색을 파란색으로 바꿨습니다.`});
    }
    return {ok:true, state:this.snapshot()};
  }

  private refusal(message: string): Receipt {
    return {ok:false, state:{...this.snapshot(), message}};
  }
}

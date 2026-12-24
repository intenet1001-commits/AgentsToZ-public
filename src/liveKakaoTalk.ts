import {createHash,randomUUID} from 'node:crypto';
import {COMPUTER_USE_SCOPE_REF} from './computerUseScopeProtocol';
import {handsLaunchApps} from './liveHandsCommand';
import {LiveExternalInputBlocked} from './liveExternalInput';

const BUNDLE = handsLaunchApps['kakao-talk'].bundleId.toLowerCase();
const APP_WINDOWS = ['KakaoTalk', '카카오톡'];
// Control supplies these markers only for a matching native room and an exact, untrimmed AX value.
export const KAKAO_CONTROL_SEARCH = 'KakaoTalk · Search field';
export const KAKAO_CONTROL_COMPOSER = 'KakaoTalk · Composer';
export const KAKAO_CONTROL_CLEARED = 'KakaoTalk · Cleared composer';
const EDITORS = [KAKAO_CONTROL_COMPOSER, KAKAO_CONTROL_CLEARED, 'Enter a message', '메시지 입력', '메시지를 입력하세요'];
export const KAKAO_CONTROL_SEND = 'KakaoTalk · Send';

type Row = {role: string; name?: string; value?: string; ref?: string; disabled?: boolean; dialog?: boolean; secure?: boolean; minimized?: boolean};
interface ScopeView {id: string; rows: Row[]}
export interface LiveKakaoScope {
  observe(): Promise<unknown>;
  setValue(observationId: string, ref: string, requestId: string, value: string): Promise<unknown>;
  press(observationId: string, ref: string, requestId: string): Promise<unknown>;
  release(): void;
}
type Delivery = {state: 'sent'|'ready'|'held'|'unknown'; notice: string; needsRecipient?: true};

const record = (value: unknown): Record<string, unknown>|undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const result = (state: Delivery['state'], reason: string): Delivery => ({state, notice: '핸즈 · '+reason});
const one = <T>(items: T[]): T|undefined => items.length === 1 ? items[0] : undefined;
const canAct = (row: Row): row is Row & {ref: string} =>
  !row.disabled && !row.dialog && !row.secure && typeof row.ref === 'string' && COMPUTER_USE_SCOPE_REF.test(row.ref);
const sameName = (a: string|undefined, b: string) => a?.normalize('NFC') === b.normalize('NFC');

function reading(raw: unknown): ScopeView|undefined {
  const data = record(raw);
  const view = record(data?.observation);
  const app = record(view?.application);
  if (data?.success !== true || typeof data.observationId !== 'string' || !data.observationId ||
      typeof app?.bundleId !== 'string' || app.bundleId.toLowerCase() !== BUNDLE ||
      view?.truncated || view?.elementsRefused || !Array.isArray(view?.elements)) return;
  const rows = view.elements as Row[];
  if (rows.some(row => !record(row) || typeof row.role !== 'string' || row.secure || row.dialog)) return;
  return {id: data.observationId, rows};
}

function windowRows(view: ScopeView|undefined, titles: readonly string[]): Row[]|undefined {
  if (!view) return;
  const indexes = view.rows.flatMap((row, i) =>
    row.role === 'window' && titles.some(title => sameName(row.name, title)) ? [i] : []);
  const start = one(indexes);
  if (start === undefined || view.rows[start]?.minimized) return;
  const next = view.rows.findIndex((row, i) => i > start && row.role === 'window');
  return view.rows.slice(start+1, next < 0 ? undefined : next);
}

function chat(view: ScopeView|undefined, recipient: string) {
  const rows = windowRows(view, [recipient]);
  if (!rows || !view) return;
  const editor = one(rows.filter(row => row.role === 'textarea' && EDITORS.includes(row.name ?? '')));
  if (editor && canAct(editor)) return {view, rows, editor};
}

function receipt(raw: unknown, requestId: string) {
  const top = record(raw), value = record(top?.receipt);
  return top?.success === true && value?.requestId === requestId ? value.state : undefined;
}
const acted = (state: unknown) => state === 'confirmed' || state === 'dispatched-unverified';

export class LiveKakaoTalk {
  private occupied = false;
  private readonly uncertain = new Map<string, number>();

  constructor(private control: (owner: string, allowed: () => boolean) => Promise<LiveKakaoScope>,
    private wait: (ms: number) => Promise<unknown> = ms => new Promise(resolve => setTimeout(resolve, ms))) {}

  async run(owner: string, recipient: string, text: string, send: boolean, allowed: () => boolean): Promise<Delivery> {
    if (this.occupied) return result('held', '카카오톡에서 이전 핸즈 요청을 처리하고 있습니다.');
    const now = Date.now();
    for (const [key, until] of this.uncertain) if (until <= now) this.uncertain.delete(key);
    const fingerprint = createHash('sha256').update(JSON.stringify([recipient.normalize('NFC'), text.normalize('NFC')])).digest('hex');
    if (send && this.uncertain.has(fingerprint))
      return result('unknown', '같은 메시지의 이전 전송을 확인 중입니다. 카카오톡 채팅방에서 결과를 확인하세요.');
    this.occupied = true;
    let control: LiveKakaoScope|undefined;
    let dispatch = false;
    const observe = async () => allowed() ? reading(await control!.observe()) : undefined;
    const press = async (view: ScopeView, row: Row) => {
      if (!allowed() || !canAct(row)) return 'refused';
      const requestId = 'kakao_'+randomUUID();
      return receipt(await control!.press(view.id, row.ref, requestId), requestId);
    };
    const fill = async (view: ScopeView, row: Row, value: string) => {
      if (!allowed() || !canAct(row)) return 'refused';
      const requestId = 'kakao_'+randomUUID();
      return receipt(await control!.setValue(view.id, row.ref, requestId, value), requestId);
    };
    const waitFor = async <T>(find: (view: ScopeView|undefined) => T|undefined): Promise<T|undefined> => {
      for (let attempt = 0; attempt < 7 && allowed(); attempt++) {
        const found = find(await observe());
        if (found !== undefined) return found;
        if (attempt < 6) await this.wait(140);
      }
    };
    const unknown = () => {
      this.uncertain.set(fingerprint, Date.now()+120_000);
      return result('unknown', '카카오톡 전송 결과를 확인하지 못했습니다. 같은 메시지를 다시 보내기 전에 채팅방을 확인하세요.');
    };

    try {
      if (!allowed()) return result('held', '카카오톡 요청이 중단되었습니다.');
      control = await this.control(owner, allowed);
      const view = await observe();
      let target = chat(view, recipient);
      if (!target) {
        // Duplicate, disabled, minimized or unreadable rooms must not trigger a fresh search and a different match.
        if (view?.rows.some(row => row.role === 'window' && sameName(row.name, recipient)))
          return result('held', '「'+recipient+'」 채팅방과 입력칸을 하나로 확인하지 못했습니다.');
        const main = windowRows(view, APP_WINDOWS);
        if (!main || !view) return result('held', '카카오톡 채팅 목록을 읽지 못했습니다.');
        const searchField = (current: ScopeView|undefined) => {
          const field = one((windowRows(current, APP_WINDOWS) ?? [])
            .filter(row => ['textfield','searchfield'].includes(row.role) && row.name === KAKAO_CONTROL_SEARCH));
          if (field && canAct(field) && current) return {view: current, field};
        };
        let search = searchField(view);
        if (!search) {
          if (main.some(row => row.role === 'searchfield' || row.name === KAKAO_CONTROL_SEARCH))
            return result('held', '카카오톡에서 현재 검색 상태를 확인하지 못했습니다.');
          const button = one(main.filter(row => row.role === 'button' && ['Search','검색'].includes(row.name ?? '')));
          if (!button || !canAct(button) || !acted(await press(view, button))) return result('held', '카카오톡 검색을 열지 못했습니다.');
          search = await waitFor(searchField);
        }
        if (!search) return result('held', '카카오톡 검색 입력칸을 찾지 못했습니다.');
        // The native search marker attests the value, not who typed it. Never clear a populated field.
        const searchHelp = '카카오톡 검색어를 직접 지우거나 원하는 채팅방을 열고 다시 요청하세요.';
        if (search.field.value && search.field.value !== recipient) {
          if (!allowed()) return result('held', '카카오톡 요청이 중단되었습니다.');
          // The original observation precedes even a Search press. Keep the local editor open
          // only before any action and without a pending delivery. This grants no retry.
          if (send && search.view === view && typeof search.field.value === 'string' && !this.uncertain.size) {
            const held = result('held', '다른 검색이 진행 중이라 보내지 않았습니다. 카카오톡 검색어를 직접 지우거나 「'+recipient+'」 채팅방을 열고 받는 사람과 내용을 확인한 뒤 ‘카카오톡 전송’을 누르세요.');
            return {...held, needsRecipient: true};
          }
          return result('held', '카카오톡에서 다른 검색이 진행 중입니다. '+searchHelp);
        }
        if (!search.field.value && !acted(await fill(search.view, search.field, recipient)))
          return result('held', '카카오톡 검색 입력을 확인하지 못했습니다.');
        let queryVerified = !!search.field.value;
        const match = await waitFor(current => {
          // Once lookup begins, only a timeout with a verified query can ask for a name.
          const field = searchField(current)?.field;
          if (!current || !field || current.rows.some(row => row.role === 'window' && sameName(row.name, recipient))) return null;
          if (!field.value && !queryVerified) return;
          if (!sameName(field.value, recipient)) return null;
          queryVerified = true;
          const rows = (windowRows(current, APP_WINDOWS) ?? []).filter(row => row.role === 'row');
          const exact = rows.filter(row => sameName(row.name, recipient));
          if (!exact.length) return rows.some(row => !row.name) ? null : undefined;
          const room = one(exact);
          return room && canAct(room) ? {view: current, room} : null;
        });
        if (!allowed()) return result('held', '카카오톡 요청이 중단되었습니다.');
        if (match === undefined && queryVerified) {
          const instruction = send ? '정확한 이름을 알려 주세요.' : '정확한 이름으로 다시 요청하세요.';
          return {...result('held', '「'+recipient+'」로 표시된 채팅방을 찾지 못했습니다. 카카오톡 검색어를 직접 지우거나 원하는 채팅방을 열고 '+instruction), needsRecipient: true};
        }
        if (!match || !acted(await press(match.view, match.room))) {
          return result('held', '「'+recipient+'」 채팅방 하나를 열지 못했습니다. '+searchHelp);
        }
        target = await waitFor(current => chat(current, recipient));
      }
      if (!target) return result('held', '「'+recipient+'」 채팅방의 입력칸을 읽지 못했습니다.');
      if (target.editor.value !== undefined && target.editor.value !== '')
        return result('held', '「'+recipient+'」 채팅방에 작성 중인 메시지가 있습니다.');
      if (!send) return result('ready', '「'+recipient+'」 채팅방을 열었습니다. 「'+text+'」 전송은 이 Mac의 텍스트 호출에서 확인할 수 있습니다.');

      const bubbleCount = (rows: Row[]) => rows.filter(row =>
        ['text','textarea'].includes(row.role) && !EDITORS.includes(row.name ?? '') && row.value === text).length;
      if (target.editor.name !== KAKAO_CONTROL_COMPOSER)
        return result('held', '카카오톡의 빈 입력칸을 확인하지 못했습니다. 메시지를 입력하거나 보내지 않았습니다.');
      if (await fill(target.view, target.editor, text) !== 'confirmed')
        return result('held', '카카오톡 메시지 입력을 확인하지 못해 보내지 않았습니다. 입력칸을 확인하세요.');
      const staged = await waitFor(current => {
        const entry = chat(current, recipient);
        if (!entry || entry.editor.name !== KAKAO_CONTROL_COMPOSER || entry.editor.value !== text) return null;
        const button = one(entry.rows.filter(row => row.role === 'button' && row.name === KAKAO_CONTROL_SEND));
        if (button && canAct(button)) return {...entry, button};
        if (entry.rows.some(row => row.name === KAKAO_CONTROL_SEND)) return null;
      });
      if (!staged || !allowed()) return result('held', '카카오톡의 입력 내용과 전송 버튼을 확인하지 못해 보내지 않았습니다. 입력칸을 확인하세요.');
      // A same-text message could arrive during compose. Compare against the observation actually used for Send.
      const before = bubbleCount(staged.rows);
      dispatch = true;
      const pressed = await press(staged.view, staged.button);
      if (pressed === 'refused') return result('held', 'Control이 카카오톡 전송을 보류했습니다. 입력칸에서 내용을 확인하세요.');
      if (!acted(pressed)) return unknown();
      const verified = await waitFor(current => {
        const entry = chat(current, recipient);
        return entry && entry.editor.name === KAKAO_CONTROL_CLEARED && !entry.editor.value &&
          bubbleCount(entry.rows) === before + 1 ? true : undefined;
      });
      return verified ? result('sent', '카카오톡 「'+recipient+'」에 보낸 메시지가 채팅방에 표시됐습니다.') : unknown();
    } catch (error) {
      // Nothing was sent: a refusal that names why (computer use off, the person holds the Mac) is said as it is.
      return dispatch ? unknown() : result('held', error instanceof LiveExternalInputBlocked ? error.message : '카카오톡 창 또는 이 Mac의 컴퓨터 유즈 제어 상태를 확인하세요.');
    } finally {
      try { control?.release(); } catch { /* A cleanup failure must never turn a dispatched action into a retry. */ }
      this.occupied = false;
    }
  }
}

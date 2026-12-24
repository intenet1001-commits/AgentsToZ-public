/**
 * 아젠투지봇 기억 (docs/plans/agentstoz-bot-2026-11-07/PLAN.md §11.4): one small note per bot that the person writes or
 * confirms in the chat window, carried in every new bot session's first request as reference data.
 *
 * - `bots/memory/<botId>.v1.json` in app data (0600, lock + temp file + rename). Its own file, never a key in
 *   bots.v1.json: an older build reads that list strictly and would refuse every bot if a row grew a field.
 * - The person edits it or explicitly asks the bot to remember one fact in a chat message. The host appends the
 *   fact under the same file lock. Saving the editor is a compare-and-swap on the note's revision.
 * - A running session keeps the note it started with; the next new session gets the saved one.
 * - A file this build cannot read is left as it is and refuses saves, like the bot list.
 */
import {randomBytes} from 'node:crypto';
import {chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {acquireOwnedFileLock} from './portalFileLock';
import {AgentsToZBotError} from './agentstozBotContract';

export const MAX_BOT_MEMORY_BYTES = 8000;
const BOT_ID = /^bot_[0-9a-f]{24}$/;
export type AgentsToZBotMemoryNote = {text: string; revision: number; updatedAt: string | null};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const utf8Bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** The note as saved: NFC, LF line ends, trimmed, no NUL or other control characters but tab and newline. */
export function parseBotMemoryText(value: unknown): string {
  if (typeof value !== 'string' || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.replace(/\r\n?/g, '\n')))
    throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇 기억에 쓸 수 없는 문자가 있습니다.');
  const text = value.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if (utf8Bytes(text) > MAX_BOT_MEMORY_BYTES) throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', `봇 기억은 ${MAX_BOT_MEMORY_BYTES.toLocaleString('en-US')}바이트까지입니다. 줄이거나 오래된 줄을 지우세요.`);
  return text;
}

/** One explicit request to remember a short fact, never an assistant reply or quoted chat history. */
export function botMemoryDirective(value: string): string | null {
  const text=value.trim();
  if(/[\r\n]/.test(text))return null;
  const match=/^(?:기억해(?:[ \t]*줘(?:요)?)?|기억하세요|remember(?:[ \t]+this)?)[ \t]*[:：][ \t]*(.+)$/iu.exec(text)
    ??/^remember[ \t]+that[ \t]+(.+)$/iu.exec(text);
  const note=match?.[1]?.normalize('NFC').trim();
  if(!note||utf8Bytes(note)>1000||/[\0-\x1f\x7f]/.test(note)
    ||/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b/.test(note)
    ||/(?:비밀번호|암호|토큰|password|secret|api[ _-]?key)[ \t]*[:=]/iu.test(note))return null;
  return note;
}

/** A one-line message that starts like a request to remember (「기억해 줘 …」) but is not the explicit 「기억해: …」 form: it is
 *  not saved, and the chat says so, so an AI's 「기억했습니다」 is never the only answer the person gets. */
export function botMemoryNearMiss(value: string): boolean {
  const text=value.trim();
  return !/[\r\n:：]/.test(text)&&botMemoryDirective(text)===null&&/^(?:기억해|기억하세요|기억해\s*둬|remember\b)/iu.test(text);
}

export class AgentsToZBotMemory {
  readonly dir: string;
  constructor(appDataDir: string, private readonly clock: () => Date = () => new Date()) { this.dir = join(appDataDir, 'bots', 'memory'); }

  #file(botId: string) {
    if (typeof botId !== 'string' || !BOT_ID.test(botId)) throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇을 확인하세요.');
    return join(this.dir, `${botId}.v1.json`);
  }

  read(botId: string): AgentsToZBotMemoryNote {
    const file = this.#file(botId);
    let raw: string;
    try { raw = readFileSync(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {text: '', revision: 0, updatedAt: null};
      throw new AgentsToZBotError('AGENTSTOZ_BOT_MEMORY_UNREADABLE', '봇 기억 파일을 읽지 못했습니다.', 503);
    }
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    const damaged = () => new AgentsToZBotError('AGENTSTOZ_BOT_MEMORY_DAMAGED', '봇 기억 파일을 이 버전에서 읽지 못했습니다. 파일은 그대로 두었습니다.', 409);
    if (!isRecord(parsed) || parsed.version !== 1 || parsed.botId !== botId || Object.keys(parsed).some(key => !['version', 'botId', 'text', 'revision', 'updatedAt'].includes(key))
      || !Number.isSafeInteger(parsed.revision) || (parsed.revision as number) < 1 || typeof parsed.updatedAt !== 'string' || !Number.isFinite(Date.parse(parsed.updatedAt))) throw damaged();
    let text: string;
    try { text = parseBotMemoryText(parsed.text); } catch { throw damaged(); }
    return {text, revision: parsed.revision as number, updatedAt: parsed.updatedAt};
  }

  /** `{botId, expectedRevision, text}` from the person. An empty text clears the note (the revision still moves). */
  async save(input: unknown): Promise<AgentsToZBotMemoryNote> {
    if (!isRecord(input) || Object.keys(input).some(key => !['botId', 'expectedRevision', 'text'].includes(key)) || !Number.isSafeInteger(input.expectedRevision))
      throw new AgentsToZBotError('AGENTSTOZ_BOT_INPUT_INVALID', '봇 기억 저장 요청을 확인하세요.');
    const botId = input.botId as string, text = parseBotMemoryText(input.text);
    return this.#change(botId,current=>{
      if(current.revision!==input.expectedRevision)
        throw new AgentsToZBotError('AGENTSTOZ_BOT_MEMORY_CHANGED','그사이 봇 기억이 바뀌었습니다. 다시 불러온 뒤 저장하세요.',409);
      return text;
    });
  }

  async rememberUserRequest(botId:string,request:string,allowed?:()=>boolean):Promise<boolean>{
    const fact=botMemoryDirective(request);
    if(!fact)return false;
    await this.#change(botId,current=>{
      if(allowed&&!allowed())throw Error('봇 기억 저장 권한이 변경되었습니다.');
      const line='- '+fact;
      if(current.text.split('\n').some(saved=>saved===line||saved.trim()===fact))return current.text;
      return parseBotMemoryText(current.text?current.text+'\n'+line:line);
    });
    return true;
  }

  async #change(botId:string,update:(current:AgentsToZBotMemoryNote)=>string):Promise<AgentsToZBotMemoryNote>{
    const file=this.#file(botId);
    mkdirSync(this.dir, {recursive: true, mode: 0o700});
    const release = await acquireOwnedFileLock(file + '.lock', {label: 'agentstoz-bot-memory'});
    try {
      const current = this.read(botId);
      const text=update(current);
      if (current.text === text) return current;
      const next = {text, revision: current.revision + 1, updatedAt: this.clock().toISOString()};
      if (!release.refresh()) throw new AgentsToZBotError('AGENTSTOZ_BOT_MEMORY_LOCK_LOST', '봇 기억 잠금이 바뀌었습니다. 다시 시도하세요.', 409);
      const temporary = `${file}.tmp-${randomBytes(8).toString('hex')}`;
      try {
        writeFileSync(temporary, JSON.stringify({version: 1, botId, ...next}, null, 2) + '\n', {mode: 0o600});
        chmodSync(temporary, 0o600);
        renameSync(temporary, file);
      } finally { rmSync(temporary, {force: true}); }
      return next;
    } finally { release(); }
  }
}

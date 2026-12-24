/**
 * (F) 긴 세션 — 워크룸 호스트의 출력 보관·읽기 쪽을 그대로 흉내 내는 가짜 호스트와 출력 생성기.
 *
 * 실제 사이드카(`src/aiTerminalService.ts`)와 같은 부품을 쓴다: 출력은 1,024자 조각으로 잘라 보관하고(1,000,000자를
 * 넘으면 앞에서 버린다), 읽기는 `terminalOutputPage`(4조각·8,500바이트 한 쪽), 휴대폰의 첫 두 읽기는
 * `AiTerminalScreen.snapshotPage`(헤드리스 사본의 현재 화면)다. PTY·CLI·3001은 없다 — 시간을 재는 대상은 화면 쪽이다.
 *
 * `bun test`는 이 파일의 결정적인 부분(조각·보관·생성기 모양)만 본다(tests/perf-workroom-long-session.test.ts).
 */
import {terminalOutputPage} from '../../src/aiTerminalOutput';
import {AiTerminalScreen} from '../../src/aiTerminalScreen';

export const LONG_SESSION_HOST_CHUNK_CHARS = 1024;
/** 사이드카의 기본 `maxBufferChars`. */
export const LONG_SESSION_HOST_MAX_BUFFER_CHARS = 1_000_000;

type Chunk = {seq: number; text: string};

export class LongSessionHost {
  readonly chunks: Chunk[] = [];
  next = 0;
  buffered = 0;
  readonly screen: AiTerminalScreen | null;
  readonly maxBufferChars: number;
  constructor(readonly cols: number, readonly rows: number, {headless = true, maxBufferChars = LONG_SESSION_HOST_MAX_BUFFER_CHARS} = {}) {
    this.screen = headless ? new AiTerminalScreen(cols, rows) : null;
    this.maxBufferChars = maxBufferChars;
  }
  /** aiTerminalService의 `append`와 같은 규칙(서로게이트를 가르지 않는 1,024자 조각, 앞에서 버리는 보관). */
  append(text: string) {
    for (let start = 0; start < text.length;) {
      let end = Math.min(text.length, start + LONG_SESSION_HOST_CHUNK_CHARS);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
      const part = text.slice(start, end);
      this.chunks.push({seq: ++this.next, text: part});
      this.buffered += part.length;
      start = end;
    }
    this.screen?.write(text, this.next);
    while (this.buffered > this.maxBufferChars && this.chunks.length > 1) this.buffered -= this.chunks.shift()!.text.length;
  }
  /** aiTerminalService의 `read`와 같은 갈래: 스냅샷을 줄 수 있으면 그것, 아니면 보관분의 다음 쪽. */
  async read(after: number, snapshot: boolean) {
    if (snapshot && this.screen) {
      const page = await this.screen.snapshotPage(after, this.chunks, this.next).catch(() => null);
      if (page) {
        const {cols, rows, chunks, nextCursor, hasMore, truncated} = page;
        return {size: {cols, rows}, chunks, nextCursor, hasMore, truncated};
      }
    }
    return {size: {cols: this.cols, rows: this.rows}, ...terminalOutputPage(this.chunks, after)};
  }
  dispose() { this.screen?.dispose(); }
}

/**
 * 긴 대화의 출력 — 색 있는 줄, 한국어, 가끔 화면 폭을 넘는 긴 줄, 그리고 묶음마다 상태줄을 다시 그리는 갱신
 * (`\r\x1b[2K` — 스피너처럼 같은 줄을 지우고 다시 쓴다). 줄 번호가 이어지므로 마지막 줄로 「다 보였다」를 판정한다.
 */
export function longSessionBurst(burst: number, linesPerBurst: number): string {
  const lines: string[] = [];
  for (let i = 0; i < linesPerBurst; i++) {
    const n = burst * linesPerBurst + i;
    const wide = n % 9 === 0 ? ` ${'wrapped_identifier_0123456789 '.repeat(6)}` : '';
    lines.push(`\x1b[32m●\x1b[0m \x1b[1mline ${n}\x1b[0m: 출력 내용 가나다라마바사 \x1b[2m(${n % 97} ms)\x1b[0m${wide}\r\n`);
  }
  return `\r\x1b[2K${lines.join('')}\x1b[36m✻ Working… ${burst}\x1b[0m`;
}

/** 스트림이 끝났음을 화면에서 알아보는 표식 — 마지막에 한 번 쓴다. */
export const longSessionEndMarker = (run: string) => `LONG_SESSION_END_${run}`;

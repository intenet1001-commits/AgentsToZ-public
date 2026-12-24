import {expect,test} from 'bun:test';
import {isQuietEndedSessionResizeError} from '../src/aiTerminalRequestPolicy';

test('a resize refused because the session ended stays quiet; other failures still speak', () => {
 expect(isQuietEndedSessionResizeError('resize',new Error('종료된 터미널입니다. 새 세션을 여세요.'))).toBe(true);
 expect(isQuietEndedSessionResizeError('resize',new Error('터미널이 종료 중입니다.'))).toBe(true);
 expect(isQuietEndedSessionResizeError('input',new Error('종료된 터미널입니다. 새 세션을 여세요.'))).toBe(false);
 expect(isQuietEndedSessionResizeError('resize',new Error('Mac에 연결할 수 없습니다.'))).toBe(false);
 expect(isQuietEndedSessionResizeError(undefined,'종료된 터미널입니다')).toBe(false);
});

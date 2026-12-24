import {isTauri} from './lib/env';
import type {ContextSession} from './contextSessionMemoryPath';

export const contextSessionApiBase = () => isTauri() ? 'http://127.0.0.1:3001' : '';

export async function navigateContextSession(session: Pick<ContextSession,'sessionId'|'sourceAgent'>) {
  const response = await fetch(`${contextSessionApiBase()}/api/context-sessions/navigate`, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({sessionId:session.sessionId,sourceAgent:session.sourceAgent}),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json();
  if (!response.ok || result.success !== true) throw Error(result.error || '기존 세션의 창을 열지 못했습니다.');
  return result as {success:true;exact:boolean;message?:string};
}

import {isTauri} from './lib/env';

/**
 * The 「업무 스레드」 window (2026-11-08, the person's request: work threads should come apart into their own window the way
 * 아젠투지 대화 does). It shows exactly the Workroom's 「커뮤니티 · 업무 스레드」 hub — the same CommunityWorkspace, the same
 * channels — so nothing about sending work changes; only where it is shown.
 *
 * In the Mac app Rust creates the one window (`open_agentstoz_threads_window`, src-tauri/src/threads_window.rs) and shows it
 * again when it is opened a second time. In the local web build it is an ordinary named `window.open`.
 */
export const AGENTSTOZ_THREADS_LABEL='agentstoz-threads';
export const AGENTSTOZ_THREADS_QUERY='?agentstoz-threads=1';

/** Exactly `?agentstoz-threads=1`. Anything else is not this window. */
export function parseAgentstozThreadsWindow(search:string):true|null{
  return search===AGENTSTOZ_THREADS_QUERY?true:null;
}

export async function openAgentstozThreadsWindow():Promise<void>{
  if(isTauri()){
    const {invoke}=await import('@tauri-apps/api/core');
    await invoke('open_agentstoz_threads_window');
    return;
  }
  const opened=window.open(new URL('/'+AGENTSTOZ_THREADS_QUERY,window.location.href).toString(),AGENTSTOZ_THREADS_LABEL,'popup=yes,width=1100,height=760');
  if(!opened)throw new Error('브라우저가 새 창을 막았습니다. 이 페이지의 팝업을 허용한 뒤 다시 눌러 주세요.');
}

/**
 * r9: the native file chooser the person answers for an AI's paused upload in the Workroom browser bar (「파일 고르기」).
 *
 * The path never comes from a request: only this chooser names it, and only the person can answer it. It stays open at
 * most WORKROOM_BROWSER_PICK_MS, inside the bar's request window (the Tauri bridge waits 85 s for `choose-file`, the
 * sidecar's idle timeout is 90 s); a chooser closed by that limit is the same as a cancel, and the bar still offers it.
 */
export const WORKROOM_BROWSER_PICK_MS=80_000;
const SCRIPT=['try','set chosen to choose file with prompt "AI가 이 페이지에 첨부할 파일을 고르세요"','return POSIX path of chosen','on error','return ""','end try'];
type Spawn=(options:{cmd:string[];stdout:'pipe';stderr:'ignore';timeout:number})=>{stdout:ReadableStream<Uint8Array>;exited:Promise<number>};
/** macOS only (osascript `choose file`); elsewhere there is no chooser and an upload must name a project file. */
export function workroomBrowserFileChooser(platform:string=process.platform,spawn:Spawn=options=>Bun.spawn(options)):(()=>Promise<string|null>)|undefined{
  if(platform!=='darwin')return undefined;
  return async()=>{
    const child=spawn({cmd:['osascript',...SCRIPT.flatMap(line=>['-e',line])],stdout:'pipe',stderr:'ignore',timeout:WORKROOM_BROWSER_PICK_MS});
    const out=(await new Response(child.stdout).text()).trim();await child.exited;
    return out.startsWith('/')&&!out.includes('\n')&&out.length<=4096?out:null;
  };
}

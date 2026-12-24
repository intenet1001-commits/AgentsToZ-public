/**
 * macOS ships /usr/bin/git, /usr/bin/python3 and friends as stubs. Without Apple's developer tools, merely running
 * one (even with --version) opens the 「명령어 라인 개발자 도구를 설치하시겠습니까?」 window. A beginner who only
 * opened a setup screen would then face an unexplained installer, so these paths are judged by
 * `xcode-select -p` first and never executed while it fails.
 */
export const MAC_DEVELOPER_TOOL_STUBS=['/usr/bin/git','/usr/bin/python3','/usr/bin/make','/usr/bin/clang','/usr/bin/swiftc','/usr/bin/xcrun'] as const;
export function isMacDeveloperToolStub(platform:string,path:string|null|undefined):boolean{
  return platform==='darwin'&&!!path&&(MAC_DEVELOPER_TOOL_STUBS as readonly string[]).includes(path);
}
/** True only when the stub may be executed safely: not a stub, or the developer tools are really present. */
export async function macStubIsSafeToRun(platform:string,path:string|null|undefined,developerToolsPresent:()=>Promise<boolean>):Promise<boolean>{
  return !isMacDeveloperToolStub(platform,path)||await developerToolsPresent();
}

import {DEVICE_TRANSPLANT_CLOSED_TEXT,DEVICE_TRANSPLANT_OPEN} from './deviceBackupGate';
import {DEVICE_CREDENTIAL_ROWS} from './deviceKeyBackupCatalog';

/**
 * 「기기 백업·이식 → 새 기기 복원」 (docs/handoffs/2026-12-12-device-migration.md §4-4, minimal): the order to follow on the new
 * device, each step pointing at the screen that already does it. Nothing runs from here. The 이식 gate
 * (DEVICE_TRANSPLANT_OPEN, src/deviceBackupGate.ts) is read, never changed.
 *
 * The order is the safe one (P0-2/E17, 2026-12-18): the key file and the GitHub sign-in come before anything is cloned. The
 * long-term memory import clones without asking anything (api-server.ts `clone`: `GIT_TERMINAL_PROMPT=0`), so a private
 * repository cloned before this computer is signed in to GitHub fails with 「GitHub 접근 권한·연결을 확인한 뒤 …」 —
 * {@link DEVICE_RESTORE_CLONE_AUTH_HINT} says what to do then. Owner confirmation is the Mac app's own: Touch ID or the Mac
 * password (src-tauri/native/owner-auth/OwnerAuthBridge.m `LAPolicyDeviceOwnerAuthentication`), never Touch ID alone.
 */
const button='min-h-11 rounded-xl border border-[var(--line)] px-3 py-2 text-sm disabled:opacity-50';
/** The other logins, after the projects are back: Claude·Codex and the other project CLIs (GitHub is step 2). */
const relogin=DEVICE_CREDENTIAL_ROWS.filter(r=>r.move==='relogin'&&r.id!=='gh-login').map(r=>r.label).join(', ');
const githubLogin=DEVICE_CREDENTIAL_ROWS.find(r=>r.id==='gh-login')?.label??'GitHub 로그인';

/** Where this computer signs in to GitHub, in the app's own words (앱 설정 → 계정 → 서비스 계정, src/PlatformAccountSwitcher.tsx). */
export const DEVICE_RESTORE_GITHUB_TEXT=`${githubLogin}은(는) 옮기지 않습니다. 「앱 설정 → 계정 → 서비스 계정」에서 이 컴퓨터가 GitHub에 로그인돼 있는지 보고, 없으면 연결하세요. 「git push도 이 전환을 따르게」가 보이면 눌러 git도 그 로그인을 쓰게 합니다. 비공개 저장소는 이 로그인이 있어야 받을 수 있습니다.`;
/** What a failed clone means and what to do: the import says 「GitHub 접근 권한·연결을 확인한 뒤 …」 for both. */
export const DEVICE_RESTORE_CLONE_AUTH_HINT='가져오기가 「GitHub 접근 권한·연결을 확인한 뒤 …」로 멈추면, 이 컴퓨터의 GitHub 로그인이 없거나 그 저장소를 볼 수 없는 계정입니다. 2단계에서 그 저장소를 가진 계정으로 로그인한 뒤 같은 가져오기를 다시 누르세요. 인터넷 연결도 확인하세요.';

export default function DeviceRestoreSection({onOpenMemoryImport,onOpenKeys,onOpenTransplant,onOpenGithubSignIn}:{onOpenMemoryImport?:()=>void;onOpenKeys:()=>void;onOpenTransplant:()=>void;
  /** The app's GitHub sign-in (앱 설정 → 계정 → 서비스 계정), when the host can open it; otherwise step 2 says where it is. */
  onOpenGithubSignIn?:()=>void}){
  return <div className="flex flex-col gap-3" data-testid="device-restore">
    <p className="text-[var(--text-muted)]">새 기기에서 아래 순서대로 하세요. 각 단계는 이미 있는 화면을 엽니다 — 여기서 저절로 실행하는 것은 없습니다. 인증키 파일과 GitHub 로그인을 먼저 해 두어야 비공개 저장소도 받을 수 있습니다.</p>
    <ol className="flex list-decimal flex-col gap-3 pl-5">
      <li className="flex flex-col gap-1" data-testid="device-restore-keys">
        <span className="font-medium">인증키 백업 파일 가져오기</span>
        <span className="text-[var(--text-muted)]">쓰던 기기에서 만든 파일과 그 암호로 API 키와 AgentsToZ가 관리하는 프로젝트 GitHub 계정 토큰을 넣습니다. Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인합니다(Windows는 아직 안 됨).</span>
        <span className="text-[var(--text-muted)]" data-testid="device-restore-browser-note">AgentsToZ 브라우저에 저장한 사이트 로그인(프로필마다)은 이 파일에 들어 있지 않습니다 — 새 기기의 각 프로필에서 다시 입력하세요.</span>
        <button type="button" className={`${button} self-start`} onClick={onOpenKeys} data-testid="device-restore-open-keys">인증키 파일 열기</button>
      </li>
      <li className="flex flex-col gap-1" data-testid="device-restore-github">
        <span className="font-medium">GitHub 로그인 확인</span>
        <span className="text-[var(--text-muted)]">{DEVICE_RESTORE_GITHUB_TEXT}</span>
        {onOpenGithubSignIn&&<button type="button" className={`${button} self-start`} onClick={onOpenGithubSignIn} data-testid="device-restore-open-github">GitHub 로그인 열기</button>}
      </li>
      <li className="flex flex-col gap-1" data-testid="device-restore-memories">
        <span className="font-medium">장기기억 여러 개 가져오기</span>
        <span className="text-[var(--text-muted)]">「프로젝트 추가 → 장기기억에서 가져오기」에서 GitHub에 연결된 장기기억을 모두 골라 한 번에 프로젝트로 받습니다.</span>
        <span className="text-[var(--text-muted)]" data-testid="device-restore-clone-hint">{DEVICE_RESTORE_CLONE_AUTH_HINT}</span>
        {onOpenMemoryImport&&<button type="button" className={`${button} self-start`} onClick={onOpenMemoryImport} data-testid="device-restore-open-memories">장기기억에서 가져오기 열기</button>}
      </li>
      <li className="flex flex-col gap-1" data-testid="device-restore-transplant">
        <span className="font-medium">브랜치·작업 이식 (백업 기록 파일)</span>
        {DEVICE_TRANSPLANT_OPEN
          ?<><span className="text-[var(--text-muted)]">쓰던 기기의 「백업」에서 내보낸 기록 파일을 가져와 저장소를 받고, 끝나면 할 일 목록을 따라갑니다.</span>
            <button type="button" className={`${button} self-start`} onClick={onOpenTransplant} data-testid="device-restore-open-transplant">이식 열기</button></>
          :<span className="text-[var(--text-muted)]">{DEVICE_TRANSPLANT_CLOSED_TEXT} 그동안은 3단계의 장기기억 가져오기로 프로젝트를 받습니다.</span>}
      </li>
      <li className="flex flex-col gap-1" data-testid="device-restore-relogin">
        <span className="font-medium">나머지 다시 로그인</span>
        <span className="text-[var(--text-muted)]">{relogin}은(는) 옮기지 않습니다. 새 기기에서 다시 로그인·연결하세요. 기기 신원 키는 새 기기가 새로 등록합니다.</span>
      </li>
      <li className="flex flex-col gap-1" data-testid="device-restore-seat">
        <span className="font-medium">자리 지정</span>
        <span className="text-[var(--text-muted)]">새 기기가 커뮤니티에 들어온 뒤, Mac에서 「아젠투지 대화 → 자리·선임」의 「바꾸기」로 비워 둔 자리(예: 3호)에 앉힙니다. 자리 쓰기는 Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인해야 해서, Windows 기기는 다른 Mac에서 앉혀야 합니다.</span>
      </li>
    </ol>
  </div>;
}

# 프로젝트 유휴 판정 · 정리 검토 · 삭제 · 장기기억 아카이브

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 유휴/오래됨 판정 — 활동 기준은 한 벌뿐

`lastActivityFor(id)` = **max(앱 방문 `lastVisits`, git 커밋 `gitActivity`)** 하나만 쓴다.
행에 찍히는 날짜·정렬·섹션 카운트·유휴 소그룹·정리 검토 라벨이 **전부** 이 값을 봐야 한다.

- ⚠️ **소그룹만 `lastVisits`를 보던 버그가 있었다.** 앱에서 연 적은 없지만 커밋은 최근인
  프로젝트가 행에는 "4일 전"으로 뜨면서 동시에 "오래됨(30일+/기록 없음)"으로 분류됐고,
  그대로 정리 검토의 **삭제 후보**에 올랐다. 실측(2026-08-14) 97개 중 7개가 이 상태였다
  (Test0809·인증·airflow·mobiletest·myjob1 등, git 4~14일 전). 며칠 전 커밋한 프로젝트를
  지우라고 권하고 있었던 셈이다.
- `useMemo` deps에 **`gitActivity`를 반드시 넣는다** — 빠지면 커밋 후에도 옛 분류가 남는다.
- 정리 검토 라벨 문구는 "N일 전 **활동**"이다. "방문"이라고 쓰면 git 커밋을 세지 않는
  것처럼 읽히고, 실제로 그 문구였을 때 기준이 갈라져 있었다.
- **오래됨 기준 일수는 설정값**이다(`portmanager-stale-days`, 기본 30, 기기별 localStorage).
  1~3650 밖의 값은 기본값으로 되돌린다 — 0이면 전부 "오래됨"이 되어 정리 검토가 통째로
  위험해진다. `IDLE_RECENT_MS`(7일)는 고정이다.

## 정리 검토 행 — 지우기 전에 폴더와 장기기억을 보여준다 (2026-10-04)

행마다 「폴더 열기」와 **폴더·장기기억 상태**를 적는다(`src/cleanupFolderStatus.ts`가 판정 정본).
107개 목록에서 무엇을 지우는지 알 방법이 없었고, 연결된 폴더가 이미 사라진 행도 멀쩡한 행과 같아 보였다.

- 상태는 셋이다: 있음 / 없음 / **알 수 없음**. ⚠️ **확인하지 못한 것을 「없음」으로 단정하지 않는다** —
  조회 전, 조회 실패, 경로 없는 프로젝트는 모두 「알 수 없음」이고 그때 「폴더 열기」는 비활성이다.
- 조회는 `POST /api/folder-memory-status`이고 **폴더마다 stat 두 번**이다(폴더 존재 +
  `.agent-memory/config.json`). ⚠️ **`detectProjectMemory`를 쓰지 말 것** — 폴더마다 git을 여러 번
  띄워 107개면 수백 spawn이다. 모달을 열 때 한 번만 쓸고 폴링하지 않는다.
- 그래서 **링크된 워크트리처럼 기억이 주 체크아웃에 있는 경우는 「없음」으로 보인다.** 표시 전용
  값이며 삭제 경로의 근거가 아니다 — `cleanupProject`는 여전히 자기 경로로 보관을 시도한다.
- 삭제 확인 문구도 이 상태를 따라 실제로 보관될 것을 말한다(연동/없음/폴더 없음/알 수 없음).

## 워크트리 정리 검토 — 지울 수 있는 것만 고를 수 있게 한다 (2026-12-06)

한 프로젝트(또는 여러 프로젝트를 차례로)의 연결 워크트리를 「정리 가능 · 머지됨·변경 없음」 / 「폴더 없음 · 기록만 정리」 /
「결정 필요 · 7일 이상 조용함」 / 「확인 필요 · 3일 이상 조용함」 / 「작업 중」 / 「보호됨」으로 나눠 보여 준다. 정본:
규칙 `src/worktreeCleanupRules.ts`(Node import 없음 — 화면도 읽는다), 서버 증거 `src/worktreeCleanupReviewServer.ts`,
화면 `src/WorktreeCleanupReview.tsx`(lazy, props `{projects,onClose}`), 클라이언트 `src/worktreeCleanupReviewClient.ts`.

**여는 곳(2026-12-06 App 통합)**: ① 프로젝트 워크트리 패널 머리의 「정리 검토」(`worktree-cleanup-review-open`, 그 프로젝트 하나 — 폴더가 있고
워크트리 자신이 아니며 배포 웹이 아닐 때) ② 「찾기」의 「워크트리 정리 검토」(연결된 워크트리가 하나 이상인 등록 프로젝트 전부, 차례로 —
`currentWorktreeOverview.countByParentId` 기준. 없으면 행은 남기고 사유로 끈다). 화면은 App의 `lazy()` 청크. 닫으면 **패널이 펼쳐져 있는**
프로젝트만 워크트리 목록을 `{force:true}`로 다시 읽는다(나머지는 다음 발견 주기) — 실패해도 바꾸는 것이 없다.

- **고를 수 있는 것**: 머지됐고(`origin/HEAD` 기준 고유 커밋 0) 변경이 없는 워크트리, 그리고 폴더가 이미 없는 등록(prune만).
  **기본은 아무것도 선택 안 됨.** 그 밖은 선택칸이 없다.
- **보호 사유(하나라도 있으면 지우지 않음)**: 실행 중(워크룸 작업 세션, **지금 도는** 「열린 AI 세션」의 cwd — 상태줄이 5분 안에
  쓰였거나(`active`) 앱이 창을 확인한(`live`) 것만, 포트가 열린 등록 서버, TCP를 연 프로세스의 cwd — lsof 두 번), 다른 작업이 사용 중
  (그 폴더의 **디렉터리 키** 잠금 파일이 있음 — 모든 잠금이 먼저 잡는다), 변경 있음(사용자 git의 `status --untracked-files=all`),
  잠김, 상태를 읽지 못함, 사용 여부를 확인하지 못함, 주 워크트리, 이 프로젝트 폴더(등록 폴더 자체가 연결 워크트리일 때 — 검토 화면만
  막는다), **등록된 프로젝트 폴더**(다른 카드의 `folderPath`·`worktreePath`가 이 워크트리이거나 그 안 — 「실행」이 등록한 카드 등. 검토
  삭제는 카드·삭제 표식을 정리하지 않으므로 고르지 못하게 하고, 프로젝트 목록 워크트리 패널의 「삭제」로 안내한다),
  **무시된 파일 있음(.env 등)**. `git worktree remove`는 무시된 파일도 함께 지운다 — node_modules·target·dist·build·.next·캐시처럼
  다시 만들 수 있는 이름(`REBUILDABLE_IGNORED_NAMES`, 마지막 이름으로 판정)만 예외다. **모르는 것은 깨끗한 것이 아니다**: 어느
  증거든 못 읽으면 그 워크트리를 보호한다.
- **검토는 읽기만**: `POST /api/git-worktree-review {folderPath}` — `WORKSPACE_MUTATION_PATH_FIELD`에 넣지 않는다
  (`/api/list-git-worktrees`와 같은 원칙). 관찰은 `collectWorktreeObservations`(MCP worktrees 보기와 같은 잠근 git, 120개·30초),
  dirty·무시된 파일은 **삭제와 같은 사용자 git**(`runGitForStatus`, 전역 큐)으로 `status --porcelain=v1 -z --untracked-files=all
  --ignored=matching -- .` 한 번. 이 status 읽기들은 수집과 따로 **30초 예산 하나**(`WORKTREE_REVIEW_STATUS_MS`)를 나눠 쓰고, 화면이
  포기하면(2분 시간 초과·「중지」 → `req.signal`) 멈춘다 — 읽지 못한 행은 「상태를 읽지 못함」으로 보호된다(전역 git 큐를 붙잡지 않는다). 그 dirty가 위생 판정의 dirty를 대신한다(삭제가 다시 보는 것과 같은 답). ⚠️ `runGitForStatus`의
  다섯째 인수(`noOptionalLocks`)는 주기 상태 읽기 하나만 쓴다(`tests/workspace-lease-wiring.test.ts`) — 여기서 쓰지 않는다.
- **삭제는 기존 경로 그대로 + 다시 확인**: `/api/git-worktree-remove`(작업공간 잠금 안). 순서는 등록 확인 → 잠김 → 폴더 없음이면
  prune → dirty → **재확인**(`worktreeRemovalRefusal`: 검토 때 본 HEAD와 다르면 `WORKTREE_MOVED`, 실행 중이거나 잠금이 있으면
  `WORKTREE_IN_USE`, 확인 못 하면 `WORKTREE_IN_USE_UNCHECKED`, `protectIgnored:true`면 무시된 파일 `WORKTREE_HAS_IGNORED_FILES`,
  `protectRegistered:true`면 등록 카드 폴더 `WORKTREE_REGISTERED_PROJECT` — 검토 화면만 둘 다 보낸다) → Orca/`git worktree
  remove`(force 없음). 실행 중·잠금 재확인은 **기존 삭제 버튼에도** 적용된다 — 그래서 그 동작이 바뀐 점 둘을 지킨다:
  ① 요청은 `folderPath`의 잠금을 쥐고 들어오므로, 카드가 지우려는 워크트리 자체에 등록돼 있으면(`folderPath === worktreePath`) 그
  폴더의 잠금은 **이 요청 자신의 것**이다 — `worktreeLeaseHeldByOtherJob`이 그것만 빼고 본다(쥐었다는 것 자체가 다른 보유자가 없다는
  증거). ② 몇 시간 전 끝난 세션의 `idle` 캡처(6시간까지 남는다)는 실행 중이 아니다 — 머지 직후 삭제 확인이 거절되던 원인.
  「머지된 브랜치도 지우기」(기본 꺼짐)는 지운 **뒤에** `git branch -d --`만 — 머지 안 된 브랜치는 git이 거절하고, 실패해도 삭제를
  되돌리지 않는다. 단 **폴더가 없어 기록만 prune한 행은 브랜치를 남긴다**(머지 여부를 본 적이 없고, `-d`는 자기 upstream에만 머지된
  브랜치도 받는다). `git worktree prune --expire now`는 선택한 행만이 아니라 **폴더 없는 기록 전부**(빠진 외장 디스크 포함, 잠긴 것 제외)를
  지운다 — 확인 창이 그렇게 말한다.
  **force·잠금 해제·`workspace-leases/recover`·재귀 삭제는 없다.** 남은 잠금은 「도구 및 설정 → 작업공간 잠금 복구」로 안내만 한다.
- **행별 결과는 셋**: 「정리됨」 / 「거절됨 — 사유」 / 「확인 못 함」(시간 초과·불완전·확인 실패·응답 유실). 잠금 바쁨이나 확인 못 함이
  나오면 **남은 선택을 보내지 않고 멈춘다.** 확인 못 한 행은 「다시 확인」으로 목록을 다시 읽기 전까지 다시 고를 수 없다(자동 재전송 없음).
- ⚠️ **모듈 이름**: 규칙 파일을 처음에 `worktreeCleanupReview.ts`로 만들었더니, 대소문자를 가리지 않는 Mac에서 Bun이
  `./worktreeCleanupReview`를 화면 `WorktreeCleanupReview.tsx`로 풀었다(API 서버가 React 화면을 import할 뻔했다). 이름을 바꾸고,
  `tests/worktree-cleanup-review.test.ts`가 src에서 대소문자·ts/tsx만 다른 모듈 쌍을 거절한다.
- **검증**: `tests/worktree-cleanup-review.test.ts`는 **임시 저장소만** 만든다(로컬 bare origin + `remote set-head`): 머지·node_modules·
  .env·dirty·untracked·잠김·고유 커밋(최근/오래됨)·실행 중·실제 잠금·폴더 없음 워크트리를 만들고, 허용된 것만 지워지고 나머지는 코드와
  함께 거절되는지 본다. 이 저장소의 실제 워크트리로 검토·삭제를 돌리지 않는다. 경로·순서 계약은
  `tests/orca-worktree-removal-safety.test.ts`, 화면은 `tests/worktree-cleanup-review.e2e.mjs`(합성 API, Chromium·WebKit × 1100·390).
- **v2로 남긴 것**: squash 머지는 조상 관계로 보면 고유 커밋이 남아 「결정 필요」에 들어간다(`git cherry` 판정은 아직 없음).
  Rust의 `git_worktree_remove` 커맨드는 UI가 부르지 않아 이번 재확인을 넣지 않았다.

## 포트 삭제 — 로컬만 지우면 원격 행이 영영 남는다

삭제 표면은 **정리 검토와 카드/상세 두 곳**이고, 둘 다 `cleanupProject` 하나를 쓴다
(보관 → 원격 삭제 → 로컬 삭제). 각각에 「로컬만 삭제」와 「Supabase 포트 정보까지 삭제」를
나란히 둔다 — 한쪽만 원격 정리를 하면 나머지 경로가 조용히 고아를 만든다.

- **로컬만 지우면 그 원격 행은 회수 불가**가 된다. id가 로컬에서 사라져 다음 push의
  stale-delete 대상에도 들지 못하기 때문이다. 실측 150행 중 138행이 그 상태였다.
- 정리 검토의 **「Supabase 잔여 정리」**(`cleanup-orphans`)가 유일한 회수 경로다.
  버튼을 눌러야 조회한다 — 모달을 열 때마다 원격을 때리지 않는다.
- ⚠️ **"내 로컬 목록에 없다"는 쓰레기라는 뜻이 아니다.** 다른 기기가 소유한 행은 그
  기기에서 쓰이고 있다. 그래서 소유자별로 갈라 분류하고, 회수 가능한 것
  (내 기기 소유인데 로컬에 없음 / `device_id` 없음 / 등록되지 않은 기기)만 기본 대상으로
  제시한다. 다른 기기 소유는 기기명과 개수를 밝히고 `cleanup-orphan-delete-other`라는
  **다른 testid**로 분리해 실수 클릭과 구분한다.
## 장기기억 아카이브 — 지워도 노하우는 남긴다

프로젝트를 정리하면 `.agent-memory/`도 함께 사라진다. 거기 적힌 것은 그 프로젝트만의
사실이 아니라 다음 프로젝트에서도 쓰이는 지식이다. 그것이 함께 사라지면 **사용자가 안 쓰는
프로젝트 지우기를 두려워하게 되고, 정리 검토 자체가 작동하지 않는다.**

| | |
|---|---|
| 보관 위치 | `~/Library/Application Support/com.portmanager.portmanager/memory-archive/` — 본문 `.md` + 메타 `.json` |
| 파일명 | `YYYY-MM-DD-<이름>-<프로젝트코드>.md` |
| 대시보드 | 헤더 아카이브 아이콘(`memory-archive-toggle`) → 검색·본문 보기·전체 복사 |
| 엔드포인트 | `POST /api/memory-archive` (보관) · `GET /api/memory-archive[?file=]` (목록·본문) |

- **정리 순서는 보관 → 원격 삭제 → 로컬 삭제**(`cleanupProject`, App.tsx). 로컬을 먼저 지우면
  `folderPath`를 잃어 **기억을 보관할 수 없다.**
- **보관 실패는 삭제를 막지 않는다**(복사일 뿐이므로). 반대로 **원격 삭제가 실패하면 로컬도
  남긴다** — 로컬만 지우면 id를 잃어 그 원격 행은 어떤 push로도 회수할 수 없게 된다.
- 원격 삭제는 **id 기준**이라 `device_id`와 무관하다. 실측(2026-08-13) 150행 중 138행이 현재
  기기 소유가 아니어서 stale-delete 범위 밖이었다 — 그 잔류를 정리하는 유일한 경로다.
- 문서는 반드시 `readMemoryDocument`로 읽는다. 분해된 기억을 `readFileSync`로 읽으면 색인만
  보관되고 본문을 잃는다.
- ⚠️ **아카이브에는 삭제 기능을 두지 않는다.** "지워도 노하우는 남기려고" 만든 곳에 삭제를
  두면 같은 실수를 한 단계 뒤로 미루는 것뿐이다. 정말 지우려면 Finder에서 폴더를 연다.

## 기기 백업·이식 — 숨은 ref에만 올린다 (2026-12-06, 0–1a단계)

새 기기로 옮기기 전에 등록 프로젝트의 브랜치와 커밋하지 않은 작업을 **각 프로젝트의 원격 저장소**에
`refs/agentstoz/backup/<seat>/<UTC>-<id8>/{heads,detached,wip}/…`로 올린다. 브랜치·태그가 아니라서 배포가 일어나지
않고 GitHub 브랜치 목록에도 보이지 않는다. 정본: `src/deviceBackup{Scan,Snapshot,Push,Run,Manifest,Routes}.ts`,
`src/deviceGitRunner.ts`, 화면 `src/DeviceBackupPanel.tsx`(지연 로딩), 테스트 `tests/device-backup-*.test.ts(x)`·
`tests/device-git-runner.test.ts`. 설계 결정(사람): 숨은 ref(A안) · 공개 저장소에는 WIP를 올리지 않음 · 개인 데이터 이식 없음 ·
기본 브랜치 push 없음(기본값).

- **실행은 앱 화면에서만.** `POST /api/device-backup`(`op`: preview·plan·run·status·list)은
  `isRemoteControlManagementRequest`로 막는다. 설치 앱 화면은 전용 Tauri 명령 `device_backup_request`로 부른다 — 이 경로가
  Rust 허용 목록(`is_allowed_remote_control_management_route`)에 있어야 하고, 일반 브리지의 4KB·10초·1MB로는 미리보기(등록 프로젝트 전부를
  스캔)와 제외 목록(최대 256개 × 64자)이 맞지 않아 자기 한도(요청 64KB·읽기 300초·응답 16MB)를 갖는다.
  **Rust 쪽(2026-12-06 App 통합)**: `src-tauri/src/lib.rs`의 `DEVICE_BACKUP_PATH`·허용 목록 한 줄 `("POST", DEVICE_BACKUP_PATH)`(일반
  `remote_control_management_request`의 `matches!`에서는 빼서 일반 한도로 새지 않는다)·`async fn device_backup_request`(메인 창만,
  `spawn_blocking`). **세 갈래 결과**: 일반 관리 요청 함수를 `remote_control_management_request_staged`로 나눠 `NotSent`(연결·헤더 쓰기까지
  실패 — 「기기 백업 요청을 보내지 못했습니다 — …」, 다시 보내도 된다)와 `Unknown`(본문 쓰기·응답 읽기 실패 — 「…결과를 확인하지 못했습니다 —
  다시 보내지 말고 「다시 확인」으로 상태를 확인하세요」)을 가른다. 기존 호출자는 `into_message()`로 옛 문자열을 그대로 받는다.
  Rust 테스트 `device_backup_route_has_its_own_command_limits_and_three_outcomes`(한도·문구)와
  `management_route_exchange_is_not_sent_only_before_the_header_went_out`(헤더·본문·응답 단계를 `management_route_exchange`로 떼어
  가짜 스트림으로 돌린다 — 헤더 쓰기 실패만 `NotSent`, 본문 쓰기·읽기 시간 초과·끊김·잘린 답·한도 넘는 답은 모두 `Unknown`).
  **함정 — Tauri `invoke`는 `Err(String)`을 문자열 그대로 reject한다(2026-12-07 수정).** `e instanceof Error`만 보면 위 두 문구가 사라지고
  「요청에 실패했습니다」만 남는다(「다시 보내지 말라」는 말이 빠진다). 화면은 `deviceBackupErrorMessage`(Error·문자열 모두)를 거치고,
  reject 사유가 비어 있으면 `DEVICE_BACKUP_OUTCOME_UNKNOWN`(결과 모름 — 다시 보내지 말 것)으로 본다. 상태 읽기가 실패하면 「다시 확인」이
  진행 중에도 보이고, 누르면 목록의 `running`을 다시 따라간다(`statusLost` → `follow`) — 예전에는 마지막 status가 running이면 버튼이 숨어
  화면을 닫았다 열어야 했다.
  **화면 진입**: 「도구 및 설정 → 데이터」의 「기기 백업·이식」(`device-backup-open`, 「장기기억 아카이브」 다음, 배포 웹에는 없음) →
  App의 `DeviceBackupDialog`(`src/DeviceBackupDialog.tsx`, 패널을 import하지 않는 껍데기) 안에 지연 `DeviceBackupPanel`.
  닫기 버튼이 포커스를 받고 닫으면 연 자리로 돌린다. Escape는 App 사슬, **막 클릭으로는 닫지 않는다**(고른 제외 목록을 잃는다).
  닫아도 진행 중인 백업은 이 Mac에서 계속 돈다 — 다시 열면 그 실행을 따라간다.
  AI는 읽기 전용 `agentstoz_use_device_backup_preview`(개수·무시된 비밀 파일 이름만)만 쓴다.
- **덮어쓰지 않는다.** argv는 정확히 `push --porcelain --no-verify <url> <sha>:<backup ref>…` — `+`·`--force*`·삭제·mirror 없음
  (`assertSafeBackupPushArgs`). 보내기 전 `ls-remote`로 같은 SHA는 건너뛰고(멱등), 다른 SHA면 그 저장소를 멈춘다(`REF_CONFLICT`).
- **증분 백업.** 기기와 UTC 백업 시각별로 새 ref와 매니페스트를 남긴다. 작업 트리와 index의 내용, 부모 커밋, 작성자가 같으면 동일한 WIP 객체를 가리킨다. Git 원격에 없는 객체만 전송되므로 변경 없는 회차에는 새 ref만 생긴다. 옛 실행의 미확정 항목은 기존 객체 형식도 재현해 기록된 ref와 SHA가 일치할 때만 다시 보낸다. 「지난 백업」에서 기기·시각을 보고 「이전 백업 더 보기」로 이전 기록을 찾는다.
- **결과를 모르면 다시 보내지 않는다.** push 뒤 `ls-remote`는 정확히 한 번. ref가 없고 원격이 `!`로 거절했으면 `PUSH_REJECTED`(확정 실패),
  거절 표시 없이 없으면 `PUSH_OUTCOME_UNKNOWN`. 보내기 **전** 읽기가 실패하면 보낸 것이 없으므로 확정 실패(`REMOTE_UNREADABLE`)다.
  git이 보내기 직전에 그 항목을 `unknown`(`PUSH_IN_FLIGHT`)으로 먼저 기록한다 — 앱이 push 도중 꺼져도 다시 열면 결과 모름으로 남고 저절로 다시
  보내지 않는다. unknown 항목은 사람이 그 항목을 골라야 같은 ref·같은 SHA로만 다시 보낸다(`RETRY_SHA_CHANGED`면 보내지 않음).
  「고른 항목만 다시 보내기」는 고른 unknown 항목(과 아직 한 번도 시도하지 않은 프로젝트)만 돌린다 — 실패·건너뜀 항목은 「이어서 실행」에서만 다시 돈다.
- **정직한 상태.** 계획에서 건너뛴 프로젝트(원격 없음·제외함·폴더 없음 등)도 매니페스트에 `skipped`로 남겨, 하나라도 남기고 왔으면 `complete`가
  아니라 `partial`이다(`DUPLICATE`·보낼 것이 정말 없음만 예외). 체크리스트가 들어가지 않은 프로젝트 이름을 적는다.
- **공개 저장소에는 원격에 아직 없는 브랜치를 올리지 않는다.** 숨은 ref도 공개 저장소에서는 누구나 읽는다. 공개(또는 공개 여부를 모르는) 저장소에는
  팁이 그 원격의 추적 ref에 이미 있는 브랜치·detached HEAD만 올리고, 나머지는 `publicWithheld`로 세어 체크리스트에 프로젝트 이름을 적는다
  (전부 막히면 `PUBLIC_BRANCHES_WITHHELD`로 건너뜀). 프로젝트마다 물어서 올리는 옵트인은 아직 없다 — 사람이 정할 일.
- **앱 종료.** 사이드카 종료 목록의 `deviceBackupHost.shutdown()`이 진행 중인 git을 죽이고(러너의 `withSignal`) 다음 프로젝트를 시작하지 않는다.
  잠금은 종료 예산 안에 풀리고, 매니페스트는 `running`(멈춤 — 이어서 실행 가능)으로 남는다. push가 시작되기 전에 끊긴 프로젝트는 행이 없어 이어서 실행 때 처음부터 돈다.
- **작업 폴더를 바꾸지 않는다.** WIP는 진짜 index를 복사한 임시 index(`GIT_INDEX_FILE`) + `write-tree` + `commit-tree`로 만든다
  (I = index 커밋, W = 작업 트리 커밋, 부모 HEAD·I). 전후로 index·HEAD 파일·refs·status 지문을 비교해 다르면 `WORKTREE_CHANGED`.
  내용 필터(filter·LFS)가 있는 저장소는 status를 지문에서 뺀다 — status가 그 저장소의 clean 필터를 돌릴 수 있고, 그런 저장소는 스냅샷도 만들지 않는다.
- **함정 1 — 로컬 transport는 `-c` 설정을 원격에 넘기지 않는다.** git은 file:// 원격의 `receive-pack`을 띄울 때 `GIT_CONFIG_PARAMETERS`를
  지운다. 그래서 `-c core.hooksPath=<빈 폴더>`는 **우리 쪽** 훅만 끈다 — 원격 bare 저장소의 `pre-receive`는 그대로 돈다(그것은 원격의 정책이다).
  테스트에서 원격 훅이 거절하면 결과는 `PUSH_REJECTED`다.
- **함정 2 — 관찰하는 쪽이 index를 바꾼다.** 평범한 `git status`는 index를 새로 쓰고 `post-index-change` 훅을 부른다. 백업 러너와
  테스트의 지문 관찰자는 모두 `--no-optional-locks`(+ `GIT_OPTIONAL_LOCKS=0`)와 빈 `core.hooksPath`로 돈다 — 빠지면 「바이트 그대로」 검사가
  관찰자 자신 때문에 깨진다.
- **격리된 git.** 러너는 시스템·전역 설정을 읽지 않고(`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`·Windows `NUL`), 상속된 `GIT_*`·`GH_*`를
  버리고, `core.fsmonitor=false`·`protocol.allow=never`(원격 호출만 https·file 허용)로 돈다. 커밋 신원(user.name/email)만 개인 설정에서 읽는다.
  Mac의 `/usr/bin/git` 껍데기는 개발자 도구가 있을 때만 쓴다(`macStubIsSafeToRun`과 같은 이유).
- **GitHub 원격은 아직 올리지 않는다 — 설계 §8 0단계 실측 전(2026-12-07).** 숨은 ref를 GitHub가 받는지(룰셋), 받은 뒤 Actions·Vercel 배포가
  일어나지 않는지를 실제 저장소에서 재지 않았다. 그래서 `DEVICE_BACKUP_GITHUB_REFS_MEASURED=false`(`src/deviceBackupGate.ts`, 화면도 읽도록
  import 없는 모듈 — `src/deviceBackupRun.ts`가 다시 내보낸다)인 동안
  GitHub 원격은 계획(`buildDeviceBackupPlan`)과 실행(`backupOne`, 원격 해석 전) 모두에서 `GITHUB_REFS_UNMEASURED`로 건너뛰고, 로컬 저장소 원격만
  올린다. 화면 머리말과 AI 미리보기 요약도 그렇게 말한다. 실측 결과를 기록한 뒤에만 이 상수를 켠다 — 켜는 커밋에 측정 기록(날짜·저장소·룰셋·
  Actions/배포 없음 확인)을 함께 남길 것. 아래 GitHub 계정 경로는 그때 쓰인다.
  **이식도 같은 스위치를 따른다(2026-12-07, 통합 리뷰 F1).** 이식은 GitHub 저장소만 받으므로(`parseImportedManifest`가 로컬 저장소를 거절) 꺼진 동안은
  어떤 백업도 내보낼 수 없었다 — 그런데 「내보내기」는 백업됨이 1개 이상이면 보였고 늘 422로 실패했다. 지금은 `DEVICE_TRANSPLANT_OPEN`(= 이 상수)이
  꺼져 있으면 「이식」 탭을 비활성화하고 한 문장(`DEVICE_TRANSPLANT_CLOSED_TEXT`)으로 이유를 말하며, 「내보내기」는 열어 본 백업의 항목으로
  `deviceBackupExportable`(보낸 항목은 GitHub 저장소만, GitHub에 하나 이상 올림)이 참일 때만 보인다. 상수만 켜면 UI를 더 고치지 않고 열린다
  (머리말의 「지금은 로컬 저장소 원격만」 문장과 AI 미리보기 요약은 그때 함께 고친다). 서버의 내보내기·가져오기 검사는 그대로다.
- **GitHub는 그 프로젝트의 계정으로만.** `PlatformGithubPush.backupAccess`가 바인딩된 계정·저장소(없어진 바인딩을 다른 origin으로 대체하지 않음),
  node_id, 공개 여부를 확인하고, git 호출마다 원격 설정과 계정을 다시 확인한 뒤 `gh auth git-credential` 도우미로 토큰을 자식 환경에만 준다.
  계정이 없으면 그 프로젝트는 `GITHUB_ACCOUNT_UNAVAILABLE`로 건너뛴다.
- **비밀·크기.** 나갈 객체(`rev-list --objects <tips> --not --remotes`)를 `highConfidenceSecretRule`(`src/gitSafety.ts`, 장기기억 GitHub 보관과 공유)로
  검사한다. 걸리면 그 저장소만 막고 보고에는 파일 이름과 규칙 이름만 남긴다. 95MB 넘는 파일은 `OBJECT_TOO_LARGE`(WIP 단계에서는 `WIP_FILE_TOO_LARGE`).
- **잠금.** 프로젝트마다 작업공간 잠금 안에서 한다. 바쁘면 `LOCK_BUSY`로 건너뛰고 전체는 partial — 잠금을 회수하지 않는다.
- **기록.** `<app-data>/device-backup/manifests/<backupId>.json`(항목 64KB·최대 256개, 절대 경로 없음). 화면이 읽는 status에도 절대 경로·push URL은 없다.
- **아직 안 한 것(1b 이후).** 백업 전 장기기억 올리기(설계 ④-1), 새 저장소 만들기(`githubRepositoryCreateArgsWithoutPush`는 argv만 — 실행 경로 없음),
  기본 브랜치 push 옵트인, Supabase 기록(1b, `src/schemaSql.ts`), 새 기기에서 복원(2–3단계), 휴대폰 표면.

## 기기 이식 — 빈 폴더에만 받고, 있던 저장소에는 브랜치만 더한다 (2026-12-06, 2단계)

옛 기기의 백업(위 절)을 새 기기로 가져온다. 「도구 및 설정 → 기기 백업·이식」의 「이식」 탭(`src/DeviceTransplantSection.tsx`, 백업 패널과 함께 지연 로딩)이
화면이고, `POST /api/device-transplant`(`src/deviceTransplantRoutes.ts`, `op`: export·import·preview·plan·run·status·verify·list)가 길이다.
엔진은 `src/deviceTransplant.ts`, 폴더 짝짓기 `src/deviceTransplantPathMap.ts`, 가져오기 `src/deviceTransplantManifestImport.ts`,
체크리스트 `src/deviceTransplantChecklist.ts`, 영수증 `src/deviceTransplantReceipts.ts`, 화면 문구 `src/deviceTransplantText.ts`(Node 없음 —
화면과 엔진이 같은 문구를 읽는다). 테스트 `tests/device-transplant-*.test.ts(x)`, 테스터 검사는 `device-memory-language-contracts`에 묶었다(검사 96개가 꽉 참).

- **실행은 앱 화면에서만.** 백업과 같이 `isRemoteControlManagementRequest`로 막는다. 설치 앱 화면은 전용 Tauri 명령 `device_transplant_request`로
  부른다 — 가져오는 파일이 수 MB라(요청 한도 = 매니페스트 상한 × 2 + 64KB) 일반 브리지에 맞지 않는다. 백업 패널의 `device_backup_request`와 함께
  `src-tauri/src/lib.rs`의 `device_management_request`를 지난다: 메인 창만, 경로마다 자기 요청·응답 한도, 읽기 300초, 일반 관리 명령으로는 이 두 경로에
  닿지 못한다(Rust 테스트 + `tests/device-transplant-panel.test.tsx`가 패널의 `invoke` 이름이 등록돼 있는지 본다). AI(MCP)에는 이식 도구를 주지 않는다.
  **RC 병합(2026-12-07)**: 두 명령 모두 백업의 세 갈래 경로(`remote_control_management_request_staged`)를 지난다 — 이식은
  「기기 이식 요청을 보내지 못했습니다 — …」(다시 보내도 된다)와 「…결과를 확인하지 못했습니다 — 다시 보내지 말고 「기록 다시 읽기」로…」를 가르고,
  응답 한도는 `remote_control_management_response_max_bytes`의 `DEVICE_TRANSPLANT_PATH`(= 요청 한도, `export`가 백업 파일을 문자열로 돌려준다).
  화면은 `deviceTransplantErrorMessage`(Error·문자열 모두)를 거치고, 「기록 다시 읽기」(`device-transplant-reload`, 읽기 전용 — 목록을 읽고
  따라가던 이식의 상태를 다시 읽는다)는 진행 중에도 보인다. 실행(`run`)은 계획을 쓰고 지우므로 결과를 모르는 실행을 같은 확인으로 두 번 시작하지 않는다.
  Rust 테스트 `device_transplant_route_has_its_own_command_limits_and_three_outcomes`.
- **흐름.** 옛 기기 「백업」 탭에서 연 백업의 「내보내기」(끝난 백업 중 새 기기가 읽을 수 있는 것만, 가져오기와 같은 정규화 형식 — 읽기 전용이라 결과를
  모르면 「내보내기」를 다시 눌러도 된다고 말한다, `deviceBackupExportErrorMessage`) → 새 기기 「백업 기록 파일 가져오기」(믿지 않는 입력:
  `parseImportedManifest`가 끝난 v1 매니페스트만 받고, `<app-data>/device-transplant/imports/<backupId>.json` 0600에 보관 — 같은 ID에 다른 내용은 거절)
  → 미리보기(루트 짝짓기는 같은 이름이어도 `suggested`일 뿐, 사람이 「맞습니다」나 선택으로 확정해야 고를 수 있다) → 계획(10분, 해시를 화면에 보임)
  → 「이 계획으로 이식 시작」 한 번. 계획 하나에 실행 하나, 동시에 한 이식만.
- **덮어쓰지 않는다.** 폴더 상태: 없음·빈 폴더면 clone, 같은 저장소(그 폴더가 최상위이고 origin이 백업 저장소)면 fetch로 브랜치만 더한다 —
  현재 브랜치·index·작업 파일은 그대로(테스트가 지문으로 확인). 다른 내용이 있는 폴더는 미리보기에서 고를 수 없고(`TARGET_NOT_EMPTY`), 계획이 그것을
  담으면 409로 거절, 엔진도 실행 때 다시 본다. 갈라진 로컬 브랜치는 옮기지 않고 `agentstoz/restore/<id8>/<branch>`, 커밋하지 않은 작업은
  `agentstoz/wip/<seat>/<ts>/<branch>` 브랜치로만 받고 **적용하지 않는다.** force·`+` refspec·reset·clean·checkout으로 기존 작업을 덮는 일 없음.
- **폴더 경로는 하나로.** 루트가 심볼릭 링크여도 미리보기·계획·엔진·영수증 해시·등록이 같은 폴더를 보도록 `canonicalTransplantFolder`가 부모를
  realpath하고 마지막 이름은 그대로 둔다(마지막이 링크면 엔진이 거절). 그렇게 푼 폴더가 루트 밖이면(루트 안의 링크가 밖을 가리킴) 막는다
  (`TRANSPLANT_TARGET_OUTSIDE_ROOT`). 작업공간 잠금은 있는 폴더에만 걸리므로 clone 대상은 빈 폴더로 먼저 만들고, clone이 실패해 비어 있으면
  그 호출이 만든 폴더만 하나씩(재귀 없이) 다시 지운다.
- **반쯤 받은 폴더(`.git`만, index 없음).** 이 엔진이 clone을 시작했다는 영수증(이 이식이든 다른 이식이든, `isUnfinishedTransplantClone`)이 있을 때만
  이어서 받고 checkout한다. 영수증이 없으면 남의 `clone --no-checkout`이므로 손대지 않는다(`TARGET_INCOMPLETE_CLONE`). 그리고 어느 모드든
  **HEAD가 있는데 index가 없으면 `done`이 아니다**(`CHECKOUT_MISSING`, 일부만 옮김) — 그대로 두면 모든 파일이 지워진 것으로 stage돼 보인다.
  결과를 모르던(`unknown`) 항목은 이번 실행이 폴더를 다시 보기 전에 멈추면(잠금 사용 중·앱 종료) 모드·단계를 그대로 둔 채 `unknown`으로 남는다.
- **대소문자.** macOS·Windows(또는 `core.ignorecase`)에서는 `Feature`와 packed `feature`가 한 파일이라, `Feature`를 만들면 사람이 쓰던 `feature`가
  움직인다(검토에서 재현). 그래서 브랜치·복원·WIP 이름을 디스크처럼 접어서 비교하고, 겹치면 만들지 않고 복원 브랜치로 받거나 `BRANCH_CASE_CONFLICT`로 알린다.
- **`.git` 안에는 받지 않는다.** clone 전에 그 폴더(없으면 가장 가까운 부모)에서 `rev-parse --is-inside-git-dir`를 본다(`TARGET_INSIDE_GIT_DIR`).
  Windows 대상은 `GIT~1` 같은 짧은 이름 조각도 막는다(git의 `is_ntfs_dotgit`). Windows에서는 clone·checkout에 `-c core.longpaths=true`를 준다
  (러너가 전역 설정을 읽지 않으므로 「전역에서 켜세요」는 이식에 소용없다 — 받은 뒤 그 폴더에서 쓰려면 켜라고 안내한다).
- **Windows 체크리스트 명령.** PowerShell은 ‘ ’ ‚ ‛도 작은따옴표로 닫으므로 `powershellQuote`로 모두 겹친다. cmd.exe 메타문자(& | < > ^ %)나
  줄바꿈이 든 값은 명령을 아예 내지 않는다.
- **4단계 등록.** 작업 트리가 열린 `done`·`partial` 프로젝트마다 **새 항목**을 더한다 — name·category(`프로젝트`)·description·githubUrl(s)·
  folderPath만, 포트 번호 없음(이 기기의 포트와 부딪히지 않게). 그 폴더가 이미 등록돼 있으면 그대로 둔다 — 이 확인과 쓰기는 ports 잠금 안에서 한
  번에 한다(`registerTransplantedProject`, 그 사이 다른 경로가 같은 폴더를 등록해도 두 줄이 되지 않는다). 작업 트리가 없는 clone(`CHECKOUT_MISSING`)은
  등록하지 않고 화면이 「이어서 실행」하라고 말한다. 등록 도중 앱이 꺼져 등록이 빠진 항목도 「이어서 실행」으로 끝낸다(`status.resumable`). 출처(옛 portId 대신 itemKey·sourceDeviceId·
  backupId)는 영수증(`<app-data>/device-transplant/receipts/`)에만 — `PortInfo`·Supabase 컬럼은 늘리지 않았다. **Push는 저절로 하지 않는다** —
  화면이 기존 「Push」 버튼을 누르라고 말한다.
- **5단계 장기기억.** 새로 받은 clone에 설정이 없으면 `linkMemoryFromManifest`로 옛 기억 ID에 잇고 「Pull 필요」라고 말한다(처음의 「원격 백업 없음」은 정상).
  저장소에 설정이 들어 있으면 `tracked`(사람의 평소 Pull), 다른 ID면 `other`로 두고 바꾸지 않는다. fetch로 받은(있던) 저장소는 작업 트리를 건드리지 않으려고
  아예 손대지 않는다(`existing-repository`).
- **GitHub 읽기.** 프로젝트 바인딩이 아니라 이 기기 **기본** GitHub 로그인(`PLATFORM_CLI_DEFAULT_ACCOUNT`)을 쓴다(새 기기에는 아직 등록 프로젝트가 없다).
  clone·fetch 한 번마다 `platformCliHost.using` 안에서 `assertCurrent`로 확인한 뒤 `gh auth git-credential` 도우미로 그 git 자식 환경에만 준다
  (`DeviceTransplantSource.withCredential` — 토큰을 범위 밖으로 들고 나가지 않는다, 캐시 없음).
  로그인이 없으면 공개 저장소만 받고, 비공개는 `CLONE_FAILED`(「이 기기의 GitHub 로그인을 확인하세요」).
- **결과를 모르면 다시 보내지 않는다.** `CLONE_OUTCOME_UNKNOWN`·앱 종료로 멈춘 이식은 「이어서 실행」 — 같은 백업으로 새 계획을 사람이 다시 확인하고,
  엔진은 폴더부터 다시 읽는다. 「다시 확인」(`verify`)은 읽기 전용: 브랜치가 백업과 같은지, 프로젝트로 등록돼 있는지, 기억이 이어졌는지.
  기존 저장소로 받은(fetch) 항목에 기억이 없으면 「다시 확인」은 실패가 아니라 안내(`left`)다.
- **아직 안 한 것.** 백업 패널을 앱에 마운트하기, Windows 대상의 저장소 경로 검사(`readTransplantTrees`·`checkTreeForTarget`은 있지만 받기 전에는
  tree가 없어 미리보기는 `TRANSPLANT_TREE_UNCHECKED` 주의만 낸다 — 받은 뒤 checkout 전에 두 번째 확인을 받는 설계가 필요하다. 지금은 checkout이
  실패하면 `CHECKOUT_MISSING`으로 남고 등록하지 않는다), 워크트리 다시 만들기(체크리스트로만 안내), 옛 기기 은퇴(차단만, 설계 기본값), 휴대폰 표면.

## 반납 점검 · 인증키 백업 파일 · 새 기기 복원 (2026-12-12)

「기기 백업·이식」 창의 탭은 **반납 점검(기본) → 인증키 파일 → 백업 → 이식 → 새 기기 복원** 순서다. 이식 관문
(`DEVICE_TRANSPLANT_OPEN`·GitHub 숨은 ref 실측)은 바꾸지 않았다 — 복원 탭도 관문이 닫혀 있으면 이식 버튼을 내지 않는다.
세 탭 모두 **앱 화면 전용**이다: 원격·MCP·AI 경로는 기기 백업과 같게 `isRemoteControlManagementRequest`·Tauri 전용 요청으로 막는다.

**반납 점검(읽기 전용, `src/deviceReturnCheck.ts`·`DeviceReturnCheckSection.tsx`).** `deviceBackup` 라우트의 `return-check`
하나가 ① 백업 안 된 작업(기기 백업 스캔 요약) ② 클라우드 백업 안 됨·`githubUrl` 없는 장기기억(`lastSyncedHash===contentHash`만 백업됨)
③ 인증키 표(이름 + 있음/없음만 — **값은 절대 읽어 보내지 않는다**)를 돌려준다. ④ 이 기기 자리(「비우기」 안내)는 화면이
`readCommunitySeats`로 읽는다. 전부 ✅일 때만 「반납 준비 완료」. 브라우저 프로필 로그인 줄은 ℹ️ 정보 줄이라 준비 판정에 넣지 않는다.
- 이동 불가 행(Claude/Codex 로그인·로컬 데이터 키·기기 신원 키·`agentstoz-api`)의 있음/없음은 **확인하지 않는다**(「확인 안 함」) —
  다른 바이너리 소유 keychain 항목을 건드리면 허용 창이 뜬다.
- 브라우저 로그인 수는 keychain **속성만**(`kSecReturnAttributes`, https 계정 수) 센다 — 인증·비밀값 없음. 프로필 범위는 지금
  암호화된 항목 데이터 안에 있어 인증 없이 프로필별로 셀 수 없다 → **현재는 전부 「기본 프로필」로 센다.** TS 계약은 이미 여러 프로필을 받는다.

**인증키 백업 파일(`src/deviceKeyBackup*.ts`, 라우트 `/api/device-key-backup`).**
- 암호: 암호문구(10–1024자) → scrypt(N=2^17, r=8, p=1, 32바이트, salt 16바이트; 매개변수를 파일에 적는다) → AES-256-GCM(nonce 12, tag 16).
  머리(형식·버전·KDF·salt·nonce·만든 자리·시각)를 JSON 배열로 직렬화해 **AAD**로 묶는다. 키 **이름 목록은 암호문 안**에만 있다.
  틀린 암호와 변조 파일은 같은 `KEY_BACKUP_UNREADABLE`로 답한다. 파일 1 MiB·128개·값 16 KiB 상한, maxmem 상한으로 조작된 KDF를 막는다.
- 옮기는 것: 외부 AI 키(Tavily·Jev), 음성 OpenAI, 음성 Gemini(검토 수정에서 추가), KAT, 프로젝트 platform-cli GitHub 토큰(관리형 `pcli_`만).
  옮기지 않는 것: 기기 신원 키, Claude/Codex 로그인, 로컬 데이터 암호화 키, 브라우저 로그인(v1은 `browserLogins` 예약 구역만 두고
  비어 있지 않으면 거절), gh 자체 로그인, 다른 CLI 토큰(다시 로그인).
- 내보내기·가져오기 둘 다 **Mac 앱의 소유자 확인**(Touch ID·Apple Watch·Mac 암호, 기존 owner-auth) 뒤 `key-backup-v1` 라벨 HMAC 증명(60초·1회용 nonce). 출처 하나라도
  못 읽으면 내보내기 전체를 거절한다. 마지막 내보내기 기록은 키마다 「이름 + 변경 표식」의 sha256만 남긴다(아래 검토 수정 절).
- 가져오기: 같은 이름이 있으면 **결정 없이는 아무것도 쓰지 않는다**(409 + `undecided`). 단일 키는 건너뛰기/바꾸기, 목록 키는
  건너뛰기/둘 다 두기. 첫 쓰기 전에 `imports/<requestId>.json`을 남기고, 결과를 모르는 항목에서 멈추며, 같은 requestId는 다시
  실행하지 않고(`replayed`) 화면은 「결과 다시 읽기」만 준다 — **자동 재전송 없음.**
- 값은 로그·응답·오류·테스트 출력에 나오지 않는다(`tests/device-key-backup.test.ts`가 출력을 잡아 검사한다).
- **Windows는 아직 못 한다** — owner-auth가 Mac 전용이다(Windows Hello 미구현). 화면이 그 이유를 말한다(`ownerConfirm:'mac-only'`).

**검토 수정 (2026-12-12, 발견 A–N).** 결정과 이유만 적는다 — 근거 테스트는 `tests/device-key-backup.test.ts`·
`tests/device-return-check.test.ts`·`tests/device-backup-routes.test.ts`·`tests/device-migration-panel.test.tsx`.
- **내보내기는 두 단계다(A1).** `export`는 파일과 **1회용 `exportId`**(UUID, 메모리 보관·15분·최대 8개)만 답하고 아무것도 기록하지
  않는다. 화면이 파일을 디스크에 쓴 **뒤에만** `export-saved`(exportId)를 보내고, 그때 마지막 내보내기 기록을 쓴다. 저장 창 취소·쓰기
  실패는 기록하지 않고 화면이 그렇게 말한다. 저장 창이 없는 경로(다운로드·복사 상자)는 사람이 「저장했음」을 누를 때만 보낸다.
  `export-saved`는 비밀이 아닌 표식 기록만 쓰고 id가 그 Touch ID 내보내기의 답에만 실리므로 두 번째 Touch ID를 받지 않는다 —
  Rust `READ_OPERATIONS`에 들어 있다(OWNER가 아니다). 모르는·만료된·이미 쓴 id는 409 `KEY_BACKUP_EXPORT_UNKNOWN`.
- **키마다 변경 표식(A2) — 값은 해시하지 않는다.** 표식은 이미 비밀이 아닌 것만 쓴다: 외부 AI = `keyId`, 음성 OpenAI·KAT = keychain
  항목의 **수정 시각(mdat)**, GitHub = `계정id:revision`, Gemini = 암호화 저장 파일의 `iv`. 기록 v2는 `{n,m}`(둘 다 sha256)이다.
  표식을 못 얻는 키와 **v1 기록(이름만)** 은 「값이 바뀌었는지 확인할 수 없음」으로 세고 반납 점검에서 ⚠️다 — 「같다」로 보지 않는다.
- **keychain 속성만 읽는다(I·E).** `/usr/bin/security find-generic-password -s … -a …`(`-g`·`-w` 없음)는 비밀값 없이 속성만 준다.
  2026-12-12 실측(임의 서비스 이름의 임시 항목, 확인 뒤 지움): Bun.secrets 항목은 login keychain에 있고 이 명령으로 보이며, 값을 다시
  쓰면 mdat가 바뀌고, 없으면 종료 코드 44다(`src/keychainItemAttributes.ts`). KAT의 있음/없음은 이것만 본다. 목록에는 있는데 keychain
  값이 없는 키는 「키체인에 값이 없음 · 이 항목은 옮길 수 없음」으로 따로 세고 **막지 않는다** — `inventory()`와 `read()`가 같은 집합을 본다.
- **Gemini 음성 키(F).** 파일 payload 버전 2. v1 출처만 담긴 파일은 여전히 v1로 만들고, 읽기는 v1(옛 출처만)·v2 모두 받는다.
  `platform-cli.other` 라벨은 `PLATFORM_CLI_PROVIDERS`에서 만든다(지금 Vercel·Supabase·Google Workspace — 이 브랜치에 Cloudflare 없음).
- **가져오기 자리는 동기로 잡는다(G).** 첫 `await` 전에 `running`에 넣는다. 같은 requestId가 진행 중이면 `state:'running'`·`replayed`로
  답하고 두 번 실행하지 않는다. 화면은 그 답을 「결과 모름 → 결과 다시 읽기」로 바꾼다(H). 화면을 다시 열면 `imports` 목록(사이드카의
  기록)에서 끊긴·진행 중 가져오기를 보여주고 「결과 확인」은 **원래 requestId**로 `import-status`만 읽는다 — 새 id로 다시 보내지 않는다.
  ⚠️ 화면 파일에는 `sessionStorage`를 쓸 수 없다(패널 테스트가 막는다) — 기록은 서버 목록이 정본이다.
- **약한 암호는 경고만(J)** — 같은 글자·짧은 단위 반복, 연속(abc·123·키보드 줄), 한 종류 글자만, 흔한 단어. 버튼은 막지 않는다.
- **문구(K).** 옮기는 GitHub 토큰은 AgentsToZ가 관리하는 계정(`pcli_`)만이다. gh CLI 자체 로그인과 「이 Mac 로그인」 기본 계정은 `gh-login`
  「다시 로그인」 행이다. 복원 탭은 AgentsToZ 브라우저의 사이트 로그인(프로필마다)이 파일에 없다고 말한다.
- **반납 점검(B·C·D·L·M·N).**
  - 스캔이 찾은 것을 그대로 말한다: 무시된 비밀 파일(이름 최대 5개 + 「외 N개」), 잘린 스캔, detached HEAD의 안 올린 커밋
    (`rev-list --count <sha> --not --remotes`), stash 수(`refs/stash` reflog), 사라진 폴더, 안쪽 폴더(바깥 저장소가 등록돼 있으면 덮인 것으로,
    아니면 ⚠️). 스캔 필드가 없으면 「확인하지 못함」(⚠️) — 없는 값을 0으로 읽지 않는다.
  - 장기기억의 GitHub 주소는 **클라우드에 올라간 최신 revision**(`longTermProjectSources`)에서 읽고 `memoryId`로 묶는다. 클라우드를 못 읽으면
    「확인 못 함」. 포트 목록은 256개에서 자르고 잘리면 ⚠️.
  - 자리: `seats` 라우트가 `freshRead:'read'|'outside'|'malformed'`를 준다(`freshCommunitySeatRead`). 오래된·모양이 틀린·못 읽은 답은 ⚠️다.
    커뮤니티 밖은 **사람이 체크할 때까지 ⚠️**다(아래 「검증 뒤 수정」 — 처음 수정에서는 ✅였다).
  - 라우트는 장기기억·인증키를 **각각** 읽어 한쪽 실패가 다른 쪽을 지우지 않는다. 요청이 실패하면 남은 행이 「확인하는 중」에 머물지 않는다.
  - Windows는 인증키 행에 이유를 쓰고 버튼을 내지 않으며 상태는 ⚠️로 둔다(L). 브라우저 줄은 「로그인 저장한 사이트(주소) N개」.
  - `agentstoz-api` 행은 ⚠️ 「용도 확인 필요」(N). 코드에서 이 이름은 health 응답의 서비스 이름으로만 나온다 — keychain 항목인지 확인되지
    않았다. ~~그래서 지금은 실제 카탈로그로 「반납 준비 완료」에 닿을 수 없다~~ — **S4(아래 절)에서 고쳤다.**
  - Windows Hello 동등성은 범위 밖이다.

**검증 뒤 수정 (2026-12-12, 검증자 2명의 발견).** 근거 테스트는 위 네 파일.
- **「옮길 수 없음」인 키가 파일 만들기 전체를 막던 것.** 음성 OpenAI는 `inventory()`가 missing으로 세는데 `read()`가 `voice().key()`를 불러
  throw → `KEY_BACKUP_SOURCE_UNREADABLE`로 **파일 전체**가 안 만들어졌다(교착). 이제 `read()`도 같은 속성 판정으로 건너뛴다. Gemini는 설정
  파일을 여는 AES 키가 keychain 항목(`GEMINI_VOICE_AES_KEYCHAIN`)이라 그 속성이 「없음」이면 missing·건너뜀이다. 표식은 **값보다 먼저** 읽는다
  (음성·KAT) — 그 사이 저장은 「바뀜」으로 보이고, 옛 값이 새 표식으로 ✅가 되지 않는다. mdat 1초 해상도 안의 두 번 저장은 여전히 못 가린다.
- **Windows KAT.** macOS 밖은 속성 읽기가 없어(`unknown`) KAT가 영구 「확인하지 못함」이었다. `bunSingleSecret`은 macOS 밖에서만 저장소에서
  있음/없음을 읽는다(2026-12-12 이전과 같음, Credential Manager는 접근 창이 없다) — 표식은 null. macOS의 `unknown`은 값을 읽지 않고 그대로 둔다.
- **자리: 커뮤니티 밖 ≠ 자리 없음.** 자리 행은 `(room_id, device_id)`로 묶이고 「비우기」(`seat-remove`)만 지운다 — 커뮤니티를 나가도 남는다.
  그래서 `outside`는 ⚠️ 「커뮤니티에 연결돼 있지 않아 자리를 확인할 수 없음」이고, 사람이 「자리에 앉은 적이 없거나 다른 Mac에서 비웠음」을
  체크해야 ✅다(`deviceReturnSections(...,{seatOutsideConfirmed})`, 화면 상태에만 있음). 체크는 `outside`에만 듣는다.
- **가져오기 표시.** 머리글은 `deviceKeyImportHeadline` 하나 — `running`은 「아직 진행 중」, 기록 읽기는 「이미 끝난 … 기록」, 「마쳤습니다」는
  이 화면이 보낸 요청이 끝났을 때뿐. 「지난 가져오기 → 결과 확인」은 따로 보여 주고(`deviceKeyImportReadBack('past')`) 진행 중인 가져오기의
  `pending`·「결과 다시 읽기」를 건드리지 않는다. 진행 중의 `not-run`은 「아직 하지 않음」.
- **「저장했음」 확인.** `export`가 `createdAt`(export-saved가 기록할 시각)을 함께 답한다. 확인이 거절되거나 답이 없으면
  `confirmExportedKeyFile`이 status의 `lastExport.createdAt`과 비교한다 — 같으면 이미 기록됨(앞선 응답 유실), 거절이면 「반영하지 않았습니다
  — 다시 만드세요」(`saved-refused`, 예: 저장 창 15분 초과), 답도 status도 없으면 「확인하지 못했습니다」. **다시 보내지 않는다.**
- **문구.** 파일도 옮길 키도 없는데 `decide` 행이 남으면 「옮길 인증키 없음 · 용도 확인이 필요한 항목이 남음」. 목록 키 일부만 keychain 값이
  없으면 「있음 (N개) · M개는 키체인에 값이 없음…」(`presence()`가 `count`를 준다; 옛 사이드카는 예전 문구).

**S4 — 「반납 준비 완료」에 닿는다 (2026-12-12, 감사 C-3·B-7·C-8).** 근거 테스트: `tests/device-return-check.test.ts`(실제 카탈로그
회귀·확인/되돌리기·준비 규칙·소스를 읽는 키 목록 대조·저장소), `tests/device-migration-panel.test.tsx`(체크·끝 상자·키 목록·자리 문구),
`tests/device-backup-routes.test.ts`(`return-ack` 라우트), `tests/device-key-backup.test.ts`(자리 없는 파일 이름). 모두
`device-memory-language-contracts` 검사에 들어 있다.
- **`decide` 행은 질문이지 영구 차단이 아니다(C-3).** 실제 카탈로그의 `agentstoz-api`(`move:'decide'`)가 인증키 칸을 영원히 ⚠️로 두어 다른 것이
  다 ✅여도 준비 완료가 나올 수 없었다. 이제 행마다 문장 하나(`deviceDecideAckText` — 행 이름을 넣고 「옮기지 않습니다」를 말한다)를 사람이
  체크한다. 사이드카가 그 **문장과 시각**을 `<appData>/device-backup/return-check.json`(0600, 원자 쓰기, `src/deviceReturnAcknowledgements.ts`)에
  남기고, 체크를 풀면 지운다. 반납 점검에는 그 전까지 자기 기록이 없었다(「커뮤니티 밖」 체크는 화면에만 있다) — 그래서 백업 기록 폴더에 작은
  파일 하나를 더했다. 라우트는 `POST /api/device-backup {op:'return-ack',rowId,text,acknowledged}` — 앱 화면 전용(같은 `authorized`), MCP·휴대폰은
  닿지 않는다. **체크는 키를 옮기지도 읽지도 않으므로 Touch ID를 받지 않는다**(「커뮤니티 밖」 체크와 같은 급).
  - 받는 것은 카탈로그의 `decide` 행, 그리고 **지금 그 행의 문장**뿐이다. 다른 문장은 409 `DEVICE_RETURN_ACK_STALE`. 읽을 때도 지금 문장과 같은
    체크만 센다 — 주인이 D-3을 정해 행의 뜻이 바뀌면 옛 체크는 답이 아니다. 기록을 못 읽으면 `acknowledgements:null` → 「확인 기록을 읽지
    못했습니다 — 다시 체크하세요」, 다음 체크가 그 파일을 바꾼다(체크 말고는 든 것이 없다). 옛 사이드카(필드 없음)는 체크 없음으로 읽는다.
  - 준비 규칙: 작업·장기기억·자리 ✅ + 인증키는 **옮길 키가 다 처리됨(파일 또는 옮길 키 없음) 그리고 모든 `decide` 행 체크**. 체크가 파일을
    대신하지 않는다.
  - `agentstoz-api`의 뜻은 바꾸지 않았다(D-3). 문구만 사람이 읽고 체크할 수 있게: `purpose` = 코드에서 이 이름은 앱의 내부 API 이름(상태 응답
    `service`, 실행 파일 `agentstoz-api-sidecar`)으로만 쓰이고, 이 이름으로 키체인 항목을 만드는 코드는 없다 — 키체인에 그런 항목이 있다면
    AgentsToZ가 만든 것이 아니다. 체크 문장: 「확인했습니다 — agentstoz-api 항목은 옮기지 않습니다. 새 기기에서는 앱을 설치하면 같은 이름의
    내부 API가 다시 생깁니다.」
- **로컬 데이터 키 전부(B-7).** 행은 4개만 이름으로 들었다. `LOCAL_DATA_KEY_GROUPS`(카탈로그)가 코드가 만드는 **16개**를 네 묶음(내 기록·설정 /
  워크룸·미션 / 기기 간 요청·휴대폰 / 음성·전화)으로, 각각 무엇을 잠그는지와 함께 든다. 커뮤니티 마스터 키(`agent-dialogue.v1`)는 기기 신원
  행이다. 하나도 옮기지 않는다 — 잠근 기록이 이 기기에만 있어 키만으로는 열 것이 없다(데이터를 옮기는 것은 D-8). 테스트가 `src/`·`api-server.ts`의
  `com.portmanager.portmanager.*.vN` 문자열과 `keychainService:` 값을 읽어 **목록에 없는 새 키가 생기면 실패한다**.
- **자리는 창이 읽는다(C-8).** 자리 읽기가 반납 점검 탭 안에 있어, 읽는 중에 「인증키 파일」로 옮기면 탭이 내려가며 답을 버렸고 파일 이름에
  `device`가 들어갔다. 이제 `DeviceBackupPanel`이 읽기 하나를 쥐고(`readReturnSeat`, 반납 점검이 시작한 것을 키 탭이 기다린다 — 새 원격 읽기
  없음) 두 탭에 준다. 키 탭은 자리 답이 오기 전에는 「파일 만들기」를 막고 「자리를 확인하는 중」이라 쓰며, 답이 오면 파일에 적을 자리(또는
  적지 않는 이유: 자리 없음·커뮤니티 밖·확인 못 함)를 말한다. 자리가 없으면 파일 이름에 자리 낱말이 없다(`agentstoz-keys-<시각>…`).
- **끝 상자.** 준비 완료면 「확인하고 넘긴 것 → 백업된 곳 → 옮기지 않는 것 → 새 기기에서 직접 할 일(번호)」, 아니면 「남은 일」을 구역 순서대로
  (`deviceReturnEndState` — 구역에서 만들어 구역보다 더 말하지 않는다).
- **남은 것.** 진단(diagnosis-devices 원인 24의 둘째 겹): 작업 구역은 폴더 없음·Git 아님·무시된 비밀 파일도 문제 줄이라, 그런 프로젝트가 있는
  기기는 여전히 준비 완료에 닿지 않는다. 그것을 사람이 「옮기지 않음」으로 넘기게 할지는 주인 결정(N-1)이라 이 조각에서 하지 않았다 — 같은
  기록 파일을 쓰면 된다.

**앱이 만든 파일 · 소유자 확인 문구 · 안전한 복원 순서 (2026-12-18, PLAN P1-7·P1-8·P0-2/E17).** 근거 테스트:
`tests/device-return-check.test.ts`(「반납 점검 — 앱이 만든 파일」)·`tests/device-migration-panel.test.tsx`.
- **반납 점검의 소음(P1-7).** 1호 실측: git 76개 모두 「커밋하지 않은 변경」, 표본 경로 약 40개 중 35개가 아젠투지가 쓴 파일. 스캔이
  워크트리마다 바뀐 경로 목록(`changedPaths` — `git status --porcelain=v1 --untracked-files=all`의 경로·`xy`, 바이트 증명 `appWritten`)을 주면
  `returnPathOrigin`이 정확한 경로(생성기에서 읽은 목록, glob 없음)로 넷으로 나눈다:
  - `generated` — 저장마다 통째로 다시 쓰는 파일(`RETURN_REGENERATED_FILES` = `appGeneratedChanges.ts` `FULL_FILE_PATHS`)과 지우는 옛 파일의 삭제.
  - `memory` — `.agent-memory/`(문서·노트·journal·config). 장기기억 클라우드 백업이 옮긴다 — 주 체크아웃에서만, 그 장기기억이 최신일 때만 할 일 없음.
  - `needs-proof` — 사람 글과 앱 블록이 섞일 수 있는 파일(마커 파일·훅 JSON·테스터 파일). 스캔이 바이트로 증명할 때만 앱 것이다: 추적 파일의
    ` M`은 `classifyAppGeneratedChange`(팀 작전과 같은 판정), 새 훅 파일은 `{}`에서 바뀐 것으로 같은 판정, 나머지는 `returnChangeAppWritten`
    (러너·공용 시나리오/페르소나는 테스터가 메타데이터에 적은 sha256, 새 메타데이터는 테스터 키만, `.agentstoz/.gitignore`는 `/maintainer/`·
    `project-intent.json` 줄만, 새 마커 파일은 블록만).
  - `person` — 그 밖 전부와 충돌(`U`·`AA`·`DD`). `.agentstoz/maintainer.json`은 프로젝트 층이라 사람 것이다.
- 앱 것만 바뀌고 장기기억 백업이 최신인 프로젝트는 ⚠️ 줄이 아니라 접힌 「AgentsToZ 설정 파일만 바뀐 프로젝트」 묶음(`RETURN_QUIET_NOTE`: 새
  컴퓨터에서 다시 만들어지고 장기기억은 클라우드로 옮겨짐)에 들어가고 준비 판정을 막지 않는다. 섞인 프로젝트는 사람 파일만 이름(5개 + 외 N개)으로
  말한다. 증명 못 한 앱 파일은 「직접 고친 내용이 있을 수 있는 AgentsToZ 설정 파일」로 이름을 댄다. 장기기억 백업이 최신이 아니거나 확인 못
  하면 그 줄이 남는다. 경로 목록이 없거나(옛 사이드카) 잘렸거나 비었으면 예전 셈 규칙 그대로다 — 숨기지 않는다.
- 실측(이 Mac의 git 61개, `git status`만 읽음): 증명 대상 경로 604개 중 4개만 증명 실패(블록 밖을 사람이 고친 CLAUDE.md·AGENTS.md 3개, 다른
  줄이 든 `.agentstoz/.gitignore` 1개), 9개 프로젝트가 조용한 묶음으로 간다. 나머지는 실제 사람 파일이 있다(`.DS_Store`도 사람 것으로 센다).
- ⚠️ 통합 전제: 스캔(`deviceBackupScan.ts`)의 `changedPaths`·바이트 증명과 장기기억 줄의 `portIds`(`deviceReturnMemories.ts`)는 Lane M 통합
  요청이다. 그 전에는 화면이 예전 셈 규칙 그대로다.
- **소유자 확인 문구(P1-8).** `OwnerAuthBridge.m`의 `agentstoz_owner_authenticate`는 `LAPolicyDeviceOwnerAuthentication` — Touch ID·Apple
  Watch·Mac 암호를 모두 받는다. 그것을 부르는 자리 쓰기(`community_seat_write.rs`)·인증키 파일(`device_key_backup.rs`)과 그 화면의 글은
  「Mac의 AgentsToZ 앱에서 Touch ID나 Mac 암호로 확인」이다(취소·시간 초과도 「소유자 확인(Touch ID·Mac 암호)」). 화면 범위 넓히기
  (`screen_workroom_scope.rs`)·결재 휴대폰 등록(`cross_device_approver.rs`)은 `agentstoz_owner_authenticate_biometric`(생체·Watch만, 암호 없음)이라
  「Touch ID」 글을 그대로 둔다. 테스트가 정책과 글을 함께 대조한다.
- **안전한 복원 순서(P0-2/E17).** 장기기억 가져오기의 클론은 묻지 않는다(`api-server.ts` `clone`: `GIT_TERMINAL_PROMPT=0`) — GitHub 로그인
  전에 비공개 저장소를 받으면 「GitHub 접근 권한·연결을 확인한 뒤 …」로 멈춘다. 「새 기기 복원」은 ① 인증키 파일 ② GitHub 로그인 확인
  (「앱 설정 → 계정 → 서비스 계정」, 「git push도 이 전환을 따르게」) ③ 장기기억 가져오기(그 오류의 뜻과 할 일을 적은 힌트) ④ 이식 ⑤ 나머지
  다시 로그인 ⑥ 자리 순서다. 반납 점검 끝 상자의 「새 기기에서 직접 할 일」도 같은 순서다. `onOpenGithubSignIn`(선택)을 주면 GitHub 단계에
  버튼이 생긴다.
- **`initialTab`(Contract 2).** `DeviceBackupPanel`은 `initialTab?: DeviceBackupPanelTab`(기본 `return`)을 받는다 — 허브의 「이 컴퓨터를 새
  컴퓨터로 옮기기」는 `return`, 「쓰던 컴퓨터에서 옮겨오기」는 `restore`. 닫힌 이식 관문의 `transplant`나 모르는 값은 `return`으로 연다
  (`deviceBackupOpenTab`). 값이 바뀌면 그 탭으로 옮긴다.

**함정.**
- `tests/browser-keychain-view.test.ts`는 `browser_keychain.rs`의 `#[tauri::command]` 1개, 네이티브 `SavedSites(` 2회를 지킨다 —
  로그인 수 명령은 `device_return_check.rs`에, 네이티브 셈 함수는 `SavedSites`를 부르지 않게 두었다.
- `VoiceCredentials`는 음성 세션과 키 백업이 **한 인스턴스**(`sharedVoiceCredentials()`)를 쓴다 — 둘로 만들면 캐시가 갈린다.
- spawn_blocking 실패는 「보내지 못함」(NotSent)으로 감싼다 — 그렇지 않으면 화면이 「결과 모름」으로 오해한다.

**주인 결정이 남은 것.** 브라우저 로그인을 이후 파일 버전에 넣을지·프로필별 keychain 구조(속성에 프로필을 둘지), `agentstoz-api`
keychain 항목의 용도(행은 「결정 필요」 — S4부터 체크로 넘길 수 있다, D-3), Vercel·Supabase·Google CLI 토큰도 옮길지, Windows Hello 동등성.

## 비밀번호 파일로 GitHub 기기 백업·복원

「기기·동기화 → 암호화 백업·복원 → 백업하기 → GitHub 백업 시작」은 등록된 Git 프로젝트를 확인한다. GitHub 원격이 있으면 현재 연결된 저장소와 계정을 사용한다. GitHub 저장소가 없는 프로젝트는 화면에서 자동 생성을 선택했을 때만 프로젝트별 비공개 백업 저장소를 만든다. 생성 확인은 저장소 이름과 생성 표식, 저장소 ID 및 비공개 상태를 대조한다. 앱이 만든 저장소는 완료 기록에 표시한다. 기존 Git origin 및 브랜치에 쓰지 않는다.

이 경로는 프로젝트의 원격 Git ref를 대상으로 하는 이전 방식과 별도다. GitHub에는 게시하지 않는 릴리스 초안에 암호화된 Git pack과 완료 기록을 저장한다. 완료 기록을 마지막에 올리고 업로드의 크기와 SHA-256을 확인한다. 이전 시점의 객체를 뺀 Git pack을 추가하고, 변경 데이터가 없으면 새 시점의 기록만 올린다. 커밋·브랜치와 일반 Git 작업 폴더의 staged/unstaged 변경을 담는다. 안전 검사로 제외된 비밀 파일, LFS 실데이터, 서브모듈 작업, 저장소가 없거나 읽을 수 없는 폴더는 결과에서 확인한다.

복원 파일은 GitHub 접근 토큰을 담지 않는다. 비밀번호로 보호된 재사용 키와 저장소 목록을 담으므로, 새 저장소가 추가되면 파일을 다시 저장한다. 새 컴퓨터에서 저장소에 접근할 수 있는 GitHub 계정으로 한 번 로그인한 뒤 같은 파일과 비밀번호로 시점을 고른다. 암호화된 완료 기록과 Git 객체를 확인하고 새 폴더에 복원한다. 기존 프로젝트 폴더는 쓰지 않는다. 마치지 못한 백업에 완료 기록은 없으며 복원 목록에 나타나지 않는다.

암호화 백업은 GitHub 릴리스에 나뉜 pack으로 저장하므로 파일당 128MiB, 작업 폴더 변경 합계 3GiB를 검사한다. 텍스트 검사 한도는 1GiB이며, 기존 검사에서 바이너리로 분류하는 객체도 최대 6GiB의 읽기 예산에 포함한다. 값이 없는 `undefined`, 명시적인 `env(NAME)` 참조, 서비스 역할 목록을 조회하는 고정 구문을 실제 비밀 대입과 구분한다. 다른 키 형식과 의심되는 대입은 계속 차단한다. 숨은 Git ref 방식의 한도와 검사는 그대로 적용한다.

작업 중 변경에서만 비밀 값이 의심되면, 해당 작업 스냅샷을 완전히 빼고 커밋 이력을 다시 검사한다. 커밋 검사를 통과한 경우에만 새 시점을 저장하며, 제외된 작업과 검토할 파일 경로를 백업 결과에 표시한다. 커밋 검사에서도 탐지되면 해당 프로젝트를 전송하지 않는다.


## GitHub 커밋 동기화

「앱 설정 → 기기·동기화 → GitHub 커밋 동기화」에서 프로젝트별 브랜치와 원격을 확인하고 푸시할 프로젝트를 고른다. 미커밋 파일 개수와 제외 여부를 푸시 전에 표시한다. 작업 중 파일만 있고 현재 브랜치에 커밋된 파일이 없는 프로젝트는 건너뛴다. 비공개 저장소가 새로 생긴 경우 결과 목록에 표시한다.

동기화는 프로젝트에 연결된 계정과 검토한 현재 브랜치의 커밋만 일반 Git push로 전송한다. GitHub 원격이 없으면 선택한 프로젝트에 한해 비공개 저장소를 만들고 앱에 연결한다. 로컬 원격도 있으면 그 주소를 유지한다. 이력이 갈라졌거나 추적 브랜치가 없어졌으면 프로젝트별 결과에 표시한다. 실제 푸시 후 GitHub 브랜치의 커밋을 다시 읽고 일치할 때 완료로 표시한다. 날짜별 복원 지점과 미커밋 작업은 별도의 「암호화 백업·복원」에서 관리한다.

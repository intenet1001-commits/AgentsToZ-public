# Supabase 동기화 · 기기별 격리 · RLS

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 「기기·동기화」 허브와 한 줄 흐름 (2026-12-18, Phase A)

사람은 큰 버튼을 누르거나 브라우저에서 한 번 로그인할 뿐이고 나머지는 앱이 진행 상황을 보이며 한다(계획
`docs/plans/device-sync-migration-2026-12-18/PLAN.md` §4, 실행 원장 `EXECUTION.md`).

- **자리**: 앱 설정 → 「기기·동기화」(섹션 id `data`, 루트 testid `app-data-connection`은 그대로). 옛 「데이터 동기화」 버튼
  (설치 마법사 `infrastructure`)은 닫힌 「고급」 안의 「설치·연결 현황판」이 됐고, 「직접 설정」(마법사 `choose`)·「개인 웹 포털」
  (마법사 `portal`)이 함께 있다. 화면 `src/DeviceSyncHub.tsx`, 상태→버튼 표 `src/deviceSyncHubState.ts`(순수 · 단위 테스트
  `tests/device-sync-hub.test.tsx`).
- **상태 줄은 로컬 읽기만**: 이 컴퓨터의 `portal.json`(데스크톱 앱 `load_portal`, 로컬 웹 `/api/portal` — 배포 웹 설정에는 「일반」만 있어 허브가 없다)과,
  Mac 앱이면 자동 준비 기록 `cloud-status`(헬프데스크 경로 — 사이드카의 파일 읽기). **허브를 열어도 Supabase에 묻지 않는다.**
  주소와 공개 키가 둘 다 있고 기기 등록이 끝났으면 「동기화 켜짐 · 이 컴퓨터: 이름」, 읽지 못하면 추정하지 않고
  「확인하지 못했어요 + 다시 확인」. 성능 표지 `atz.sync-hub.open` → `atz.sync-hub.ready`, 측정 `atz.sync-hub.open-to-ready`.
- **버튼**: 안 켜짐 — 「동기화 시작」(+ Mac 앱은 「쓰던 컴퓨터에서 옮겨오기」 = 기기 백업·이식 `initialTab: 'restore'`) ·
  켜짐 — 「다른 컴퓨터 추가」(안내 카드) · 「이 컴퓨터를 새 컴퓨터로 옮기기」(`'return'`) · 멈춘 준비 — 「중단된 연결 이어가기」만.
  Windows·웹의 「동기화 시작」은 지금 설치 마법사 `choose`를 연다(같은 흐름은 Phase C).
- **한 흐름(Mac 앱 `src/DeviceSyncStart.tsx`)**: ① Supabase 로그인(`PlatformCliSettings` purpose `app-sync-account` — 헬프데스크
  서비스 계정과 같은 준비 확인 `serviceAccountReady`) ② 로그인된 계정이 생기면 저절로 `cloud-discover`(읽기 전용) → 쓰던 저장소가
  있으면 「이 저장소에 연결」(`cloud-join`, consent·새 requestId·결정한 revision), 쉬는 저장소는 Supabase에서 다시 켜기 안내,
  구조가 다르거나 못 읽으면 고급 안내, 없으면 「무료 저장소 만들기」(기존 `cloud-start`, 서울 `ap-northeast-2`).
  이름이 `AgentsToZ-<16자리>`가 아닌 프로젝트가 쉬는 중이거나 답하지 않거나 확인 한도(20개)를 넘으면 답의 `unchecked`에 이름이 남는다 — 화면은 「저장소가
  없어요」라고 하지 않고 그 이름을 보이며 「다시 찾기」를 준다(옛 손수 만든 저장소를 두고 새로 만드는 일을 막는다). 탐색은 프로젝트마다 DB를
  읽으므로 `cloud-discover`만 네이티브 55초·화면 60초를 기다린다(`aiTerminalRequestPolicy.ts`, `lib.rs` `agent_runtime_response_timeout`). **있는 저장소가 늘 새로
  만들기보다 먼저다** — 두 번째 컴퓨터가 같은 계정으로 로그인하면 따로 떨어진 저장소가 생기지 않는다. 진행은 2초마다 `cloud-status`
  (창이 가려지면 건너뜀), 멈춘 준비는 「같은 준비 이어가기」(`cloud-continue`)·「처음부터 다시」(`cloud-reset`, 확인 뒤).
  이 탐색·연결·초기화 화면은 `OnboardingCloudPanel` 안에 있어 헬프데스크 서비스 계정 경로도 같은 것을 쓴다.
- ⚠️ **연결 직후 자동 업로드**: 자동 업로드 관문(`autopushReady`)은 시작 로드의 필수 Pull 뒤에만 열린다. 예전에는 실행 중에 연결을 마쳐도
  (헬프데스크 `onCloudConnected`) 자격만 새로 읽어 **앱을 다시 열 때까지 올리지 않았다**. 이제 헬프데스크와 허브가 같은
  `handleCloudConnected`(App.tsx)를 부른다 — `portal.json`을 다시 읽고, 관문이 닫혔거나 다른 저장소에 묶였으면 `startupPullRun`을
  올려 같은 시작 로드(필수 Pull 포함)를 다시 돈다. 올리는 중인 업로드는 자기 관문을 지킨다. 설정을 닫은 채 끝난 준비는 허브를 다시
  열 때 한 번 알린다(`DEVICE_SYNC_ANNOUNCED_JOB_KEY`, 준비 id마다 한 번).
- 첫 실행에서 시작 로드가 끝나기 전(사이드카 대기 + 필수 Pull, 최대 약 10초)에는 사이드바가 「프로젝트 없음」 대신 「불러오는 중」을 보인다.

## Supabase 동기화
- **프로젝트 관리 탭**: `portmgr_ports` 테이블에 Push(upsert) / Pull(복원)
- **포털 탭**: `portmgr_portal_items` + `portmgr_portal_categories` 테이블에 Push / Pull
- Supabase URL + anon key는 `portal.json`에 저장 — 두 탭이 공유
  - ⚠️ **개발 페이지(vite + 이 Mac의 3001)는 빌드에 박힌 `.env`의 `VITE_SUPABASE_*`를 이 Mac의 `portal.json`에 쓰지 않는다**(2026-11-23).
    북마크 페이지가 그 값을 우선해 저장하면서 `portal.json`이 `.env`의 옛 프로젝트(`fvkmkq`)로 바뀌었고, 서비스 키는 그대로라 서버 호출이 전부
    「Invalid API key」로 실패해 이 Mac이 커뮤니티에서 약 2시간 반 사라졌다(10-18에도 같은 모양). 앱 빌드에는 `.env`가 없어 이 경로가 없다.
    `keepMacSupabaseProject`(`src/portalMacSupabaseProject.ts`): 이 Mac에 이미 프로젝트가 있으면 빌드 값만 실린 저장은 저장된 URL·키를 지킨다.
    사람이 입력한 다른 URL과 아직 프로젝트가 없는 Mac은 예전대로 저장한다. 증상(커뮤니티 `AGENT_DIALOGUE_REMOTE_FAILED`)을 보면 `portal.json`의
    `supabaseUrl`과 서비스 키의 프로젝트가 같은지부터 본다. 복구는 `/api/portal`로 URL·publishable 키만 되돌린다(서비스 키는 건드리지 않는다).
  - ⚠️ **설정 폼 말고는 어떤 저장도 이 Mac의 Supabase 프로젝트를 바꾸지 않는다**(같은 날 두 번째, 18:09 → 22:56). v3054의 앱 안 북마크
    화면이 18:03, portal.json이 아직 옛 프로젝트일 때 열렸다. 18:09에 파일을 되돌렸지만 그 화면의 다음 저장(Push·동기화·복원)이 열 때 읽은 옛
    주소·키를 다시 썼고, 그 뒤 버전들은 디스크에서 그것을 읽어 23:29까지 커뮤니티가 끊겼다. 앱 빌드에는 `.env`가 없어 위 빌드 값 방어가
    닿지 않았다. `keepStoredSupabaseProject`: 앱(`save_portal`)과 로컬 API 저장 모두 디스크의 URL·키를 지키고, 설정 폼에서 **사람이 주소나
    키 칸에 입력했을 때만**(`supabaseEdited`) 바꾼다. 아직 프로젝트가 없는 Mac은 화면 값을 받는다. 배포 웹은 예전대로다.
    **portal.json을 손으로 되돌렸으면, 그 전에 열린 앱 화면이 있는지 본다** — 이 수정이 없는 버전에서는 앱을 다시 열어야 옛 값이 화면에서 사라진다.
- `portal.json`에 `deviceId` (UUID) + **`deviceName`** (사람이 읽을 수 있는 기기명) 함께 저장
- Push: `upsert(rows, { onConflict: 'id' })` — 멱등 동작
- Pull: `device_id` 기준 필터링 (기기별 데이터), `'__shared__'` sentinel로 공유 데이터 병합
- **다른 기기 데이터 가져오기**: 설정 → 고급 설정 → 기기 조회 → 기기 선택 → "저장 후 동기화" 클릭 시 해당 기기 데이터 Pull
  - 다른 기기 선택 상태에서 "저장 후 동기화" = Pull (내 기기일 때는 Push)
  - Pull 후 React 상태 즉시 반영 (`setData` 호출) — 이후 Push도 정상 동작
- **기기 간 포트 격리**: `sourceDeviceId` 필드로 타 기기 포트가 내 device_id로 덮어쓰이는 것 방지
  - Push 시 `sourceDeviceId`가 내 UUID인 포트만 upsert (타 기기 포트 제외)
- 테이블 스키마 (DDL):
  - `portmgr_ports` (id, **device_id**, name, port, command_path, folder_path, terminal_command, deploy_url, github_url, **favorite**, memo, memo_updated_at, device_name, **category**, **description**) — device_id/favorite 필수. category/description은 웹 포털(`portal-main.tsx`) CRUD가 씀
  - `portmgr_workspace_roots` (id, device_id, name, path) — 프로젝트 관리 탭 Push/Pull
  - `portmgr_portal_items` (id, device_id, name, type, url, path, category, description, pinned, visit_count, last_visited, created_at)
  - `portmgr_portal_categories` (id, device_id, name, color, order)
  - `portmgr_devices` (id, name, last_push_at, **handoff_note**, **handoff_updated_at**) — 핸드오프 메모 (기기 간 인수인계용, nullable).
    `last_push_at`은 휴대폰 프로젝트·폴더 탭이 그 기기 현황의 날짜로 쓴다 — 수동 Push와 자동 업로드 모두 행을 쓴 뒤 `stampPortalDeviceLastPush`로 찍는다
    (2026-11-10 전에는 자동 업로드가 찍지 않아 두 달 묵은 날짜가 떴다 — [remote-control](remote-control.md) 「iPhone QA 기록·신선도」).
  - `portmgr_push_snapshots` (id **DEFAULT gen_random_uuid()::text**, created_at, table_name, device_id, device_name, row_count, snapshot) — `src/pushHistory.ts`가 id를 명시 전달하며, DEFAULT는 누락 시 방어책
  - ⚠️ 설치 가이드에 노출되는 DDL 정본은 `src/schemaSql.ts` 한 곳뿐 — SetupWizard/PortalManager에 DDL을 다시 하드코딩하지 말 것 (프리픽스 없는 테이블 생성 → PGRST205)
  - `portmgr_project_memory_revisions` (id, memory_id, parent_revision_id, project_name, github_url, device_id, device_name, source_path, content, content_hash, created_at) — 프로젝트 로컬 장기기억의 Supabase 리비전 백업.
    리비전 한 행이 문서 전체 사본이라 보존은 서버 함수 `portmgr_prune_project_memory_revisions`
    (`src/projectMemoryRevisionRetentionSql.ts` = 마이그레이션 `20260925020000_…`)가 맡는다: 최신 30개 +
    90일은 하루 1개·그 전은 주 1개, 그리고 head·기기 동기 지점(`portmgr_project_memory_devices.revision_id`)·
    합병 참조·기기별 최신 행은 **절대 지우지 않는다.** push 성공 뒤 호출당 최대 200행만 지운다.
    예전 클라이언트는 기억 하나의 id를 전부 읽어 500개 초과분을 지웠다 — 문서 200KB면 기억 하나가
    ~100MB였다. 함수가 없는 DB에서는 옛 500개 상한을 **한 페이지(200행)씩만** 적용한다.
- **RLS·anon 회수는 이제 라이브 DB에 적용돼 있다 (2026-09-25 읽기 전용 실측).**
  anon key만으로 `portmgr_ports`·`portmgr_devices`·`portmgr_project_memory_revisions`·
  `portmgr_push_snapshots`를 SELECT하면 전부 **401 permission denied**로 거절됐다.
  기록으로 남기는 이전 상태: 2026-08-11 실측에서는 RLS가 저장소에만 있었고, anon key만으로
  `portmgr_ports` SELECT 200 / INSERT 201 / DELETE 204 가 통과했으며 나머지 6개 테이블도 전부
  읽혔다(당시 `portmgr_device_credentials`는 없었다 — PGRST205). anon key는 배포한 Vercel 포털의
  웹 번들에 실려 나가므로, 그 상태로 되돌아가면 키를 꺼낸 누구나 전체
  데이터를 읽고 지울 수 있다 — 그래서 아래 규칙을 지킨다. 새 테이블을 추가할 때도 같은 확인
  (anon SELECT가 401)을 다시 할 것. 이번 실측은 SELECT만 봤다(쓰기는 시도하지 않았다).
- **RLS: 모든 `portmgr_*` 테이블에서 켜져 있고, 끄지 말 것.** 정본은 `src/schemaSql.ts`의
  `rlsPolicySql()` + 마이그레이션 `supabase/migrations/20260804010000_enable_rls_authenticated_only.sql`
  — anon 권한을 전면 회수(`revoke all ... from anon`)하고 `authenticated` 역할에만 grant한다.
  anon key가 유출돼도 로그인(JWT) 없이는 아무것도 못 하게 하는 것이 목적이다.
  401/403/PGRST301 이 뜨면 **RLS를 끄지 말고** Google OAuth 세션(JWT)이 살아 있는지부터 확인하라.
- **`portmgr_screen_push_*` 표 4개와 함수 8개는 마이그레이션만 있고 어디에도 적용하지 않았다**(2026-10-25, AgentsToZ Screen 알림·원격 차단 —
  `docs/design/screen-control-2026-10-24/DESIGN.md` 「6) 알림·원격 차단」).
  - 정본은 `src/screenPushSql.ts`이고 `supabase/migrations/20261025010000_screen_push.sql`과 글자까지 같다(`tests/screen-push-sql.test.ts`가 본다).
  - 2026-11-01: 주간 사용량 알림(`weekly-usage`)이 속도 종류 `usage`를 더했다 — `portmgr_screen_push_requests.kind` check에 `'usage'`.
    파일이 아직 어디에도 적용되지 않았으므로 같은 마이그레이션 파일을 고쳤다. ⚠️ 표는 `create table if not exists`라, 고치기 전 파일로 이미 적용한 DB에
    다시 적용해도 check가 바뀌지 않는다 — 그런 DB는 `portmgr_screen_push_requests_kind_check`를 지우고 새 목록으로 다시 만든다([문턱 알림 푸시](remote-control.md)).
  - 다른 `portmgr_*`와 달리 **authenticated에도 아무것도 grant하지 않는다.** Supabase 함수 `screen-push`만 서비스 키로 쓰고, 앱·포털은 이 표를 읽지 않는다.
    RLS는 켜져 있고 정책이 없다(서비스 키 말고는 전부 거절). 함수는 security definer + `search_path` 고정 + 첫 줄의 `auth.role()` 확인이고, execute는 service_role에만 준다.
  - `PORTMGR_TABLES`(`src/schemaSql.ts`)에 넣지 않았다. 넣으면 마이그레이션을 적용하지 않은 DB에서 온보딩 클라우드 확인
    (`onboardingCloudEffects.ts`)이 「데이터 구조와 보안 정책을 확인하세요.」로 실패한다. 적용한 뒤에 함께 넣을지 정한다.
  - 설치 SQL(`MIGRATION_SQL`)에도 없다. 게시자 한 곳이 운영하는 중계(게시자의 APNs 키·빌드에 넣는 주소)라 직접 Supabase를 쓰는
    설치가 쓸 일이 없기 때문이다. 그래서 「마이그레이션이 만든 것은 설치 SQL에도 있다」 검사(`tests/voc-transit-storage-sql.test.ts`)의
    `NOT_APP_SCHEMA`에 이 12개 이름만 예외로 적었다. 새 이름을 더하면 그 검사가 다시 잡는다.
  - 적용은 사람이 한다(DESIGN 「사람이 할 일」 5). 적용 뒤에는 위 규칙대로 anon key SELECT가 거절되는지 확인한다.
    같은 프로젝트의 `_prisma_migrations`·`"Item"`(RLS 꺼짐)을 선례로 삼지 않았다.
- **온보딩 전용 저장소의 「결과 모름」 복구는 `created_at`을 보지 않는다(2026-11-10 실측).** `POST /v1/projects`가 미리 만들어 둔 풀에서
  프로젝트를 내줬다 — `created_at`이 요청보다 69분 앞섰고 응답부터 `ACTIVE_HEALTHY`였다. 예전 `find()`의 `created_at >= job.createdAt-60s`가
  그 프로젝트를 걸러 job이 「생성 결과를 확정하지 못했습니다」로 멈췄다. 지금은 `OnboardingCloudHost`가 생성 요청 **직전에** 계정의 프로젝트 ref 목록
  (`priorRefs`)을 기록 파일에 쓰고, `find()`는 그 목록에 없던 ref 중 생성한 이름(`AgentsToZ-<16hex>`)·조직이 정확히 같은 하나만 채택한다.
  목록이 없는 기록은 채택하지 않는다(전에 있던 프로젝트가 아님을 증명할 수 없다). 목록 읽기가 실패하면 요청을 보내지 않았으므로 같은 준비가
  한 번 더 생성할 수 있다(`createRejected`). ⚠️ 시간 창으로 되돌리지 말 것. 같은 실측: `/database/query`는 201, Auth admin 사용자 생성은 200(중복은
  422 `email_exists`), 60초·시간당 메일 한도는 둘 다 429이고 msg만 다르다, `PATCH config/auth` 응답은 5개 필드가 null이라 쓴 뒤 GET으로 다시 읽는다,
  기본 메일러의 무료 프로젝트는 메일 템플릿 PATCH가 400이다(Magic Link에 `{{ .Token }}`을 넣으려면 별도 SMTP가 필요하다).
- **로컬 웹(source dev) 프록시는 같은 origin GET을 `Origin` 없이 받는다.** 브라우저는 same-origin GET에
  `Origin`을 붙이지 않으므로 `/api/supabase-proxy` 게이트는 `localWebRequestOrigin`
  (`src/localWebRequestOrigin.ts`)으로, 페이지가 위조할 수 없는 `Sec-Fetch-Site: same-origin` + Referer에서
  페이지 origin을 되찾는다. 이것이 빠져 있던 동안 localhost:9000의 Supabase 읽기가 전부
  `DESKTOP_SUPABASE_PROXY_DENIED` 403 → 「자동 업로드 중단 · Supabase 인증과 접근 권한을 확인해 주세요」로
  보였다(2026-09-11 실측). 번들 사이드카는 여전히 loopback 웹을 전부 거절한다 — 풀지 말 것.

### 기기별 격리 정책 (Per-device isolation)

| 테이블 / 조건 | 격리 단위 | device_id 값 |
|---|---|---|
| `portmgr_ports` (폴더 전용 항목 포함 — port 필드 없음) | 기기별 | 해당 기기 UUID |
| `portmgr_portal_items` where `type = 'web'` (URL 북마크) | 공유 (전 기기) | `'__shared__'` |
| `portmgr_portal_items` where `type = 'folder'` | **Deprecated** — 앱 부팅 시 1회 자동 `portmgr_ports` 테이블로 이전 (기기별 localStorage 마커 `folder-portal-migrated-v1`). 신규 push 차단됨. | — |
| `portmgr_portal_categories` | 공유 (전 기기) | `'__shared__'` |

- Pull 시 `device_id = <내 UUID>` AND `device_id = '__shared__'` 두 결과를 합산
- Push 시 공유 항목은 `device_id = '__shared__'`로 upsert
- 북마크 탭은 URL 전용 UI. 폴더 즐겨찾기는 "프로젝트·폴더" 탭에서 `port` 없는 `PortInfo` 로 관리.

### Supabase 테이블 이름 변경 SQL (portmgr_ 프리픽스 적용)

```sql
-- 기존 테이블 → portmgr_ 프리픽스로 이름 변경
ALTER TABLE ports             RENAME TO portmgr_ports;
ALTER TABLE workspace_roots   RENAME TO portmgr_workspace_roots;
ALTER TABLE portal_items      RENAME TO portmgr_portal_items;
ALTER TABLE portal_categories RENAME TO portmgr_portal_categories;
ALTER TABLE devices           RENAME TO portmgr_devices;
ALTER TABLE push_snapshots    RENAME TO portmgr_push_snapshots;

-- 인덱스도 재생성 (이름 변경 후)
DROP INDEX IF EXISTS idx_ports_device_id;
CREATE INDEX IF NOT EXISTS idx_portmgr_ports_device_id ON portmgr_ports(device_id);
```

### 기존 Supabase 초기 설정 SQL (신규 설치 시)

```sql
-- portmgr_ports 테이블에 device_id 컬럼 추가
ALTER TABLE portmgr_ports ADD COLUMN device_id text;
UPDATE portmgr_ports SET device_id = '<YOUR_DEVICE_UUID>' WHERE device_id IS NULL;

-- portmgr_portal_items 공유 항목 sentinel 값 설정
UPDATE portmgr_portal_items SET device_id = '__shared__' WHERE type != 'folder';

-- portmgr_portal_categories 공유 sentinel 값 설정
UPDATE portmgr_portal_categories SET device_id = '__shared__';

-- 인덱스 추가 (성능)
CREATE INDEX IF NOT EXISTS idx_portmgr_ports_device_id ON portmgr_ports(device_id);

-- 핸드오프 메모 (기기 간 인수인계 노트) — portmgr_devices에 컬럼 추가
ALTER TABLE portmgr_devices ADD COLUMN IF NOT EXISTS handoff_note text;
ALTER TABLE portmgr_devices ADD COLUMN IF NOT EXISTS handoff_updated_at timestamptz;
```

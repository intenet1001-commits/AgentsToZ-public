# ego lite · Aside 브라우저 REA 분석과 아젠투지브라우저 비교 (2026-11-20)

사람의 요청(2026-11-20): 아젠투지브라우저에 ① 북마크 페이지와 연동한 「북마크에 추가」, ② 크롬 프로필을 그대로
연동해 쓰기, ③ 크롬 프로필과 연동되는 스페이스. 그리고 「에고라이트·Aside를 rea 스킬로 제대로 분석하고 벤치마크했는지
의심스럽다 — 둘 다 능가하면서 쓰기 쉬운 브라우저가 목적」.

**이전 분석이 무엇이었나.** `docs/research/ego-aside-ecosystem-2026-10-23.md`는 REA를 쓰지 않은 초안이었고(일부 오독),
`docs/browser-benchmark-2026-11-17/OBSERVATIONS.md`는 REA로 **목록만** 뽑고 ObjC/Swift 메타데이터에서 64 MiB 한도로 멈췄으며
Aside는 다루지 않았다. 이 문서가 두 앱을 기능 단위로 처음 실제 분석한 결과다.

**방법.** REA CLI 6.4.0(내장 네이티브 연산; Ghidra/Hopper/IDA 없음). 둘 다 읽기 전용: 앱·데이터를 고치거나 실행하지 않았고,
SQLite는 사본에서 스키마·개수만 읽었으며, 원본(크롬)과의 겹침은 해시끼리만 비교했다. 쿠키·비밀번호·URL·제목·이메일 값은
읽거나 적지 않았다. **[검증]** = REA 출력·디스크 데이터·바이너리/번들 원문으로 확인, **[추정]** = 그 증거에서 끌어낸 해석.

REA가 막힌 곳(두 앱 공통): `rea search`·`trace`·`decompile`은 디컴파일 엔진이 필요해 `provider_unavailable` →
`strings -a`+grep으로 대신했다. `inspect-artifact`는 `.pak`을 못 읽어 직접 짠 pak v5 디코더로 리소스를 풀었다.
`observe-native-ui`는 열린 탭 제목이 찍히므로 돌리지 않았다. 대형 프레임워크(ego 258 MiB, Aside 244 MiB)의
메타데이터 검사는 64 MiB 한도로 건너뛰었다.

## 1. 크롬 프로필 가져오기

| | ego lite 0.6.3.17 | Aside 1.0.1116.2 |
|---|---|---|
| 방식 | **한 번 복사** [검증]. 재동기화·증분 코드 없음. 다시 가져오면 「X (Chrome)」 프로필이 새로 생김. `--clear-existing-profiles`면 Default 포함 전부 삭제 | **한 번 복사** [검증]. 같은 프로필 전체 재가져오기는 거절(「already been imported」), 종류만 골라 다시 하는 것은 기록 안 됨 |
| 단위 | 원본 프로필 하나 = ego 프로필 하나. **데이터 종류는 못 고름** | 원본 프로필마다 새 프로필(기본) 또는 현재 프로필로. 종류(`dataKinds`) 선택 가능 |
| 옮기는 것 | 북마크·쿠키·비밀번호·기록(+임베딩)·Web Data·열린 탭·확장(MV2 제외)·Preferences | 북마크·기록(90일, URL당 1건)·비밀번호·쿠키·탭·주소·결제·확장(Web Store만 재설치). 「not a full browser clone」을 UI가 밝힘 |
| 암호화 | 키체인 「Chrome Safe Storage」를 읽어 복호화 → ego 자기 키(「ego safe storage」)로 **재암호화** [검증: 쿠키·비밀번호 암호문이 원본과 하나도 같지 않음] | 같은 방식. 「Aside Safe Storage」로 재암호화 [검증] |
| 원본 브라우저 | 가져오는 동안 **크롬을 끄고** `--restore-last-session`으로 다시 띄움 [검증] | 단일 프로필 경로는 원본을 닫으라고 요구할 수 있음. 기본 경로는 잠금 없이 사본을 두 번 읽어 확인 |
| 허가 | 앱 데이터 접근(TCC)·키체인 묻기·경우에 따라 관리자 | 키체인·TCC(Files & Folders) 여러 번 |
| 출처 기록 | `Local State › profile.info_cache.<dir>`에 `ego_import_source_browser/profile_dir/profile_identity`. identity = 원본 `Preferences › profile.creation_time` [검증] | `chrome.storage.local["aside.browser-import.completed.v1"]`에 `${sourceId}:${profileId}` |
| 그 뒤 | 원본과 **영영 갈라짐**: 크롬에서 고친 북마크는 안 오고, ego에서 본 기록은 크롬으로 안 감 [검증: 파일 시각] | 같음. 북마크 GUID를 새로 만들어 다시 맞출 키도 없음 |

**둘의 공통 약점** — 아젠투지가 넘을 자리:
1. 한 번 복사라서 시간이 지나면 크롬과 어긋난다. 다시 하면 중복(ego) 또는 거절(Aside).
2. 크롬을 강제로 끄거나(ego) 닫으라고 한다(Aside).
3. 허가 창이 여러 번, 실패 코드가 150개 이상(ego). 버린 데이터가 한 줄로 뭉개진다(ego `success_discarded_*` 30종).
4. Aside는 북마크를 「Imported from Chrome › Bookmarks Bar」 두 단계 아래에 묻고, 기록을 90일·URL당 1건으로 줄인다.

## 2. 스페이스

| | ego lite | Aside |
|---|---|---|
| 엔터티 | 있음. 만들 때 프로필 하나를 고르고 **바꿀 수 없음** [검증: SDK 「A profileId applies only when creating a space」] | **없음** [검증: `state.db` 스키마]. 색·아이콘 붙은 프로필이 그 역할 [추정: 클래스 이름뿐] |
| 격리 | 같은 프로필의 스페이스끼리 **쿠키·캐시 공유** [검증: 번들 문서]. 에이전트가 그 프로필 전체를 로그아웃시킬 수 있다고 ego 문서가 경고 | 세션 하나 = 프로필 하나(`browser_binding`). 묶인 프로필이 없으면 작업 거절 |
| 개요 화면 | mainland(격자) · island(카드: 썸네일·이름·프로필) · shelf(관리자). 종류: user / task(에이전트) / pinned | 세로 사이드바에 세션 목록(기본 3개만) |
| 「사람 차례」 | 소유 상태 `agent` / `agentDelegatedToUser` / `user`. 에이전트가 `handOff()`를 불러야 「Need your action」 [검증: SDK, 배지 연결은 추정]. OS·휴대폰 알림 경로는 못 찾음 | `awaiting-approval`(사이드바에서 바로 승인/거절)·`awaiting-answer`·`finished-unread`. 세션이 앞에 보이거나 브리지가 끊기면 알림 생략 |
| 저장 | `Local State › ego.space_session_snapshots` — 앱 종료 때 찍는 스냅샷으로 보임(실행 중엔 비어 있음) → 비정상 종료 시 배치가 사라질 위험 [추정] | `~/.aside/u/<id>/state.db` (sessions·session_tabs·projects·routines) |
| 전환 | 스페이스 관리자 ⌥S 등, ⌘/⌥/⌃로 시작하는 사용자 지정 | 핀·이름 바꾸기·프로젝트로 옮기기·모두 읽음 |

## 3. 북마크

둘 다 **Chromium 기본 북마크 그대로**다 [검증]. ego는 `EgoBookmarkBarView`·「Library」(북마크에서 자동 저장하는 별도 기능)를,
Aside는 세로 사이드바 안 북마크 목록과 북마크·기록·확장 통합 검색을 더했다. 크롬과의 동기화는 둘 다 없다.
`EncryptedBookmarks2`·`BookmarkMergedSurfaceOrdering`은 업스트림 Chromium 파일이다(크롬 프로필에도 있음).

## 4. 그 밖에 본 것 (동의 없는 부작용)

- ego CLI: `~/.codex/rules/default.rules`, `~/.agents/skills`, `/usr/local/bin` 관리자 링크에 쓴다.
- Aside 첫 실행: `~/.claude/skills`·`~/.agents/skills`·`~/.hermes/skills`에 「Aside를 다른 브라우저 도구보다 먼저 쓰라」는
  스킬을 설치, `~/.local/bin/aside` 링크, Node·Python 런타임 내려받기, 기본 권한 규칙 `allow`, LaunchAgents 3개.
  데몬(`127.0.0.1:21421`)이 `~/.codex`·`~/.claude/projects`를 훑는다.

## 5. 아젠투지브라우저가 이미 가진 것과 할 일

이미 있는 것(현행 코드): CEF 156, 프로필 키마다 RequestContext(`workroom-browser/<profileKey>/`), 세션 4·탭 6·작업공간 8 한도,
한 세션에 프로필 하나, DevTools는 상속 소켓 + 14개 명령 허용 목록(TCP 디버그 포트 없음), 워크룸·휴대폰과 이어진 사람/AI 소유권.

| 기능 | ego·Aside 수준 | 아젠투지가 넘을 방법 |
|---|---|---|
| 북마크에 추가 | Chromium 별표(⌘D). 북마크는 브라우저 안에만 | **이번 작업**: 주소창 별표·메뉴·⌘D가 앱의 「북마크」 페이지(portal.json)에 바로 넣는다. 같은 잠금·같은 쓰기 경로, 이미 있으면 그 항목을 알려 주고, 북마크 페이지가 열려 있어도 서로 지우지 않는다(본 적 없는 항목 보존). 북마크는 휴대폰 포털·다른 기기와 공유되는 기존 경로를 그대로 탄다 |
| 크롬 프로필 | 한 번 복사 + 재암호화, 크롬 종료 | **사람 결정 필요(아래)**. 넘을 길: 크롬을 끄지 않는 스냅샷 읽기, 종류별 선택, 다시 가져오기를 멱등하게(출처 identity로 같은 프로필을 갱신), 버린 항목 목록 |
| 스페이스 | 프로필에 고정·같은 프로필끼리 쿠키 공유·종료 스냅샷 | 스페이스마다 프로필 키(이미 RequestContext 단위로 격리 가능), 상태를 쓸 때마다 저장(write-ahead), 「사람 차례」를 워크룸·휴대폰 알림과 한 대기열로, 돌려주기 버튼 |

### 사람이 정할 것 — 크롬 프로필 「그대로」의 뜻

`docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md` §KC의 선택지 E(쿠키·비밀번호까지 가져오기)는 **AI 추천이었고
사람의 결정이 아니었다.** ego·Aside처럼 로그인까지 옮기려면 키체인 「Chrome Safe Storage」 키를 읽어야 하고, 그 키 하나로
그 Mac 사용자의 크롬 쿠키·비밀번호가 전부 풀린다. 읽는 주체는 서명된 본 앱이어야 하고(사이드카·AI 도구는 키를 쥐지 않는다),
키체인 「항상 허용」이 아니라 한 번 허용이어야 한다. 선택지:

- **가. 로그인 제외 가져오기** — 북마크·기록·열린 탭·이름/아바타만. 키체인 묻지 않음. 사이트에는 다시 로그인.
- **나. 로그인 포함 가져오기(ego·Aside 방식)** — 위 + 쿠키·비밀번호를 아젠투지 자기 키로 재암호화. 키체인 한 번 허용.
- **다. 크롬 프로필을 직접 쓰기** — 크롬이 켜져 있으면 프로필 잠금 때문에 불가능하고, 크롬 데이터를 손상시킬 수 있어 권하지 않는다.

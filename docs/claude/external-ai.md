# 외부 AI 서비스 스위치 (Tavily·Jev) — 공통 틀

외부 AI 서비스는 같은 스위치와 키 관리 기반을 사용한다. Tavily는 맥의 설정 화면과 로컬 MCP의 공개 웹 검색을 지원한다. Jev는 맥의 설정 화면과 워크룸의 자동 에포트 판단에 연결된다.

## Tavily 공개 웹 검색

「앱 설정 → 계정 → Tavily 웹 검색」에서 키를 추가하고 순서를 검토한다. 「연결 확인」은 고정된 사용량 API로 진행한다. 본인이 기능을 켠 경우에만 로컬 AgentsToZ MCP가 공개 단문을 검색할 수 있다. 한 번에 한 요청의 잔여 크레딧 확인과 기본 검색을 처리한다.

**키는 사람이 정한 순서대로 쓴다(2026-12-11, `src/external-ai/tavily.ts`).** 위에서부터 첫 「쓸 수 있는」 키를 고른다 — 앱 월 상한(기본 1,000 − 예비 10)에 닿았거나, `/usage`가 남은 양 ≤ 예비·432(소진)·433(종량제 한도)·401/403(거절)을 답했거나, 키체인에서 사라진 키는 표시만 하고 **검색어를 보내기 전에** 다음 키로 넘어간다. 소진 표시는 다음 UTC 1일(한국 오전 9시)까지이고, 그 뒤 첫 사용 때 `/usage`로 다시 확인한다. 넘어가지 않는 것: 429(속도 한도는 계정 공통 — 다른 키로 피하면 약관의 한도 우회), 네트워크·모르는 답(그 키가 다 썼다는 증거가 아님), 잠긴 키체인(모든 키에 같음), **이미 보낸 검색이 432로 거절된 경우**(다시 보내지 않고 다음 요청이 다음 키부터 시작). 모든 키가 소진이면 런타임 상태가 `all-keys-exhausted`가 되어 검색이 문 앞에서 `EXT_AI_CAP`으로 거절된다 — 런타임 판정도 같은 「비용 ≥ 상한 − 예비」 규칙을 쓴다. ⚠️ 예전 구현은 첫 키가 소진되면 `limited`만 돌려주고 2번 키를 끝내 쓰지 않았다(그 동작을 고정한 테스트까지 있었다). 카드에는 순서·초기화 시각·「사용 중」 키·건너뛰는 기한과 T1의 약관 문구(무료 계정 여러 개로 한도 넘기기 금지)를 적는다. Jev 키 카드도 T8대로 같은 「계정」 탭, Tavily 아래에 있다. 원격·자동 워크룸과 봇은 사용할 수 없다.

MCP의 `status`, `search`, `receipt`는 관리 화면과 분리한다. 검색에는 단일 요청 ID가 필요하다. 최대 하루 동안 호출 여부를 해시 기반 기록으로 확인하며, 최근 결과 16개는 실행 중인 프로세스의 메모리에만 둔다. 재시작이나 캐시 유실 뒤 같은 요청을 다시 전송하지 않는다. 기억 원문과 고객 자료는 로컬 조회에 사용한다. 외부에는 별도로 작성한 공개 검색어만 보내며 결과는 검토 전까지 참고 자료로 취급한다.

## Jev 라우팅

**앱 설정 → 계정 → Jev API 연결**에서 키를 저장하고 **연결 확인**을 한다. 고정 예시의 응답을 해석할 수 있어야 연결이 확인된다. **Jev 라우팅 켜기**는 macOS 소유자 인증을 거친다. 사이드카 재시작 후에는 **Jev 라우팅 다시 켜기**를 누른다. 저장된 전송 동의가 유효해도 실행 중인 서비스의 소유자 확인은 재시작 시 만료된다. 기존 키를 다시 등록할 필요는 없다.

**앱 설정 → 기능 허용**에서 여러 외부 서비스를 한 번에 선택해 본인 확인할 수 있다. 계정 탭은 입력 중인 내용을 보존하려고 다른 탭을 보는 동안에도 열린 상태를 유지한다. 따라서 계정으로 돌아올 때 두 서비스의 상태를 다시 읽는다. 각 카드와 통합 버튼은 확인창을 열기 직전에 로컬 상태를 다시 읽고 이미 켜진 항목을 제외한다. 선택 당시의 작업, 동의 버전, 키 목록 개정값, 끄기 세대가 달라졌거나 응답이 모호하면 확인을 요청하지 않고 다시 선택하도록 안내한다. 확인 전 탭을 떠나면 늦은 응답을 무시한다. 읽은 값은 본인 확인을 대체하지 않으며 서명된 요청의 인자를 바꾸지 않는다. 화면 검사는 `bun tests/authorization-status-ui.mjs`에서 가짜 로컬 상태와 인증 결과로 수행한다.

Jev는 로컬 워크룸과 데스크톱 앱의 자동 에포트에 연결된다. Codex, Claude, Hermes, Antigravity 워크룸은 같은 판정 함수를 호출하고 각 CLI가 지원하는 방식으로 선택을 적용한다. 데스크톱 앱의 로컬 MCP 요청은 발신 앱이 확인된 구현 단계에서 같은 함수를 쓰며 기존 컴퓨터 유즈 권한과 대화 결속을 거친다. 로컬 규칙에서 낮음이나 높음으로 분류된 요청, 추천·끄기, 고정 에포트, 재시작과 다른 기기가 보낸 일에는 로컬 정책을 쓴다.

TypeSafe의 Choice에 낮음·보통·높음·판단 보류를 고르도록 요청한다. 짧게 가린 요청만 전송하며 키워드나 패턴으로 비밀값을 탐지하면 로컬 규칙으로 진행한다. 식별할 수 없는 이름이나 사내 표현은 남을 수 있다. 응답의 선택지, 확률, 확신을 모두 확인한다. 최대 800ms를 기다리고, 늦거나 모호하거나 중간에 사용자가 끄면 로컬 판정을 쓴다. 자동으로 다시 묻지 않는다. 동시에 들어온 같은 가린 요청은 Jev 호출 한 번을 공유한다. 판정은 각 워크룸이나 데스크톱 대화의 권한을 다시 확인한 뒤 적용한다. 연결 정리가 늦어져도 800ms가 되면 각 호출자는 로컬 규칙으로 진행한다. 전송 예약과 사용량 기록은 실제 연결이 끝날 때 정리한다. 같은 가린 요청의 확정 판정은 켜진 상태가 이어질 때만 최대 2분 동안 재사용하며 메모리에 해시와 판정만 둔다. 앱이 정한 호출 상한은 없고 TypeSafe의 한도만 따른다(2026-12-19 사용자 결정 「속도가 중요」. 그 전의 일 240회·분 20회·동시 4회 상한과 같은 요청 16명 공유 상한은 일이 몰릴 때 Jev를 건너뛰게 했다). 429를 받으면 TypeSafe가 알려 준 시간만큼, 알려 주지 않으면 5초 동안 로컬 규칙을 쓴다. 응답이 없거나 끊긴 뒤의 5초 쉼은 남긴다. 이것이 없으면 Jev가 멈춘 동안 요청마다 최대 800ms를 기다린다. 감사 로그에는 소요 시간과 결과 종류 등 메타데이터만 남긴다.

새 워크룸은 Jev를 기다리는 동안 시작 대기열을 비운다. 결과를 받으면 새 대기 순서를 얻고 프로젝트·계정·세션 한도·설정을 다시 확인한다. 프로젝트 연결이나 시작 계정이 바뀌면 시작을 중단하고, Jev 설정이 바뀌면 로컬 판정으로 진행한다. 기존 제출 영수증과 요청 ID는 계속 사용한다.

열린 워크룸은 CLI의 모델·에포트를 조정하는 첫 키를 보내기 직전까지 Jev가 같은 상태로 켜져 있는지 확인한다. 그 전에 Jev를 끄면 같은 제출에 로컬 판정을 적용한다. 바로 다시 켜도 이 요청에는 로컬 판정을 쓴다. 네이티브 조정이 시작됐으면 원래 선택의 적용을 확인하거나 선택창을 닫는 절차를 마친다. Jev를 다시 호출하거나 원래 요청을 중복 제출하지 않는다.

데스크톱 앱은 직접 조작과 도우미 워크룸 모두 첫 선택창 조작 직전까지 Jev 상태를 확인한다. 이전 판정에 맞춰 준비한 조작이 있으면 입력 없이 화면을 다시 읽고 같은 작업 ID에서 로컬 에포트로 진행한다. Paseo 앱 명령은 데몬에 쓰기를 보내기 전 권한 확인에서 멈췄을 때만 같은 작업으로 로컬 판정을 시도한다. 쓰기 결과가 불확실하면 원래 영수증으로 확인한다. Paseo의 다음 턴 확인은 같은 대화 기록에서 설정 변경 기준 시각 뒤에 보낸 요청부터 읽는다. 변경 전에 시작해 늦게 기록된 답변은 건너뛴다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `src/external-ai/protocol.ts` | 닫힌 레지스트리(호스트 이름 리터럴은 **여기에만**), 상태·오류 코드·고정 한국어 문구, 뷰 타입. 브라우저 안전 |
| `src/external-ai/fsPrivate.ts` | `<appData>/external-ai/<service>/` 0700 폴더(lstat·소유자·모드 확인), 0600 원자 쓰기 |
| `src/external-ai/switchStore.ts` | `switch.json`(사람이 고른 것) + 메모리 전용 `armed`·`epoch`. OFF = 해제 → 진행 중 요청 중단 → 쓰기 → 지우기 → 메모리 |
| `src/external-ai/keyring.ts` | 키는 키체인(`Bun.secrets`, `com.agentstoz.ext-ai.<id>.v1`, 계정 `xk_<16hex>`)에만. `keys.json`에는 이름·상한·순서만. `KeychainHold` |
| `src/external-ai/usage.ts` | `usage.json`(기계 상태): 로컬 날짜별 호출, 키별 UTC 달력 월, UTC 날짜별 키 확인 횟수. 동기 리미터(서비스 합계 + 태그별 예산) |
| `src/external-ai/audit.ts` | 내용 없는 감사 고리: 서비스별 호출 512줄, 공용 이벤트 128줄 |
| `src/external-ai/egress.ts` | **유일한** 외부 AI 송신자. 모듈 비공개 `fetchWithFixedTls`(`redirect:'error'`, `tls.rejectUnauthorized:true`) |
| `src/external-ai/ownerProof.ts`·`ownerKey.ts` | 사이드카 쪽 소유자 증명 검증 · Main에서 키를 한 번 받기 |
| `src/external-ai/runtime.ts`·`management.ts` | 사이드카당 하나의 런타임 · 두 경로의 처리기 |
| `src-tauri/src/external_ai_owner.rs` | Main 쪽 키·서명·macOS 소유자 확인 |

## 사람만 켤 수 있다 — 소유자 증명

런타임 capability만으로는 부족하다: 사이드카 환경에 있어 같은 사용자 프로세스가 읽을 수 있다. 그래서 켜기·키 변경은
Main이 서명한 본문만 받는다.

- 서명: HMAC-SHA256(`<label>\n<service>\n<operation>\n<issuedAt>\n<nonce>\n<argsJson>`), 60초 창, 라벨별 nonce 한 번.
  공유 벡터 `tests/fixtures/external-ai-owner-proof.txt`를 TS·Rust 테스트가 함께 본다.
- `ext-ai-v1` 명령(`external_ai_owner_write`, `external_ai_owner_enable_selected`)은 **포커스된 main 창**에서만 실행하며, 확인 시트는 한 번에 하나만 연다(`SHEET_OPEN`).
  라우팅 켜기와 다시 켜기(`on`, `arm`)는 macOS 소유자 확인 시트 한 번으로 Touch ID, Apple Watch, Mac 로그인 암호를 지원한다.
  키·안내 관련 변경은 Touch ID나 Watch를 먼저 사용하고, 해당 정책을 쓸 수 없을 때 Mac 암호를 허용한다. 취소하면 요청을 끝낸다.
  시트 문구는 서비스와 동작을 적는다(`외부 AI 서비스 · Tavily 켜기`). args는 적지 않는다.
- `ext-ai-ui-v1`(`external_ai_ui_write`, 시트 없음): check·cleanup. 역시 포커스된 main 창만(비평 2 — TS 경로도 토큰을 요구한다).
- 라벨과 동작은 묶여 있다: UI 토큰으로 `on`을, 시트 증명으로 `check`를 할 수 없다.

### 키 전달 — 검증된 Main 링크로 한 번

키는 `static EXT_AI_KEY: OnceLock<[u8;32]>`에 있고 hex 접근자·`Debug`가 없다. 사이드카는 시작 때 컴퓨터 유즈 비공개 링크로
`{operation:'external-ai-owner-key'}`를 **한 번** 묻는다. Main은 `ChildLink::start`의 처리 클로저에서 직접 답한다
(Control 도우미로 넘기지 않는다 — `MANAGEMENT_OPERATIONS`에 넣지 않은 이유): 링크당 첫 번째만 `{key:<64hex>}`, 그 뒤는
`{refused:true}`. 예비(reserve) 링크는 이 요청을 거절한다. 사이드카는 `verifiedMain`이 답 **전과 후** 모두 참일 때만 받는다.
환경 변수·argv·파일·로그·DTO로는 절대 가지 않는다(`lib.rs`의 `.env(`에 없음을 정적 테스트가 본다).
키를 못 받으면(dev 서버, Windows, 검증 안 된 Main) 모든 증명이 거절되고 보기·끄기만 된다.

### 반대 방향 — 키를 가진 사이드카에게만 보낸다 (2026-12-08 리뷰)

소유자 본문은 키를 담을 수 있다(add-key). 그런데 3001의 건강 증명은 런타임 capability로만 확인하고, 그 파일
(`agent-runtime-management.capability`)은 같은 사용자 프로세스가 읽을 수 있다 — 그 프로세스가 3001을 먼저 잡거나 사이드카를 죽이고
재시작 경쟁에서 이기면 Main이 그것을 채택한다. 그래서 Main은 두 겹을 거쳐서만 서명·전송한다.
- **살아 있는 링크**: 키를 받은 기본 비공개 링크(`OwnerKeyLink`)가 하나라도 살아 있을 때만 서명 키를 쓴다(`signing_key`).
  링크가 끝나면(사이드카 종료) 그 전달은 철회된다. 없으면 **시트를 띄우기 전에** 거절한다. 키를 받은 적 없는 사이드카를 위해 키를
  새로 만들지 않는다.
- **같은 연결의 도전**: 건강 증명을 통과한 같은 TCP 연결에서 먼저 `{peerChallenge:<64hex>}`를 owner 경로로 보내고,
  `{peerProof: HMAC(ownerKey, "ext-ai-peer\n"+challenge)}`가 맞을 때만 서명 본문을 보낸다(`send_owner_body`). 키가 없는 서버는
  본문을 보지 못한다. 공유 벡터 `tests/fixtures/external-ai-peer-proof.txt`. 도전 답은 두 증명 라벨과 영역이 달라 증명으로 쓸 수 없다.

## 두 경로

- `POST /api/agent-runtime/external-ai`(4096 B): `{}` · `{service,operation:'view'}` · `{service,operation:'off',source}`
  (`card`·`workroom-menu`·`run-tool`). 소유자/UI 동작을 여기로 보내면 403, 그 밖의 모르는 키는 409. Rust 프록시
  (`agent_runtime_request`)는 main과 워크룸 팝아웃에서, `{}` 또는 서비스를 적은 view/off일 때만 이 경로로 보낸다 — 서비스 없는
  view/off는 사이드카가 늘 거절하므로 프록시도 거절한다. 두 쪽이 같은 목록 `tests/fixtures/external-ai-plain-bodies.json`을 본다.
- `POST /api/agent-runtime/external-ai/owner`(8000 B): 서명된 본문만. **어떤 웹뷰 창에서도 일반 프록시로는 닿지 않는다**
  (`agent_runtime_surface_allows`가 맨 앞에서 false). 두 Rust 커맨드만 보낸다.
- 동작별 args는 닫혀 있다. `on {consentVersion, expectedRevision, expectedEpoch}`, `arm {consentVersion, expectedRevision, expectedEpoch}`(이전 클라이언트의 `arm {expectedEpoch}`도 지원) — 둘 다 현재 epoch여야 한다
  (OFF가 epoch를 올리므로 오래된 증명으로 다시 켜지지 않는다). 키 편집은 `keys.json` revision CAS.
  `reorder`는 화면이 보는 **활성 키만** 적는다. 키체인 실패로 남은 pending·removing 행은 그 뒤에 순서대로 남는다(그 행 때문에
  순서 바꾸기가 늘 거절되던 결함, 2026-12-08).

## 상태 — 첫 번째로 맞는 것

`unsupported-host` → `not-ready` → `unreadable`(스위치·키 목록·사용량 장부) → `off` → `needs-consent` → `no-key` → `key-unavailable`(hold) → `key-rejected`
→ `all-keys-exhausted` → `network-override`(프록시·TLS 환경 변수) → `cap` → `paused-after-restart` → `on`.
`effective()`는 `on`일 때만 참이고 매번 파일을 다시 읽는다(캐시 없음). 「다시 켜기」는 상태가 아니라 `mode:'on' && !armed`로
보여준다 — 그래야 `cap`·`key-unavailable` 뒤에 숨지 않는다. 사이드카가 다시 시작되면 항상 `paused-after-restart`다.

**사용량 장부(`usage.json`)는 읽지 못하면 닫힌 쪽으로 간다(2026-12-08).** 열기·권한(0600이 아님)·링크 실패는 「손상」이 아니다 —
`unreadable`로 보여주고 파일을 그대로 둔다(쓰기도 덮어쓰지 않고 거절한다). **읽었는데** JSON·스키마가 틀린 것만 손상이고, 그것도
잠금 안의 쓰기(`change`)에서만 `usage.json.damaged`로 옮긴다. 옮긴 뒤에는 키 확인이 키를 `ready`·`rejected`로 정할 때까지
`unreadable`이다 — 빈 장부로 다시 `on`이 되면 소진·거절된 키와 월 상한이 되살아나기 때문이다.

`begin(service, tag?)`은 동기다: 상태 확인 → 리미터 예약 → 중단 신호 등록, 사이에 await가 없다(13-5). 티켓의 `stillOn()`은
egress의 `beforeFetch`가 보내기 직전에 다시 본다.

## 키체인 hold — 한 에피소드에 한 번만 읽는다

잠긴 키체인은 묻는 창을 띄우거나, 던지거나, 멈출 수 있다(어느 쪽인지는 실기 미확인). 그래서 `get`이 실패하거나 3초를 넘기면
`KeychainHold`가 서비스 전체(공유)에 걸리고, 그 뒤 읽기는 키체인을 부르지 않고 `held`를 돌려준다. 타이머로 풀리지 않는다 —
토큰 확인된 `check`, 증명된 `arm`·`add-key`만 푼다. 키체인 호출 중에는 파일 잠금을 쥐지 않는다. set/delete 한도는 15초,
늦게 온 결과는 버린다. 추가 중인 키(pending)는 5분이 지나고 진행 중이 아닐 때만 `cleanup`이 지운다(비평 3).

## 송신 규칙(egress)

레지스트리 호스트만, `https:`만, 경로·본문에 키나 `tvly-…`·고신뢰 비밀이 있으면 보내기 전에 거절. `HTTP(S)_PROXY`·`ALL_PROXY`
(대소문자 무관), `NODE_TLS_REJECT_UNAUTHORIZED`·`NODE_EXTRA_CA_CERTS`·`SSL_CERT_*`·`NODE_USE_SYSTEM_CA`·`NODE_OPTIONS`의
CA 옵션이 있으면 거절한다. 2xx가 아닌 응답 본문은 버린다(Tavily 422 `detail` 같은 메아리 차단). 던지지 않고 로그를 남기지 않는다.
"고정 TLS"는 옵션 고정 + 환경 재정의 거절이다 — SPKI 고정은 하지 않는다(인증서 교체 때 조용히 깨진다).
`tvly-` 패턴은 `whatISaidRedaction`·`diagnosticLogRedaction`에도 넣었다.

## 남은 위험 (알고 둔 것)

- **hardened runtime이 아닌 빌드**: 같은 사용자의 프로세스가 `task_for_pid`로 Main이나 사이드카 메모리에서 키를 읽을 수 있다.
  Developer ID 빌드의 hardened runtime·`get-task-allow` 없음은 실기로 확인해야 한다.
- **손쉬운 사용(Accessibility) 권한을 가진 AI**는 main 창을 포커스하고 버튼을 누를 수 있다 — UI 토큰 동작(check·cleanup)은
  그래서 해가 적은 것만 둔다. 켜기와 키 변경은 macOS 소유자 확인을 거친다. 시트 문구에 서비스와 동작을 적어
  사람이 요청하지 않은 시트를 알아보게 했다.
- **월말 경계**: 키별 앱 상한은 UTC 달력 월이다(30일 이동 창이 아님, T5·T7). 한국 시간 1일 09:00에 초기화된다.
- 리미터의 오늘 호출 수는 메모리와 파일 중 큰 값이다 — 파일을 낮춰도 줄지 않는다. 시간대를 뒤로 돌려도 초기화되지 않는다.
  다시 시작한 뒤에도 그렇다: 리미터의 날짜는 `record()`와 같이 「지역 날짜와 파일의 가장 새 날짜 중 큰 값」이다(2026-12-08 —
  서쪽 시간대로 옮겨 다시 시작하면 어제 칸을 읽어 하루 한도의 두 배까지 나가던 결함).
- **같은 사용자 프로세스가 3001과 실제 사이드카를 모두 잡는 경우**: 도전 답을 실제 사이드카에서 중계받으려면 그 사이드카가 다른 곳에서
  닿아야 한다(3001은 이미 가짜가 쥐고 있다). 이 경우는 막지 않았다. 붙여 넣는 키가 지나가는 클립보드도 같은 사용자에게 열려 있다.

## 테스트

`tests/external-ai-{switch,keyring,owner-proof,management}.test.ts`(테스터 `cli-account-contracts`),
`tests/external-ai-{usage,audit,egress,egress-tls,static}.test.ts`(테스터 `developer-report-contracts`),
`tests/what-i-said-redaction.test.ts`(테스터 `prompt-origin-contracts`), Rust `cargo test external_ai` +
`the_owner_route_is_unreachable_from_every_window`. 모든 테스트는 임시 app-data와 가짜 secrets·fetch를 쓴다 — 키체인·네트워크에
닿지 않는다. `external-ai-egress-tls`는 `/usr/bin/openssl`로 만든 자체 서명 인증서와 `Bun.serve`로, 두 양성 대조
(환경 변수가 이 Bun에서 먹는지, 서버에 닿는지)가 통과할 때만 판정한다 — 아니면 이유를 적고 건너뛴다.

## 실기 미확인 (Round 1 뒤)

- 설치 앱에서 라우팅을 켜거나 다시 켤 때 Touch ID·Watch·Mac 로그인 암호 확인, 키 변경 시 생체 사용 불가에서 암호로 전환, 각 시트의 취소 동작.
- 설치 앱에서 검증된 Main 링크로 키가 전달되는 것; 손으로 띄운 두 번째 사이드카는 `ownerProof:'unavailable'`이고 켤 수 없는 것.
- `Bun.secrets`: 잠긴 로그인 키체인에서의 동작, 앱 업데이트 뒤 ACL, 터미널 `security find-generic-password`가 macOS 확인 창을 띄우는지.
- 묶인(bundled) Bun에서 `tls.rejectUnauthorized:true`가 `NODE_TLS_REJECT_UNAUTHORIZED=0`을 이기는지(단위 테스트는 dev Bun만 본다).

# 계정 금고 · 대화 승인 · 컴퓨터 유즈 로그인 · 인증 메일 — 상세 설계 (2026-11-16)

> 구현자(Codex 등)를 위한 문서다. 요약은 [PLAN.md](PLAN.md).
> 기반 커밋: `26157d96`(Space 현황판, 키체인 여러 곳 저장, AI 계정 상태 확인).
> **아래 「개정 1」이 본문보다 우선한다.** 본문 4~6절은 개정 1이 바꾸지 않은 부분에서 그대로 유효하다.

## 개정 1 (2026-11-16, 초안 구현 후) — 확인되지 않은 것에 핵심을 걸지 않는다

목표: 핵심 경로가 **외부 OS 동작의 미확인 실측(M1·M2)에 기대지 않게** 한다. 사이트 쪽 변수(보안 문자·2단계 인증·
Cloudflare)는 없앨 수 없으므로, 그때마다 정해진 대체 경로(사람 차례)로 넘어가 **조용히 실패하지 않는 것**을 성공 기준으로 둔다.

### 1-1. 이미 구현됨 (이 커밋, 검증 완료)
| 항목 | 위치 | 검증 |
|---|---|---|
| 금고 칸(slot): 사이트 = origin, AI 계정 = `agent:<codex\|claude\|agy>:<accountId>`, 이메일 = `mail:<주소>` | `src-tauri/src/browser_keychain.rs` `keychain_slot`, `BrowserKeychain.m` `SlotLabel`·`SaveLogin` | `cargo test browser_keychain` 4개(닫힌 형식 검사 포함), ObjC `-Werror` 컴파일 |
| 같은 로그인 사이트에 여러 AI 계정 저장(NHUX·개인계정 모두 auth.openai.com) | 같음 | 칸이 계정별이라 서로 덮어쓰지 않음 |
| 이메일 칸: 「메일 주소 / 앱 비밀번호」 문구, Apple·Google 내보내기 없음 | `AskForLogin` | 코드 검토(실기 미확인) |
| 앱 설정 > 계정의 각 계정에 「로그인 정보 저장 · 보기 · 정보 삭제」 — 네이티브 보안 입력 창 + Touch ID, Apple·Google 가져오기 파일 | `src/AgentVaultButtons.tsx`, `src/AiLoginAccounts.tsx` | typecheck. 실기(Touch ID 창) 미확인 |
| 규칙 모듈: 정확 origin 비교, CLI 출력의 로그인 주소 추출(자기 호스트만), 인증 메일 발신자 판정, 인증 코드 추출(애매하면 null), 로그인 링크(같은 사이트만), IMAP 서버 표, 1회용·10분 승인 장부(다른 사이트에서 쓰면 즉시 무효) | `src/accountVault.ts` | `tests/account-vault.test.ts` 6개 |

### 1-2. G1 대화창 등록 상자 = 네이티브 보안 입력 창
대화창 카드는 값을 받지 않는다. 카드의 [입력]이 **이미 동작하는** `browser_keychain` save(네이티브 `NSSecureTextField` 창 +
Touch ID)를 그 칸(slot)·주소로 띄운다. 그래서 비밀번호가 웹뷰·React 상태·워크룸 입력·금고·사이드카를 **구조적으로** 지나지 않는다
(본문 4.2의 「React 지역 상태로 받는 카드」는 쓰지 않는다). 남은 일은 카드와 MCP 연결뿐이다(부록 A).

### 1-3. G2 비밀번호 입력의 기본 경로 = 아젠투지 내장 브라우저(CEF)
- Codex·Claude 공식 로그인은 출력에 로그인 주소를 찍는다(`startCliAccountLogin`은 stdout을 이미 pipe로 받는다,
  `src/cliAccountManager.ts:82-84`). `loginUrlFromOutput`으로 주소를 얻어 **그 워크룸의 내장 브라우저**에서 연다.
  콜백은 localhost라 어느 브라우저에서 끝나도 CLI가 받는다.
- 앱이 현재 주소를 **직접** 안다: Rust가 CEF `main_frame()/focused_frame().url()`을 읽는다
  (`native/workroom-browser/src/lib.rs:211-214`에 이미 같은 읽기가 있다). OS 접근성·자동화 권한(M1)이 필요 없다.
- 입력도 앱이 한다: 새 네이티브 연산 `fill-credential`(Rust) — 승인 장부 확인(`AccountGrantLedger`와 같은 규칙을
  Rust에 이식하거나 사이드카가 확인 후 grantId만 넘김) → `focused_frame` origin == 승인 origin → 키체인 칸 읽기(본 앱 안,
  Touch ID는 승인 때 이미 받음) → 포커스된 `input[type=password]` 확인 후 CEF 키 이벤트(문자)로 입력. 값은 Rust·CEF 밖으로 나가지 않는다.
- 이 경로의 유일한 실측은 **우리 엔진 안**의 것(M2′: CEF 문자 키 이벤트가 password 칸에 들어가는지)이고, 기존
  `workroom-browser-native-screen` 하네스의 픽스처 페이지로 결정적으로 시험할 수 있다.
- 아이디 칸·「계속」·승인 버튼 클릭은 기존 브라우저 에이전트 연산(사람이 넘겨준 Space에서 AI가 조작)으로 한다.
- **컴퓨터 유즈(시스템 Safari/Chrome) 경로는 대체 경로**로 내린다: Google이 내장 브라우저 로그인을 막는 Antigravity
  (accounts.google.com)와 내장 브라우저가 막힌 사이트에서만. 그 경로의 비밀번호는 M1·M2가 통과하기 전까지
  **사람 차례**(Safari/Chrome 자동 완성 → 사람이 확인)로 처리한다 — 1-1의 Apple·Google 가져오기가 그 자동 완성을 채운다.

### 1-4. G3 메일 읽기
본문 6절 그대로. 규칙(발신자·코드·링크)은 `src/accountVault.ts`에 구현·검증돼 있다. 읽기는 본 앱(Rust) — 비밀값을
사이드카에 두지 않는다. 코드는 1-3의 `fill-credential`과 같은 확인 뒤 포커스된 텍스트 칸에 입력.

### 1-5. 「무조건 동작」의 정확한 뜻
- 보장: 비밀번호·코드가 AI·로그·사이드카로 새지 않는다 / 다른 사이트에 입력되지 않는다 / 승인 없이·두 번 입력되지 않는다 /
  막히면 항상 「사람 차례」로 멈춰 알린다(실패를 성공으로 보고하지 않는다).
- 보장할 수 없음(외부): 사이트의 보안 문자·2단계 인증·패스키·Cloudflare, Google의 내장 브라우저 차단, Apple 암호 앱 조작.


## 0. 목표 (사용자 원문 요지)

피클 앱처럼:
- **G1** 대화창의 별도 입력 상자에 주소·아이디·비밀번호를 넣으면 브라우저 키체인(이 Mac)에 저장되고
  Google·Apple 비밀번호 관리자에도 함께 들어간다.
- **G2** 에이전트(Claude·Codex·Antigravity) 계정을 키체인 + 아젠투지 컴퓨터 유즈로 쉽게 등록한다.
  승인은 대화창에서 받고, 승인되면 컴퓨터 유즈가 필요한 것을 직접 누른다.
- **G3** 로그인 중 이메일 인증이 필요하면, 등록한 이메일을 아젠투지가 확인해 처리한다.

## 1. 현재 코드에서 확인한 사실 (설계의 전제)

| 사실 | 근거 | 설계에 주는 영향 |
|---|---|---|
| 브라우저 키체인은 Tauri 커맨드 `browser_keychain(operation,address)` → ObjC 브리지. 연산은 save/view/remove/purge, 저장값 입력은 **네이티브 대화상자**(`AskForLogin`)가 받는다. 결과 코드에 Apple/Google 내보내기 플래그(16/32/64). | `src-tauri/src/browser_keychain.rs:47-57`, `src-tauri/native/browser-keychain/BrowserKeychain.m` | 대화창 상자는 새 연산 `save-entry`(값을 받는 연산)가 필요하다. |
| 키체인 쓰기 허용 창은 번들 브라우저 창만. | `browser_keychain.rs:125` 테스트 | 워크룸(main 창)에서 부르려면 허용 창 규칙을 연산별로 나눠야 한다. |
| Apple 암호·Google 비밀번호 관리자에 직접 쓰는 공개 API는 없다. 지금은 비공개 임시 CSV(10분 자동 삭제) + 가져오기 화면 열기. | `docs/claude/workroom.md` 「직접 쓰기는 불가능」 | G1의 Apple·Google은 「가져오기」를 끝내야 들어간다. |
| 컴퓨터 유즈는 **보안 입력이 켜져 있으면 모든 동작을 거절**한다(`secureInputDisabled == true` 필요). | `native/computer-use/Sources/ComputerUseControlCore/ScopedSafety.swift:42` | 비밀번호 칸에 포커스가 있으면 AI 조작은 막힌다 → 비밀번호 입력은 **별도의 서명된 Control 연산**이어야 한다. |
| 보호 대상 앱: AgentsToZ 자신, `com.apple.passwords`, `com.apple.keychainaccess`, 로그인·보안 에이전트 등. | `ScopedProtectedTargets.swift:11-28` | Apple 암호 앱의 가져오기는 컴퓨터 유즈로 자동화하지 않는다(목록에서 빼지 말 것). |
| 요소 읽기·ref 조작: `observe {elements:true}`로 AX 요소, `act {ref, action, text}`로 배경 입력. **보안 입력란은 값·ref 없이** 나온다. | `docs/claude/computer-use.md` 「요소 읽기와 ref 조작」, `native/computer-use/SCOPE-CONTRACT.md` | 아이디(비밀 아님)는 AI가 `act`로 넣을 수 있다. 비밀번호 칸은 ref가 없으니 AI가 직접 못 넣는다(좋은 기본값). |
| 컴퓨터 유즈 승인: Control 앱이 Touch ID/로그인 암호로 서명. caller(`sessionId,lane,generation`)·owner·범위·권한·만료에 묶임. **v2 승인은 끌 때까지 유지.** AI는 범위·권한·라벨을 정할 수 없다. | `src/computerUseScopeApproval.ts`, `docs/claude/computer-use.md` 「동의 모델」「끌 때까지」 | 계정 입력 권한은 상시 승인에 얹지 않고 **한 건·한 번·10분**의 별도 서명 승인으로. |
| 새 Control 연산은 필수 목록이 아니라 **선택 목록**에 넣는다. 필수 목록에 넣으면 옛 Control에서 컴퓨터 유즈 전체가 멈춘다. | `src/computerUseScopeProtocol.ts:110` `COMPUTER_USE_SCOPE_OPTIONAL_OPERATIONS`, `computer-use.md` 경고 | 새 연산 `scope-credential-fill`·`scope-mail-code`도 선택 목록 + grant가 나열할 때만. |
| 사이드카는 Control에 **본 앱이 물려준 채널**로만 닿는다(자식 프로세스를 띄우지 않음). | `src/computerUseNative.ts:51` | 비밀값이 사이드카를 지나는지 여부가 설계 결정 D1. |
| CLI 로그인은 기본 브라우저로 연다(`BROWSER` 제거). Codex `login`, Claude `auth login --claudeai`. | `src/cliAccountManager.ts:36`, `:82-83` | 실제 Safari/Chrome에서 로그인 → Google의 내장 브라우저 차단 회피. 컴퓨터 유즈 대상 앱 = 그 브라우저. |
| AI 계정 상태 확인 `check`, 로그인 실패는 「로그인 미완료 · 상태 확인 필요」. | `src/cliAccountManager.ts` | 완료 판정은 화면이 아니라 `check`로. |
| MCP 계약 버전 `1.99.0`. | `src/agentstozUseMcpVersion.ts:210` | 새 도구 추가 시 올린다. 세션 시작 때 도구 목록이 고정됨(CLAUDE.md). |
| 워크룸 입력은 금고(`workroomDraftVault.ts`)에 작성 내용을 보관한다. | CLAUDE.md 색인 `workroom-delivery.md` | 비밀번호 상자는 워크룸 입력창·금고를 **절대** 거치지 않는다. |
| 휴대폰 원격 DTO에 키를 더하면 프로토콜 버전 상승. | CLAUDE.md 절대 규칙 | 휴대폰은 이번 범위 밖. |

## 2. 전체 구조

```
[워크룸 대화 영역]                          [AgentsToZ 본 앱 (Tauri, Rust)]           [Control (서명된 Swift 도우미)]
  AI ──MCP──▶ 사이드카(Bun) ──이벤트──▶ 카드 UI
                 │                              │ 사람이 입력/허락
                 │                              ▼
                 │                     browser_keychain save-entry ──▶ 로그인 키체인(파일 기반, 앱 ACL)
                 │                     account-grant 요청 ──────────────────────▶ Touch ID 서명 (한 건·한 번·10분)
                 │                                                                 │
  AI ──MCP(computer)──▶ observe/act (아이디·클릭) ───────────────────────────────▶ 브라우저(Safari/Chrome)
  AI ──MCP──▶ credential-fill {grantId} ─────────────────────────────────────────▶ 주소·포커스 확인 → 키체인 값 입력
  AI ──MCP──▶ mail-code {grantId} ──▶ [메일 읽기: 본 앱 Rust] ──코드──────────────▶ 같은 확인 → 코드 입력
  AI ◀── 결과만: saved / filled / refused:<사유> / human-turn:<사유>   (비밀번호·코드·메일 본문은 절대 없음)
```

## 3. 데이터 모델

### 3.1 키체인 항목 (본 앱 소유, 파일 기반 로그인 키체인 — 지금 브리지와 같은 곳)

| 종류 `kind` | service 접두어 | account | 값(JSON, 암호화 저장) | 비고 |
|---|---|---|---|---|
| `site` | `AgentsToZ Browser · ` + origin | username | `{username,password}` | 지금 있는 항목과 같다(하위 호환) |
| `agent` | `AgentsToZ Agent · ` + cliAccountId | username | `{username,password,origin}` | origin 기본값: codex→`https://auth.openai.com`, claude→`https://claude.ai`, agy→`https://accounts.google.com` (**M4에서 실제 로그인 주소로 확정**) |
| `mail` | `AgentsToZ Mail · ` + mailAccountId | 메일 주소 | IMAP: `{host,port,user,appPassword}` / OAuth: `{provider,refreshToken}` | Apple·Google로 **내보내지 않음** |

- 값은 브리지에서만 읽는다. 사이드카·웹뷰 상태·로그·영수증·원격 DTO에 남기지 않는다.
- 항목 접근 ACL에 Control 앱을 넣을지(D1)는 아래 결정.

### 3.2 비밀이 아닌 연결 정보 (계정 저장소)

`src/cliAccountStore.ts`의 계정 기록에 선택 필드 추가:
```ts
vault?: { origin: string; username: string; mailAccountId?: string }  // 비밀번호 없음
```
메일 계정 목록(비밀 아님): `<appData>/account-vault/mail-accounts.json`
```ts
{ id: string; label: string; address: string; kind: 'imap'|'gmail'|'microsoft';
  imapHost?: string; imapPort?: number; createdAt: string }
```

### 3.3 대기 중 요청 (사이드카 메모리 전용, 재시작하면 사라짐)

```ts
type VaultEntryRequest = { requestId: string; sessionId: string; kind: 'site'|'agent'|'mail';
  originHint?: string; accountId?: string; label: string; expiresAt: number;
  state: 'pending'|'saved'|'cancelled'|'expired'|'failed' }
type AccountLoginRequest = { requestId: string; sessionId: string; accountId: string;
  state: 'pending'|'approved'|'denied'|'expired'|'done'|'failed'|'human-turn'; grantId?: string; expiresAt: number }
```
- 세션당 대기 1개, 전체 대기 4개, 10분 만료. 결과를 모르는 요청은 **자동 재전송하지 않는다.**

### 3.4 계정 입력 승인 (Control 서명)

```ts
type AccountGrant = { version: 1; grantId: string /*64 hex*/; accountId: string; kind: 'agent'|'site';
  origin: string; browser: { bundleId: 'com.apple.Safari'|'com.google.Chrome'; teamId: string };
  uses: { password: 1; mailCode: 0|1 }; caller: ScopeCaller; owner: ScopeOwner;
  issuedAt: number; expiresAt: number /* ≤ issuedAt+600_000 */; signature: string }
```
- 서명 도메인 `agentstoz-account-grant/v1`. 서명 바이트 형식은 `ScopeApproval.swift`·`computerUseScopeApproval.ts`와 같은 방식(정렬된 줄 + 버전 첫 줄).
- **상시 승인(끌 때까지)과 별개.** 사용 횟수를 Control이 세고, 다 쓰면 즉시 무효.

## 4. 기능 G1 — 대화창 등록 상자

### 4.1 사용자 흐름
1. 사용자: 「쿠팡 계정 저장해 줘」(대화창).
2. AI가 `agentstoz_use_account_vault {operation:'request-entry', kind:'site', originHint:'https://www.coupang.com'}` 호출 → `{requestId, state:'pending'}`.
3. 워크룸 대화 영역(입력창 위)에 **등록 카드**: 주소(힌트로 채움, 수정 가능)·아이디·비밀번호(가리기/보기)·체크박스 「Apple 암호에도」「Google 비밀번호 관리자에도」(기본 켬)·[저장]·[취소].
4. [저장] → Touch ID → Mac 키체인 저장 → 선택한 곳의 가져오기 파일 생성 → 다음 「4.3 내보내기 마무리」.
5. AI가 `status`로 받는 결과: `{state:'saved', origin, username, exports:{apple:'file-ready'|'off', google:'file-ready'|'imported'|'off'}}` — **비밀번호 없음**.

### 4.2 구현 지점
- **MCP**: `agentstoz-use-mcp-server.ts`에 도구 `agentstoz_use_account_vault` (operations: `request-entry`, `request-login`, `status`, `credential-fill`, `mail-code`). 입력 파서는 닫힌 키 집합(다른 키 거절) — `parseAgentsToZUseActionRequest` 계열(`src/agentstozUseControl.ts`)에 추가. AI가 보낼 수 있는 값: kind, originHint(http/https, 500자), accountId, requestId, grantId. **비밀값을 받는 필드는 없다.**
- **사이드카**: `src/accountVaultHost.ts`(신규) — 대기 요청 보관, 워크룸 패널에 이벤트(`account-vault-request`) 전달, 결과 보관. 원격(휴대폰) 경로에서는 거절.
- **UI**: `src/WorkroomVaultCard.tsx`(신규), `AiTerminalPanel.tsx`에서 해당 세션 카드 렌더. 
  - 입력은 React 지역 상태만. 제출 직후 비움. `autocomplete="off"`(아이디)·`"new-password"`(비밀번호), `spellCheck=false`.
  - 워크룸 입력창·금고(`workroomDraftVault.ts`)·`@` 전달·팝아웃 동기화 어떤 것도 거치지 않는다.
  - 디자인 토큰만 사용(CLAUDE.md). 휴대폰 16px 규칙.
- **Tauri**: `browser_keychain`에 연산 `save-entry` 추가(인자: `entry: {kind, origin, username, password, label, exports:{apple,google}}`). 허용 창: main(워크룸)과 번들 브라우저 창 — 연산별 허용표로 바꾼다. Rust에서 길이·스킴·종류 검증 후 ObjC로.
- **ObjC**: `AgentsToZBrowserKeychainSaveEntry(json, done)` — LAContext(기존과 같은 정책) → `SaveLogin` → `WriteImports`(기존) → 결과 코드(기존 플래그 재사용). 네이티브 대화상자는 띄우지 않는다(입력은 카드가 받았다).
- 앱 화면의 「브라우저 > 계정」은 같은 연산을 쓰는 3구역(사이트/에이전트/메일)으로(`BrowserHubAccess.tsx`).

### 4.3 내보내기 마무리 — 정직한 한계
- **Mac 키체인**: 즉시 저장.
- **Google 비밀번호 관리자**: CSV 가져오기 페이지(`passwords.google.com` 설정 → 가져오기). 컴퓨터 유즈로 Chrome 안의 페이지 클릭은 가능할 수 있지만,
  파일 선택 창(시트/대화상자 → `dialog-requires-pointer`)과 Google 재인증이 걸린다 → **실측 M5**. 자동화가 안 되면 사람이 「파일 선택 → 가져오기」 2번.
- **Apple 암호**: `com.apple.passwords`는 보호 대상 → **자동화하지 않는다.** 암호 앱을 열고 파일을 Finder에서 선택해 둔 상태로 사람에게 넘긴다(지금 동작).
- 카드는 저장 뒤 「남은 단계: Google 가져오기(자동/직접) · Apple 가져오기(직접)」를 보여 준다. 남은 단계를 완료로 표시하지 않는다.

## 5. 기능 G2 — 에이전트 계정 등록·로그인

### 5.1 등록
- 앱 설정 > 계정의 각 계정 행에 「로그인 정보」(저장/수정/삭제) — 같은 `save-entry`(kind `agent`).
- 대화창: `request-entry {kind:'agent', accountId}` → 같은 카드(주소는 계정 종류 기본값, 「인증 메일 받는 계정」 선택칸 추가).

### 5.2 로그인 (대화 승인 → 컴퓨터 유즈)
1. 사용자: 「NHUX 계정으로 Codex 로그인해 줘」.
2. AI: `request-login {accountId}` → 사이드카가 검사: 계정 존재·금고 항목 존재·진행 중 로그인 없음(`#login`)·이 계정 사용 중 아님.
3. 대화 영역에 **승인 카드**(앱이 그림): 「Codex · NHUX · auth.openai.com에 로그인 · 비밀번호 1회 입력 · 인증 메일 1회 확인(연결된 경우) · 10분」 [허락] [거절].
   - **대화창 글(「응」 등)은 승인이 아니다.** 카드 [허락] → Control 검토 창 → Touch ID → `AccountGrant` 서명.
4. 승인되면 사이드카가 기존 로그인 시작(`manage {operation:'login'}`)을 호출 → 기본 브라우저가 로그인 페이지를 연다.
5. AI는 컴퓨터 유즈(기존 범위 승인 필요 — 브라우저 앱 범위 또는 전체 Mac)로 `observe` → 아이디 칸 `act {ref, action:'type', text:<username>}` (아이디는 비밀이 아니므로 `status`가 username을 준다).
6. 비밀번호 칸: AI가 포인터로 칸을 클릭(포커스) → `credential-fill {grantId}`.
7. Control의 `scope-credential-fill`이 확인 후 입력(5.3). 결과 `filled` / `refused:<사유>`.
8. 인증 메일 단계면 G3. 마지막 승인 버튼은 AI가 `act`로 누른다(보안 입력이 꺼진 뒤라 가능).
9. CLI 로그인 종료 → 기존 `check` → `signed-in`이면 카드 「완료」. 실패는 기존 「로그인 미완료」.

### 5.3 `scope-credential-fill` (Control, Swift) — 입력 전 확인 목록 (하나라도 실패하면 거절)
1. grant 서명·만료·caller·owner 일치, `uses.password` 남음.
2. 앞 창 앱이 grant의 브라우저(bundleId + teamId + 코드 서명 검증 — 기존 `ScopedSafety` 대상 확인 재사용).
3. **현재 탭 주소의 origin == grant.origin** (정확 일치, 하위 도메인 허용 안 함) — 읽는 방법은 실측 M1.
4. 포커스 요소가 그 창의 `AXSecureTextField`(보안 칸)이고 웹 영역 안에 있다.
5. 화면 잠금 아님, 사람이 직전 2초 안에 입력하지 않음(기존 `humanIdle` 증거 재사용).
6. 입력 방법은 실측 M2(유니코드 키 이벤트 게시가 보안 입력 중에도 해당 칸에 들어가는지). 클립보드는 **쓰지 않는다.**
7. 입력 후 `uses.password`를 0으로. 결과에 값·길이를 싣지 않는다.

거절 사유(닫힌 집합): `grant-invalid`, `grant-used`, `grant-expired`, `wrong-app`, `wrong-origin`, `not-secure-field`, `screen-locked`, `person-active`, `secret-unavailable`, `unsupported-control`(옛 Control).
`wrong-origin`·`not-secure-field`는 **사람 차례**로 넘기고 grant를 즉시 무효화한다(피싱 의심).

## 6. 기능 G3 — 등록한 이메일로 인증 처리

### 6.1 메일 계정 연결 (앱 화면 「브라우저 > 계정 > 이메일 계정」, 또는 대화창 `request-entry {kind:'mail'}`)
| 종류 | 입력 | 비고 |
|---|---|---|
| IMAP | 주소, 호스트·포트(주소 도메인으로 자동 채움: naver→`imap.naver.com:993`, daum→`imap.daum.net:993`, icloud→`imap.mail.me.com:993`), 앱 비밀번호 | 1차 구현 |
| Gmail | 「Google로 연결」(설치형 앱 OAuth, PKCE, 루프백) → refresh token | `gmail.readonly`는 **제한 범위** — 미검증 앱은 경고 화면, 테스트 모드 토큰은 7일 만료. 개인 사용 전제로 문서화. 2차 |
| Microsoft | 「Microsoft로 연결」(Graph `Mail.Read`, PKCE) | Outlook은 비밀번호 IMAP 차단. 3차 |

- 연결 직후 「연결 확인」(INBOX 선택만, 메일을 읽지 않음).

### 6.2 `mail-code {grantId}` 처리
1. grant의 `uses.mailCode` 확인, accountId → 연결된 mailAccountId.
2. **본 앱(Rust)** 이 메일을 읽는다(비밀값이 사이드카를 지나지 않게 — D2). 조건: INBOX, 발신 도메인 허용 목록(codex: `openai.com`·`tm.openai.com`, claude: `anthropic.com`·`mail.anthropic.com`, agy: `google.com`/`accounts.google.com` — **M4에서 실제 발신자로 확정**), 수신 시각 ≥ 로그인 승인 시각 − 60초, 최신 1통.
   최대 90초 동안 5초 간격으로 확인(IMAP은 `UID SEARCH SINCE … FROM …` + `BODY.PEEK`로 읽음 표시 안 바꿈).
3. 추출: 6~8자리 숫자 코드(제목·본문 텍스트). 코드가 없고 **로그인 링크**만 있으면 링크 호스트가 grant.origin과 같은 사이트일 때만 브라우저에서 연다(컴퓨터 유즈가 아니라 앱이 `open -a <grant 브라우저> <url>`).
4. 코드는 Control `scope-credential-fill`과 같은 확인(2~6) 후 입력 — 단 4번은 「보안 칸」 대신 「포커스된 텍스트 칸」, 그리고 origin 일치는 필수.
5. 결과: `filled` / `link-opened` / `not-found`(90초 안에 없음 → 사람 차례) / `refused:<사유>`.
6. 메일 본문·코드·링크는 저장·로그·응답 어디에도 남기지 않는다. 메모리에서 즉시 버린다.

## 7. 설계 결정 (구현 전에 확정)

- **D1 비밀번호를 누가 키체인에서 꺼내나**
  - (권장) **Control이 직접 꺼낸다**: 항목 생성 시 파일 기반 키체인 ACL의 신뢰 앱에 Control을 추가. 비밀값이 사이드카·본 앱 IPC를 지나지 않는다.
  - (대안) 본 앱이 꺼내 Control로 XPC 전달 — 사이드카는 grantId만 중계. 
  - 실측 M3로 결정. 어느 쪽이든 **사이드카(Bun)는 비밀값을 보지 않는다.**
- **D2 메일 읽기 위치**: 본 앱(Rust) — 비밀값과 메일 내용을 사이드카에 두지 않기 위해. IMAP은 `imap` + `rustls` 크레이트 또는 최소 IMAP 구현(LOGIN/SELECT/UID SEARCH/UID FETCH만). 코드는 Control로 전달.
- **D3 대상 브라우저**: Safari·Chrome만(bundleId + teamId 고정). 다른 기본 브라우저면 로그인 시작 전에 안내하고 멈춘다.
- **D4 승인 표면**: 워크룸 대화 영역 카드 + Control Touch ID. 휴대폰 승인은 다음 범위.

## 8. 실측 (코드 쓰기 전에, 결과를 이 문서에 적는다)

| ID | 질문 | 방법 | 실패 시 |
|---|---|---|---|
| M1 | Control이 Safari/Chrome의 현재 탭 URL을 믿을 수 있게 읽는가 | 웹 영역 `AXURL`, 주소창 `AXValue`, AppleScript `URL of current tab`(자동화 권한 필요) 비교. 주소창 편집 중·로딩 중·팝업 창에서 값 확인 | origin 확인 불가 → G2 자동 입력 중단, 사람 차례만 |
| M2 | 보안 입력이 켜진 칸에 Control이 키 이벤트로 입력할 수 있는가 | 테스트 HTML(`<input type=password>`)에서 `CGEventKeyboardSetUnicodeString` 게시, `AXValue` 설정 각각 | AXValue 방식이 페이지 이벤트를 안 일으키면 키 이벤트만 |
| M3 | Control이 본 앱이 만든 키체인 항목을 ACL 신뢰 앱으로 읽을 수 있는가(서명 신원 변경·업데이트 후 포함) | devid 빌드 2개로 생성→읽기→앱 업데이트→읽기 | D1 대안(본 앱 → XPC) |
| M4 | 실제 로그인 주소·인증 메일 발신자 | Codex/Claude/Antigravity 로그인을 사람이 한 번씩 수행하며 기록 | 기본값 표 수정 |
| M5 | Google 비밀번호 CSV 가져오기를 컴퓨터 유즈로 어디까지 할 수 있나 | Chrome에서 가져오기 페이지·파일 선택 창·재인증 단계 | 사람 2클릭으로 남김 |

## 9. 보안 위협과 대응 (테스트로 고정)

| 위협 | 대응 | 테스트 |
|---|---|---|
| 프롬프트 주입: 웹페이지가 AI에게 「이 사이트에 로그인해」 | origin 정확 일치, grant는 계정·origin에 서명으로 묶임 | 다른 origin·하위 도메인·`http`→거절 |
| AI가 비밀번호를 일반 텍스트 칸(화면에 보임)에 넣게 함 | 보안 칸(`AXSecureTextField`)에만 | 일반 칸 → `not-secure-field` |
| 승인 재사용·연장 | 1회·10분, Control이 횟수 셈 | 두 번째 사용 `grant-used`, 만료 `grant-expired` |
| AI가 대화 글로 승인을 흉내 | 카드 + Touch ID 서명만 인정 | 서명 없는 grant 거절 |
| 비밀값 유출(로그·영수증·DTO·금고·팝아웃·스크린샷) | 값은 브리지·Control 안에서만 | 결과·로그·사이드카 메모리 덤프 검사에 테스트 비밀 문자열 없음, 워크룸 금고에 없음 |
| 메일 과다 열람 | 발신자·시각·1통·PEEK | 다른 발신자·오래된 메일 무시 |
| 옛 Control | 선택 연산 목록, `unsupported-control` | 옛 Control에서 기존 컴퓨터 유즈가 계속 동작 |

## 10. 구현 순서와 완료 기준 (Codex 작업 단위)

각 단계: 회귀 테스트 추가 → `bun run typecheck` → 관련 `bun test` → `cd src-tauri && cargo test` → Swift 단계는 `native/computer-use` 검사 → 테스터 quick 프로필.
테스터 manifest는 96개 상한이 꽉 차 있다 — 새 check를 만들지 말고 기존 check(`cli-account-contracts`, `workroom-browser-contracts` 등)에 테스트 파일을 접어 넣는다.

1. **실측 M1~M5** → 이 문서 8절에 결과 기록. (완료: 표에 실측값·날짜)
2. **금고 3구역 + `save-entry`** (Rust·ObjC·`BrowserHubAccess.tsx`) — 완료: 종류별 저장/조회/삭제, 메일 항목 내보내기 거절, 기존 site 항목 하위 호환.
3. **대화창 등록 카드 + MCP `request-entry`/`status`** — 완료: AI 응답·터미널 버퍼·금고·로그에 비밀값 없음(테스트 비밀 문자열 검색), 취소·만료 시 아무것도 저장 안 됨. MCP 계약 버전 상승.
4. **AccountGrant 서명(Control) + 승인 카드 + `request-login`** — 완료: 9절 표의 승인 관련 테스트.
5. **`scope-credential-fill`(Control) + `credential-fill` MCP** — 완료: 9절 표 + 테스트 HTML 로그인 페이지에서 끝까지(픽스처, 실제 계정 없음).
6. **메일 연결 IMAP + `mail-code`** — 완료: 픽스처 IMAP 서버로 발신자·시각 필터, 코드 추출, 링크 처리, 로그 무유출.
7. **실기**: 실제 Codex 계정 1개로 대화 → 승인 → 로그인 완료(`check` signed-in). 결과와 거절·사람 차례 발생 지점을 기록.
8. Gmail OAuth → Microsoft Graph(각각 별도 단계).

문서 갱신: `docs/claude/workroom.md`(카드), `docs/claude/computer-use.md` + `native/computer-use/SCOPE-CONTRACT.md`(새 연산·보안 입력 예외의 범위), `docs/claude/mcp-ops.md`(도구). CLAUDE.md에는 절대 규칙 한 줄만:
「계정 금고의 비밀값은 Control·키체인 브리지 밖으로 나가지 않는다 — 사이드카·로그·DTO·워크룸 금고 금지」.

## 11. 하지 않는 것 / 안 되는 것

- Apple 암호·Google 비밀번호 관리자에서 값을 읽어 오기 — 공개 API 없음.
- Apple 암호 앱 조작 자동화 — 보호 대상(의도된 설계).
- AI 계정 CLI 토큰을 기기 간 공유 — 기기마다 5.2로 새로 로그인한다.
- 보안 문자·휴대폰 2단계 인증·패스키 자동 통과 — 사람 차례.
- 포괄 승인(「앞으로 다 해」), 휴대폰에서 등록·승인(다음 범위).

## 부록 A. MCP 도구 연결 — 수정할 곳 (2026-11-16 코드 기준, 기존 `agentstoz_use_list_workroom_accounts`와 같은 길)

1. 도구 정의: `agentstoz-use-mcp-server.ts`의 `AGENTSTOZ_USE_MCP_TOOLS`(예: 305행 근처) — `agentstoz_use_account_vault`,
   operations `request-entry`·`request-login`·`status`·`credential-fill`·`mail-code`. 비밀값 필드 없음, `additionalProperties:false`.
2. 도구 → 액션 변환: 같은 파일 834행 근처 분기와 같은 방식(정의에 없는 키 거절).
3. 제어 파서: `src/agentstozUseControl.ts`의 액션 목록(53·209행)과 분기(368·508행).
4. 작업자 허용 목록: `src/opsWorkerToolApproval.ts`(29행) — 넣을지 여부를 결정(OPS 작업자에게 금고를 열어 줄지. 기본: 넣지 않음).
5. API 처리: `api-server.ts` 21286행 근처 — 사이드카의 `accountVaultHost`(신규)로.
6. 계약 버전: `src/agentstozUseMcpVersion.ts`의 `AGENTSTOZ_USE_MCP_CONTRACT_VERSION`(`1.99.0` → `1.100.0`), MCP 문서.
   MCP instructions는 ~2,000자에서 잘린다(CLAUDE.md) — 도구 설명은 도구 정의에 둔다.
7. 카드 UI: 워크룸 대화 영역(`AiTerminalPanel.tsx` 계열)에서 사이드카의 대기 요청을 읽어 표시. 카드 버튼은
   `browser_keychain`(등록) 또는 승인(로그인)만 부른다. 휴대폰 원격 DTO에는 키를 더하지 않는다.
8. 테스트: 도구 목록 고정 테스트(`tests/cli-accounts.test.ts`가 `AGENTSTOZ_USE_MCP_TOOLS`를 import한다)와 MCP→USE→서버 왕복.


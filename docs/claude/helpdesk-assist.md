# 헬프데스크 도움받기 (with 에고라이트 또는 아젠투지브라우저)

2026-10-31 구현. 계정 연결·가입 화면을 브라우저에서 함께 진행하는 헬프데스크의 명시적 모드다. 일반 상담(`helpdeskHost`)과
별개이며, 브라우저의 원문(DOM·캡처·주소 query)을 기록·AI·기억으로 보내지 않는다. 계획·검토 기록은
`docs/plans/helpdesk-browser-assistance-2026-10-31/`(EXECUTION.md에 Codex 검토 R1–R10 반영표).

## 구조

| 파일 | 역할 |
|---|---|
| `helpdeskAssistProtocol.ts` | DTO·요청 파서·화면 문구(`assistOutcomeText`, `assistScopeText`). UI가 import하므로 Node 코드 없음 |
| `helpdeskAssistRecipes.ts` | 검토된 레시피: 주소(`allow`)·요소 패턴(`targets`)·`stopBefore`·결정 지점. 모델이 만들지 않는다 |
| `helpdeskAssistStore.ts` | bun:sqlite. `generation`·revision CAS, 미완료 8개 상한, **끝난 기록만** 정리 |
| `helpdeskAssistHost.ts` | 실행 엔진. advance 1회 = 브라우저 동작 최대 1개. 예산 40동작·12회 선택·30분, 60초 무응답 → paused, 재시작 → interrupted |
| `helpdeskAssistEgo.ts` | 에고라이트 driver. 고정 스크립트 + JSON 데이터, `ATZ_RESULT` 표식. 실행 래퍼는 자기 프로세스 그룹만 소유 |
| `helpdeskAssistOwnedBrowser.ts` | 아젠투지브라우저 driver. 워크룸 없는 전용 `WorkroomBrowserHost` 인스턴스(세션 `helpdesk-assist-browser`, target = run id) |
| `helpdeskAssistPlanner.ts` | Claude·Codex의 무도구 실행으로 현재 화면 후보 번호만 고름. 기존 레시피가 못 찾은 항목은 사용자에게 제안 |
| `helpdeskAssistVerifiers.ts` | 기존 platform CLI 호스트에 묻기만 한다. 서비스별 check 계약·적용 범위 결속 |
| `HelpdeskBrowserAssist.tsx`·`helpdeskAssistClient.ts` | 시작 화면(브라우저·AI·값·범위 확인)과 진행 카드. `transport` 주입 계약 유지(화면 fixture가 쓴다) |

API: `POST /api/agent-runtime/helpdesk-assist`(Tauri 허용 목록·응답 150초 — 기본 20초로는 에고 호출·선택·CLI 검사를 못 담는다).

## 절대 규칙

- 플래너는 도구 없는 실행만 사용한다. Claude는 도구·MCP·훅·세션 보존을 끈 공식 CLI를 사용한다. Codex는 `codexAgentRuntime`에서 MCP, 브라우저와 로컬 도구를 명시적으로 끄고 일회용 읽기 전용 대화를 검증한다. 일반 CLI 샌드박스 설정만으로는 이 조건을 충족하지 않는다.
- **완료 판정은 실제 검사뿐.** 클라이언트 저장 ≠ 사용자 인증 ≠ 실제 CLI 사용 가능. entry 레시피와 AI CLI는 「실제 연결 확인됨」을 띄우지 않는다.
- 일반 AI 상담에서는 FAQ와 같은 규칙으로 질문에 해당하는 안내를 먼저 고른다. 나머지 참고 안내는 관련도 순으로 추가하며 모델 입력의 바이트 제한을 지킨다.
- AI CLI 로그인 근거는 공식 상태 확인만(`claude auth status`, `codex login status` = `createCodexLoginEffects().probe`).
  `resolveReadOnlyVerifiedAgentRuntime`(initialize→model catalog→thread/start)는 **로그인이 아니다**. 모델 응답은 시험하지 않는다.
- Google Workspace 연결은 커뮤니티 CLI `gws`를 사용한다. Google의 공식 `gwscli`는 별도 프로그램이다. [Google CLI 안내](https://developers.google.com/workspace/guides/workspace-cli)
- Google Workspace 프로젝트 검사는 저장된 계정으로 해당 폴더에서 Drive 사용자 정보를 실제로 읽는다. 폴더 접근 실패는 OAuth나 CLI 설치 실패와 따로 표시한다. 기본 계정 확인은 Drive 읽기다. 로그인 화면에서 Gmail 메타데이터, Forms 양식 등 추가 읽기 서비스를 선택할 수 있다. 화면에서 고른 서비스 ID만 앱 로그인 요청이 받을 수 있고, CLI는 해당 읽기 범위를 Google에 요청한다. 이메일 인증 결과는 다른 서비스 API 호출의 성공을 뜻하지 않는다.
- Supabase check는 프로젝트 목록 접근만 증명한다(identity null). 사용자 신원을 확인했다고 쓰지 않는다.
- 적용 범위(1619): account-add·first-setup은 기본값을 바꾸지 않는다, project는 `bindings[provider].accountId`, mac-wide는 `deviceDefaults`.
- **늦은 결과는 상태를 되살리지 않는다.** 모든 await 뒤 `bind()`(generation·cursor·state). 늦은 결과는 영수증·검사 근거만 병합.
  cleanup 전에 상태·generation을 먼저 저장하고 cleanup은 run별 직렬화(R3b, `tests/helpdesk-assist-control-races.test.ts`).
- 내장 브라우저 동작은 **마지막 관찰**(workspace·epoch·observationId·ref)에 묶는다. act 안에서 resume·새 grant 금지.
  `navigateTrusted`는 큐 진입 전과 `Page.navigate` 직전에 epoch·입력 수·target을 다시 본다. 반복 attach는 입력 기준을 바꾸지 않는다.
- 에고는 사람이 공간을 쥔 동안 **주소 읽기도 하드 스톱**이다. 「이어서 진행」은 takeBack → 결속 확인 → 주소만 읽기(R9). 실패·비허용 주소는 다시 handOff.
- 에고 실행 래퍼: `detached`로 새 프로세스 그룹, timeout·출력 초과·취소·종료 뒤 남은 자손은 그룹 TERM→KILL. 다른 프로세스 탐색·종료 금지.
- UI 제어(멈춤·직접 하기·끝내기)는 진행 중인 advance를 기다리지 않는다. 제어는 신선한 revision으로 보내고, 늦은 응답은 revision으로 거른다.
- 다른 화면에서 연 도움의 「원래 화면으로」는 헬프데스크를 닫아 그 화면을 드러낸다. 호출 화면(첫 설정 마법사·빠른 로그인)은 unmount하지 않는다.

## GitHub 로그인 오류 복구

- GitHub CLI를 설치하면 계정이 없는 상태에서 「설치 확인 · GitHub 연결 가능」이 표시된다. 「GitHub 계정 연결」로 공식 승인을 마친 뒤 앱의 「GitHub 연결 확인」을 확인한다.
- 아젠투지 브라우저는 네이티브 로드 오류가 남은 HTTPS 주소를 열린 문서로 보지 않는다. GitHub 인증 오류 카드에서 공식 홈을 열어 로그인 상태를 확인할 수 있다.
- 외부 MCP의 `helpdesk_tool_setup`에 `tool: github-browser`를 지정하면 앱이 기존 브라우저 프로필의 새 탭으로 GitHub 홈을 연다. 요청 ID마다 한 번 실행하며 `opened`는 페이지 열기를 확인한 상태다. 같은 요청의 `status`로 결과를 읽는다. 실제 로그인과 프로젝트 연결은 기존 공식 인증·검사 흐름에서 확인한다.

## Mac 프로젝트 폴더 접근 복구

프로젝트 CLI는 현재 폴더나 그 Git 메타데이터를 읽을 권한이 없으면 실패 원인과 「개인정보 보호 및 보안 → 파일 및 폴더」를 표시한다. 워크룸 CLI와 Git 자격 증명 도우미도 같은 오류에서 중단한다. 헬프데스크는 사용자가 먼저 Finder에서 폴더 위치를 확인하고, 필요한 앱과 위치에 대한 접근을 확인한 뒤 같은 프로젝트에서 재검사하도록 안내한다. [Apple 파일 및 폴더 접근 설정](https://support.apple.com/guide/mac-help/control-access-to-files-and-folders-on-mac-mchld5a35146/mac)

## 공식 Mac 앱 설치

프로그램 준비를 다시 열면 진행 중인 요청에 기록된 항목과 개수를 표시한다. 대기 중인 항목은 처리된 개수에 넣지 않는다. 「같은 요청 결과 보기」는 그 요청을 다시 읽는다. 프로그램 준비 뒤 「AI 연결」에 들어가면 설치와 로그인 상태를 다시 확인하고, 공식 로그인은 사용자가 버튼을 눌러 시작한다.

원클릭 준비는 Codex, Claude, Ego Lite와 Hermes 설치 파일의 앱 식별자와 개발자 팀을 검사한다. `codesign -R`에 넘기는 인라인 조건은 `=`로 시작한다. 파일을 복사하기 전과 복사한 뒤 서명과 Gatekeeper 결과를 확인한다. Ego Lite는 공급사의 DMG를 개발자 서명과 Gatekeeper로 먼저 확인하고, 임시 복사본의 Finder 정보만 정리한다. 임시 복사본을 검증한 뒤 `renamex_np(RENAME_EXCL)`로 최종 경로에 옮겨 기존 앱과 충돌하거나 복사가 끊겼을 때 불완전한 앱이 최종 경로에 나타나는 것을 막는다. 최종 앱도 엄격한 서명 검사와 Gatekeeper를 통과해야 설치를 마친다. 설치 완료와 실제 실행 상태는 각각 표시한다. 관리자 승인으로 넘기는 Node.js 패키지 경로는 한글과 조합형 문자를 허용하며 경로 이탈, 제어 문자, 쉘 특수문자는 거절한다. [Apple 코드 서명 요구사항](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)

Hermes CLI의 첫 `--version`은 관리형 Python 준비와 업데이트 조회가 끝날 때까지 걸릴 수 있다. 프로그램 준비 요청은 설치 뒤 실행 확인 상태를 보여주고 Hermes 버전 확인에 최대 45초를 사용한다. 화면의 빠른 도구 목록 조회는 별도의 짧은 제한을 유지한다. 실제 버전이 확인되면 완료로 표시하며, 시간이 지나도 응답이 없으면 기존 설치를 보존하고 「설치·실행 다시 검사」를 안내한다.

첫 AI 연결 화면은 사용자가 직접 고른 AI를 유지한다. 선택이 없으면 이미 인증된 AI를 먼저 보여주고, 한 가지 CLI만 로그인할 수 있으면 해당 공식 로그인 단계를 보여준다. 프로그램 화면에서 Codex·Claude 중 하나를 선택한 뒤 AI 연결로 이동하면 그 선택을 따른다. 실제 로그인은 해당 버튼을 눌러 시작한다.

Antigravity CLI는 매니페스트와 설치 파일을 받을 때 일시적인 통신 오류를 같은 준비 요청에서 각각 최대 두 번 재시도한다. 설치 파일은 SHA-512 검사와 버전 실행을 통과해야 게시하며, 끝까지 준비되지 않으면 같은 프로그램 화면에서 Antigravity만 선택해 다시 준비한다.

## Cloudflare 외부망 연결

서비스 계정에서 Cloudflare 외부망 연결을 열고 「Cloudflare 공식 화면 함께 열기」를 누릅니다. 헬프데스크는 공식 가입 페이지와 Cloudflare One 대시보드의 주소를 확인한 뒤 페이지 내용을 읽기 전에 사용자에게 제어를 넘깁니다. 약관, 인증 및 플랜과 결제정보는 공식 화면에서 직접 처리합니다.

지원이 끝나면 Mac 화면 연결 안내로 돌아갑니다. 터널의 `Healthy`와 iPhone의 셀룰러에서 화면 열기·클릭은 각각 확인합니다. [Cloudflare One 공식 설정](https://developers.cloudflare.com/cloudflare-one/setup/)

## 사람에게 넘길 때

공식 로그인 안내는 현재 주소에서 확인한 서비스에만 표시합니다. 등록하지 않은 주소나 주소를 읽을 수 없는 화면에서는 로그인을 멈추고, 해당 서비스의 공식 페이지를 다시 열어 현재 화면을 확인하게 합니다. 이 경우 브라우저 화면 내용과 쿼리는 읽거나 기록하지 않습니다.

일반 헬프데스크 대화는 응답을 평문으로 보여줍니다. 직접 클릭해야 하는 경우 어느 창을 볼지, 화면 안에서 찾을 섹션, 「버튼 이름」을 순서대로 안내합니다. 앱에서 해당 동작의 승인 버튼이 있을 때 일반 상담에서도 그 버튼으로 안내할 수 있습니다.

Mac에서 헬프데스크가 개인 포털 설정이나 iPhone QR 설정으로 이어질 때는 호출창을 설정 뒤에 둡니다. 설정을 닫으면 호출창의 원래 순서를 복원합니다. 기존 통화와 호출창은 같은 창에서 유지합니다.

공통 안내 카드는 내장 브라우저나 에고라이트 창으로 시선을 안내합니다. 알려진 외부 화면에는 섹션과 버튼 이름도 표시합니다. 앱 안에서는 실제 로그인·파일 선택·적용 버튼을 강조합니다. 공식 인증과 서비스 약관 동의는 사용자가 해당 서비스 화면에서 진행합니다.

레이아웃이 바뀌어도 검토된 경로에서 현재 화면의 버튼 역할과 이름을 읽습니다. Workspace API의 기존 버튼 이름이 달라지면 연결한 AI가 안전한 후보 이름만 검토합니다. 모델이 고른 이름을 현재 화면에서 다시 확인한 뒤 직접 눌러야 할 위치를 안내합니다. 사람이 진행했다는 응답을 받아도 API 사용 상태는 실제 화면에서 다시 확인합니다.

내장 브라우저는 사람에게 넘길 버튼 하나를 확인했을 때 해당 탭의 실제 요소에 「직접 클릭」 테두리와 화살표를 최대 20초간 표시한다. 표시에는 마우스·키보드·포커스·스크롤 동작이 없다. 페이지 내용·위치가 바뀌거나 직접 조작, 탭 전환, 재개, 중지, 종료 시 즉시 지운다. 버튼이 겹치거나 화면 밖에 있거나 비밀·결제·로그인 화면이면 기존 카드에서 다음 단계를 확인한다. 그리기 응답을 기다리는 동안 관찰 또는 탭만 바뀌면 원래 실행의 제어권을 사람에게 넘기고 화살표를 지운다. 사용자가 이미 제어권을 받았거나 새 실행·새 grant가 활성화됐다면 그 소유 상태를 보존한다. 에고라이트는 기존 카드 안내를 사용한다.

아젠투지브라우저의 Google Cloud 새 프로젝트 양식에서 이름을 입력하고 「만들기」 버튼 하나를 확인하면 그 프로젝트 이름으로 승인 요청을 표시합니다. 승인 요청은 현재 지원 단계와 브라우저 관찰에 묶입니다. 화면이나 제어권이 바뀌면 사용자에게 수동 경로를 안내합니다. 승인하면 한 번 클릭하고 생성 알림에서 프로젝트를 선택하도록 안내합니다. Console에서 선택한 프로젝트를 확인한 뒤 같은 프로젝트에 API를 준비합니다.

## 검증

- `tests/helpdesk-assist.test.ts`·`tests/helpdesk-assist-control-races.test.ts` → `helpdesk-contracts`.
- 화면: `tests/helpdesk-assist-ui.mjs`(Codex 작성, Chromium/WebKit × 390/1120) — 매니페스트 상한(96) 때문에 `tests/helpdesk-ui.mjs` 끝에서 이어 실행.
- 직접 클릭 표시: `bun tests/helpdesk-handoff-pointer.e2e.mjs`는 격리 Chromium의 실제 요소 좌표와 사람의 클릭·스크롤·탭 전환·인계 해제, 애매하거나 민감한 화면의 표시 억제를 검사한다.
- 호출창 순서: 격리 Vite 빌드에서 `bun tests/helpdesk-qr-window-layer.e2e.mjs <dist>`로 헬프데스크, QR 설정, 닫기까지의 네이티브 창 요청을 Chromium과 WebKit에서 검사한다.
- 실기(컴퓨터 유즈)는 사람이 컴퓨터 유즈를 켜고 Control에서 승인한 뒤에만. shell·Playwright·에고 API로 대신 누른 결과를 컴퓨터 유즈 성공으로 보고하지 않는다.

## 일반 AI 상담의 연결 확인과 답변

- 일반 상담의 Codex 연결 확인은 모델 목록을 검사한 같은 CLI에서 공식 로그인 상태를 읽습니다. 신규 프로필에는 계정 연결을 안내합니다. 사용자에게 실제 답변이 표시되면 상담이 동작한 것으로 확인합니다.
- 상담은 현재 질문 전체, 들어갈 수 있는 최근 대화, 질문과 관련된 설명서 항목을 Codex 입력의 32KiB 한도 안에서 보냅니다. 한도는 JSON 줄바꿈과 한글을 포함한 UTF-8 바이트 기준입니다. 기본 FAQ는 전체 설명서를 사용합니다.
- 설치본에서 실패했던 기존 폴더 등록 질문을 1호 Mac에서 다시 보냈습니다. 수정 소스의 격리 컴파일 사이드카가 공식 로그인 상태와 같은 질문의 실제 Codex 답변을 반환했습니다. 새 프로필에선 계정 연결 필요를 확인했습니다.

## DEV에서 배운 절차를 배포본에 반영

「장기기억에서 가져오기」가 등록 폴더를 확인하지 못하면 Finder에서 해당 폴더의 장기기억 설정 파일을 열 수 있는지 확인합니다. 클라우드에만 있는 파일은 이 기기에 내려받은 뒤 「등록 상태·추가 계획 확인」을 다시 실행하세요. 프로젝트 목록에 등록이 나타나고 같은 장기기억이 열리면 복원을 확인한 것입니다.

AgentsToZ DEV에서 실기나 회귀 검사로 확인한 가입, 계정·도구 등록, 연결 확인, 오류 복구 절차가 바뀌면 `src/helpdeskDevGuides.ts`의 같은 안내를 개발 변경과 함께 갱신한다. 안내마다 증거를 확인할 프로젝트 소스 경로와 앱에서 누를 버튼을 기록한다. 다음 앱 빌드에서 같은 안내가 기본 FAQ와 상담 프롬프트에 포함된다. 실제로 연결이 끝나는 조건과 사람이 직접 하는 인증 단계를 적는다.

원격 Teams의 `REMOTE_TEAMS_CONSENT_REQUIRED`와 등록 미확인 안내는 커뮤니티 기기 등록부터 이어 간다. FAQ의 「커뮤니티 입장·승인 열기」는 등록 창을 연다. 사람이 Viewer에서 「Teams 작업」을 등록하고, 받는 기기의 허용 프로젝트를 저장한 뒤 보내는 기기에서 양쪽 조회 결과를 확인한다.

Antigravity 연결 질문에서 「AI별 MCP 사용 설정 열기」는 기존 아젠투지 설정의 연결 목록만 연다. 추가 계정과 이 Mac의 설정을 함께 쓸지는 사람이 고른다. Antigravity CLI는 대화형 `/mcp` 목록과 같은 대화의 읽기 전용 프로필 응답으로 각각 확인한다.

Hermes는 「AI 공통 지침」의 아젠투지 연동을 적용한 뒤 「AI별 MCP 사용 설정」의 Hermes 행에서 등록한다. 사용할 프로필에서 `hermes mcp test agentstoz_use`가 연결·도구 조회를 확인하며, 실제 프로필 응답은 별도로 확인한다. 커뮤니티에 가입하기 전 Teams 조회는 등록·승인 안내를 표시한다.

Hermes 첫 실행의 「Help improve Hermes?」에서는 사람이 열린 워크룸의 사용 통계 항목을 직접 고른다. 워크룸 메시지 전달은 이 메뉴가 열린 동안 수신 세션에 입력을 보내지 않는다. 재현한 화면의 맨 아래 탐색 안내와 세 개의 선택지를 함께 확인한다. 메뉴를 닫고 입력칸이 나타나면 `/status`에서 모델·공급자를 보고 실제 답변으로 연결을 확인한다.

Mac의 「앱 설정 → 계정 → AI 로그인 계정 → Hermes 로그인」에서 Claude·Codex의 「등록 계정으로 Hermes 사용」을 연다. 등록 계정을 고르고 Hermes OAuth를 연결한 뒤 브라우저에서 같은 계정으로 승인한다. 「상태 확인」에서 전용 프로필의 공급자 로그인 상태를 확인한 다음 「이 계정으로 Hermes 열기」를 누른다. 표시된 등록 계정과 브라우저에서 승인한 계정이 같은지는 사용자가 승인 화면에서 확인한다. 등록 CLI와 기본 Hermes의 자격 증명은 복사하지 않는다. Antigravity는 Hermes에 직접 연결되는 공급자 OAuth가 없다.

프로젝트와 워크트리의 「omher 앱」은 공식 터미널 목록에서 같은 폴더의 활동 중인 oh-my-hermes 터미널을 찾아 열기를 요청한다. 해당 터미널이 없으면 아젠투지에서 전체 경로가 표시된 창이 열린다. 「폴더 경로 복사하고 omher 열기」를 누르고 omher의 New terminal에서 해당 폴더를 고른다. omher의 터미널 그룹에 그 폴더가 표시되는지 확인한다. 선택한 계정의 oh-my-hermes는 「이 계정으로 OMH 터미널 열기」로 바로 시작한다. omher 데스크톱 안에서 쓰려면 「omher 앱에서 사용 → 명령 복사하고 omher 열기」를 누른 뒤 새 Terminal에 붙여넣는다. 명령에는 전용 Hermes 홈 경로와 공급자 선택만 들어간다. 이 계정은 그 명령으로 시작한 OMH 터미널에 적용된다.

프로젝트 상세의 「omher 봇」과 「omher에서 폴더 열기」에서 이 Mac의 Hermes 프로필을 고를 수 있다. 「실행 명령 복사하고 omher 열기」를 누른 뒤 omher의 New terminal에서 Terminal을 골라 붙여넣으면 선택한 프로젝트 또는 워크트리에서 그 프로필로 OMH가 시작된다. 다음 실행에도 그 프로필을 기본으로 쓰려면 「이 프로젝트에 등록」을 누른다. 목록은 로컬 프로필 이름만 읽으며 로그인과 대화는 Hermes가 관리한다. omher 1.3.7의 외부 링크는 기존 터미널만 열 수 있어 새 터미널에서 붙여넣는 단계가 필요하다.

「omher 앱」 옆 ▾에서 「Claude Code」나 「Codex」를 고르면 같은 폴더의 그 AI 터미널(`omher ls --json`의 `cli`가 `claude`/`codex`, 활동 중, 폴더 정확 일치)만 찾아 연다. 없으면 아젠투지가 omher에서 직접 만든다(`src/omherNewTerminal.ts`): omher를 앞에 열고, 서명된 번들 도우미 `agentstoz-codex-accessibility-helper omher-new-terminal --app <omher.app> --folder <절대경로> --agent claude|codex`(`src-tauri/native/codex-accessibility-helper/omher_terminal.c`)가 omher 자체의 New terminal(+) → 폴더 칩 → 최근 폴더 항목 → AI 항목을 **AX press로만** 누른다(키·포인터 이벤트·값 쓰기 없음 — 예전 시험의 ⌘V/Return이 omher의 터미널 입력칸으로 들어간 적이 있다). 누르기 전마다 사람 입력 2초 정지(Hands 규칙), 앞 창 확인, 모달 없음, 이미 열린 런처는 사람 것이라 건드리지 않음, 다른 기기 목록(원격)이면 거절. 결과는 도우미 출력이 아니라 `omher ls --json`의 **새 id 행**(그 AI, 그 폴더)으로만 판정하고 8초 안에 보이면 그 터미널을 연다(토스트 「omher에 <프로젝트>의 새 Codex 터미널을 만들어 열었습니다.」). 같은 폴더+AI는 한 번만 돌고(두 번째 클릭은 합류), 서로 다른 요청도 omher 런처 하나를 공유하므로 차례로 돈다. 결과를 모르면 자동 재시도 없이 30초 동안은 `omher ls`만 다시 본다. 대상 폴더가 omher 최근 목록(최대 5개 + 홈, WKWebView localStorage `omher.sessions.recent` — 밖에서 넣는 공식 수단이 없어 건드리지 않는다)에 없거나 권한·사람 입력·화면이 예상과 다르면 예전 「omher에서 폴더 열기」 3단계 창이 열리고 맨 위 한 줄에 이유가 나온다(「omher 최근 폴더에 없어 자동으로 만들지 못했습니다.」 등, `omherAutoCreateReasonText`). 「Choose folder…」(NSOpenPanel)는 키가 필요해 절대 누르지 않는다. ▾ 없이 누른 버튼은 예전처럼 OMH 터미널을 먼저 찾는다. 이 요청만 응답 한도가 60초다(앱 프록시·웹 둘 다). 자동 만들기는 **실기기 확인 전**(손쉬운 사용 권한이 앱 번들의 것으로 잡히는지, WKWebView 트리가 `AXEnhancedUserInterface` 없이 보이는지, + 다시 누르기로 런처가 닫히는지, 트리 12000 노드 한도) — 공개 안내(`src/helpdeskDevGuides.ts`)에는 아직 넣지 않았다.

배포용 항목에는 다른 사용자에게도 적용되는 절차와 판정 기준만 넣는다. 계정 주소, 자격증명, 기기·프로젝트의 실제 경로, DEV 장기기억 원문과 VOC 본문은 각자의 저장소에 남긴다. 배포 지식에 담을 레시피나 링크는 공식 화면과 현재 앱 동작을 확인한 뒤 소스 리뷰에서 검토한다.
Apple Silicon용 DMG에 아젠투지브라우저를 포함하려면 고정 버전 CEF SDK를 `CEF_PATH`에 지정하고 `bun build-macos.ts --dmg --embedded-browser`로 빌드한다. 이 구성은 macOS 13 이상에서 동작한다. DMG는 브라우저와 Screen을 포함해 최종 서명한 앱으로 완성한다. 일반 DMG에서는 헬프데스크가 내장 브라우저를 사용할 수 없다고 안내하며, 사용 가능한 브라우저가 있으면 선택하거나 「직접 따라하기」로 돌아갈 수 있다.

내장 Chromium은 처음 브라우저 페이지를 열 때 초기화한다. 기본 창, 설치 안내, 브라우저 사용 가능 여부와 빈 탭 조회는 Chromium을 시작하지 않는다. 그 뒤 macOS 키체인 확인이 나타나면 해당 브라우저 작업에서 처리한다. 브라우저가 초기화에 실패하면 열기 요청에 오류를 반환하며 앱의 다른 첫 설정은 사용할 수 있다.

내장 Chromium은 앱 웹뷰와 나란한 macOS 뷰에 그려진다. 헬프데스크 내에서 스크롤하면 앱이 스크롤 영역에 보이는 부분만 네이티브 브라우저에 배정한다. 영역 밖에서는 숨기고, 다시 스크롤해 돌아오면 같은 페이지를 표시한다. `tests/workroom-browser-owned-requests.mjs`의 17번이 위아래 잘림, 숨김, 복귀 시 네이티브 프레임을 검사한다.

프로젝트에 저장한 Google 계정은 플랫폼 CLI 설정의 「읽기를 확인할 Google 서비스」에서 서비스별로 확인한다. 각 요청은 선택한 계정의 Drive 신원을 먼저 대조한다. 파일형 서비스는 Drive에서 접근 가능한 기존 파일 하나를 찾고 해당 서비스 자체가 같은 ID를 반환해야 성공이다. 샘플 파일 없음, 서비스 호출 실패, 계정 변경은 완료로 표시하지 않는다. 키체인 대기 후에는 원래 요청의 결과를 조회한다. 확인용 응답 본문과 파일 ID는 화면·영수증에 넣지 않는다.

Google이 검사한 서비스의 읽기 범위 부족을 구조화된 오류로 반환하면, 같은 프로젝트와 계정의 결과에 「Gmail 읽기 권한 추가」처럼 서비스 이름이 붙은 항목을 표시한다. 항목을 열면 검사한 이메일과 부족한 읽기 범위가 표시된다. 계속 사용할 다른 읽기 범위를 고르고 「같은 Google 계정으로 승인하기」를 눌러 공식 Google 동의 화면을 연다. 다른 Google 계정으로 돌아온 응답은 연결하지 않는다. 승인으로 추가되는 인증 항목은 기기 기본값과 현재 프로젝트의 연결을 유지한다. 사용자가 새 항목을 골라 「프로젝트에 연결」을 누른 뒤 같은 서비스를 다시 읽어 결과를 확인한다.

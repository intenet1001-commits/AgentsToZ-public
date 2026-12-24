# CLI 계정 관리

워크룸에서 Codex CLI·Claude Code·Antigravity CLI(agy)의 복수 로그인 프로필과 프로젝트·CLI별 기본 계정을 관리한다. Codex 앱·Claude Desktop·Antigravity 앱 로그인은 별도이며 이번 범위에 포함되지 않는다.
agy 추가 계정은 2026-11-14부터 **macOS에서만**, 그리고 **이 Mac 안에서만** 고른다 — 아래 「Antigravity 추가 계정」. Hermes는 여전히 이 Mac 로그인(`hermes auth`)만 쓴다.

## 사용

1. 워크룸에서 프로젝트와 Codex 또는 Claude를 선택한다.
2. **계정 관리 → 계정 추가**에서 이름을 입력한다.
3. **공식 로그인**을 눌러 호스트 PC의 제공자 화면에서 인증한다. 최초 로그인과 만료 후 재인증은 사용자가 완료한다.
4. **새 작업 계정**을 선택한다(드롭다운 또는 목록의 **새 작업에 사용**). 목록에 「새 작업에 사용 중」·「열린 세션」 표시가 붙는다. 새 작업부터 적용되고, 열린 세션은 사람이 바꾸라고 할 때까지 원래 계정을 유지한다.
4-1. 열린 세션을 바꾸려면 **이 세션을 이 계정으로**(또는 드롭다운 선택 직후의 확인)를 누른다 — 아래 「열린 세션을 다른 계정으로」.
5. 원격 선택은 호스트의 **이 기기의 워크룸 작업 허용**에서 해당 프로젝트와 **CLI 계정 선택**을 별도로 허용한다.

**이 Mac 원래 로그인**(`host-default`)은 기존 환경을 사용하는 호환 선택지다. 기존 계정을 로그아웃시키거나 인증 파일을 옮기지 않는다. 로그인·사용량·대화 기록은 계정마다 독립적이고, 설정은 아래 「이 Mac 설정 함께 쓰기」를 따른다. **목록에서 제외**는 새 실행과 기본 선택을 해제하며 로그인 파일·기록은 보존한다. 제공자 세션 폐기는 제공자의 공식 관리 화면에서 수행한다.

## 세 곳, 한 목록 — 이 Mac 기본과 프로젝트별 선택 (2026-11-13)

같은 계정 목록을 세 곳에서 다룬다(`src/AiLoginAccounts.tsx`, 「다른 계정 OAuth를 복수로 관리하는 기능은 안보이는데」에 대한 답).

| 곳 | 하는 일 |
|---|---|
| **앱 설정 → 계정 → AI 로그인 계정** | 계정 추가·공식 로그인·상태 확인·설정 함께 쓰기·제외, 그리고 CLI별 **이 Mac 기본** (2026-11-14에 「AI」에서 「계정」 묶음으로 옮김) |
| **프로젝트 화면 → AI 로그인 계정** | 그 프로젝트의 계정, 또는 「이 Mac 기본 따르기」 |
| **워크룸 → 새 작업 계정** | 위와 같은 프로젝트 선택 + 열린 세션 옮기기(기존) |
| 헬프데스크 「AI 연결」 → 「계정을 여러 개 쓰려면」 | 앱 설정과 같은 화면(열 때만 읽는다) |

새 작업이 쓰는 계정은 **프로젝트의 선택 > 이 Mac 기본 > 이 Mac 원래 로그인** 순으로 정해진다(`CliAccountStore.selected`). 프로젝트가 「이 Mac 원래 로그인」을 고른 것도 자기 선택이라 이 Mac 기본보다 앞선다. 「이 Mac 기본 따르기」(`accountId:null`)만 자기 선택을 지운다.
- 저장은 같은 `selections` 맵에 프로젝트가 만들 수 없는 키(`sha256(["agentstoz:mac-default", agent])`)로 둔다 — 레지스트리 형식·한도(2,048)는 그대로이고, 옛 빌드는 이 키를 모르는 선택 하나로 읽는다.
- 관리 요청 셋: `defaults {agent,targetIds≤256}`(읽기, requestId 없음), `mac-default {agent,accountId,requestId}`, `project {agent,targetId,accountId|null,requestId}`. 추가 계정은 워크룸 선택과 같은 규칙으로 **공식 로그인 확인(`signed-in`) 뒤에만** 기본이 된다. `project`는 등록 프로젝트만 받는다(`resolveAiTerminalRegisteredTarget`).
- 응답의 `defaults`는 로컬 관리 경로에만 실린다. 휴대폰·워크룸 DTO(`CliAccountSelection`·`CliAccountSummary`)에는 키를 더하지 않았다 — `selection()`이 이미 프로젝트가 실제로 쓸 계정을 `selectedAccountId`로 알려 준다.
- 계정을 목록에서 제외하면 그 계정을 가리키던 선택이 모두 지워지므로 이 Mac 기본도 함께 「이 Mac 원래 로그인」으로 돌아간다.
- 제한 실행(대직 등)은 여전히 호스트 계정만 쓴다 — 이 Mac 기본도 물려받지 않는다.
- **터미널에서 친 CLI와 한 폴더·여러 프로젝트 (2026-11-24).** 터미널 심(`ai-exec`)은 폴더만 안다. 같은 폴더가 프로젝트 여러 개로 등록돼 있으면(포트가 있는 행은 합쳐지지 않는다 — 한 폴더에 서버 여러 개) 폴더의 계정은 **그 프로젝트들이 고른 계정 하나**다(`aiCliLocalTargets`·`aiCliFolderTarget`, `src/platformCliCommand.ts`). 아무도 고르지 않았으면 이 Mac 기본, 한 계정만 골랐으면 그 계정, **서로 다른 계정**을 골랐으면 어느 쪽으로도 시작하지 않고 멈춘다(「이 Mac 원래 로그인」을 고른 것도 선택이다). 워크룸은 행 ID로 시작하므로 영향이 없다.
  - 고치기 전에는 행이 둘이면 선택과 무관하게 「현재 폴더의 프로젝트 등록이 중복되어 있습니다」로 **항상** 거절했다 — 이 Mac 어디에든 계정 선택이 하나라도 있으면 그 폴더에서는 `claude`·`codex`가 터미널에서 아예 열리지 않았고, 안내는 등록을 고칠 수 없는 「AI 로그인 계정」 화면을 가리켰다. 검증: `tests/platform-cli-everywhere.test.ts`(실제 런처로 `ai-exec`).
- **이름과 「이 Mac 기본으로」 (2026-11-14, 「복수 로그인을 해두는데 디폴트를 설정하는 기능」).** 호스트 선택지는 원래 「이 Mac 기본 로그인」이었다. 그 이름 때문에 드롭다운이 기본을 정하는 곳으로 읽히지 않았다(사용자는 이미 Codex 기본을 골라 두고도 그 기능을 찾았다). 그래서 이름을 **「이 Mac 원래 로그인」** 으로 바꿨다(세 화면 `AiLoginAccounts`·`CliAccountPicker`·`AccountSets` 모두, 영어는 「This Mac’s own login」). 「기본」은 이제 이 Mac 기본 하나만 뜻한다. 앱 설정의 줄 이름 아래에 「이 Mac 기본」을 적었고, 「계정 관리」의 각 계정에 **「이 Mac 기본으로」**(로그인된 계정만 누를 수 있다) 또는 「✓ 이 Mac 기본」을 붙였다. 드롭다운과 같은 `mac-default` 요청이다. 프로젝트 화면에는 붙이지 않는다. macOS에서 CLI 계정 전환을 적용하면 새 터미널의 `codex`·`claude`·`agy`도 같은 우선순위를 따른다. 환경에서 직접 지정한 활동 프로필과 워크룸이 이미 정한 계정은 그대로 쓴다.
- Antigravity는 macOS에서 Codex·Claude와 같은 줄로 나온다(Windows에서는 줄이 없다). Hermes는 안내 한 줄뿐이다(`hermes auth`).

## 계정 세트 — 여러 계정을 한 번에 바꾸기 (2026-11-14)

회사와 개인 계정을 번갈아 쓰거나 프로젝트마다 다른 계정 조합이 필요할 때 쓴다. 늘 같은 계정을 쓴다면 건너뛰어도 된다.

1. **앱 설정 → 계정 → 계정 세트 → 현재 계정으로 세트 만들기**를 누른다.
2. 「개인」이나 「회사」처럼 이름을 붙이고 함께 쓸 계정을 골라 **세트 저장**을 누른다. 계정 전환은 적용할 때 이뤄진다.
3. 한 프로젝트에만 쓰려면 **프로젝트 화면 → 계정 세트**에서 선택한다. 기기 기본 계정과 포함된 서비스 CLI 로그인을 바꾸려면 **이 Mac에 적용**을 누른다.

설계는 `docs/design/account-vault-2026-11-14.md` §3.
- 저장: `cli-accounts-v1/account-sets.json`(0600, 폴더 검사는 `cliAccountsRoot` — 레지스트리와 같은 함수). `{version:1, sets:[{id,name,members,updatedAt}]}`,
  세트 16개·이름 40자, 이름은 대소문자 무시 중복 금지. **계정 이름표(ID)만** 둔다 — 로그인 정보는 없다(`src/accountSetsStore.ts`).
- 멤버 키는 `ai:codex|ai:claude|ai:agy|cli:github|cli:vercel|cli:supabase|cli:google-workspace`. AI는 워크룸 계정 ID(`host-default`·`acct_…`),
  서비스는 프로젝트 연결이 받는 ID(`pcli_default`·`pcli_<uuid>`·`pcli_gh_<login>`)만 받는다 — Supabase의 해시 프로필(`native:…`)은 이 Mac 전환에만 있어 세트에 못 넣는다.
  빠진 멤버는 **적용할 때 그대로 둔다.**
- 요청: 기존 로컬 전용 `/terminals/accounts`에 `sets`·`set-save {set:{id,name,members}}`·`set-delete {id}`를 더했다(관리자보다 먼저 가로챈다). 저장은
  클라이언트가 만든 세트 ID로 하는 upsert, 삭제는 없는 세트도 성공 — 답을 잃은 요청을 다시 보내도 세트가 둘이 되지 않는다.
- **적용은 새 경로가 아니다.** 화면이 멤버마다 손으로 고를 때와 같은 요청을 차례로 보낸다(`src/AccountSets.tsx`): 이 Mac은 `mac-default`·`native-switch`·
  gws `set-default`, 프로젝트는 `project`·`bind`(팀·프로젝트 ID는 보존). 이미 같은 것은 보내지 않고, 결과를 멤버마다 보여 준다(「✓ 2개 바꿈 · 5개는 이미 같음」,
  실패는 CLI 이름과 이유). 되돌리지 않고, 결과를 모르는 요청은 다시 보내지 않는다 — 끝나면 목록을 다시 읽는다.
  이 Mac에 적용할 때 「이 Mac 계정 따르기」(`pcli_default`) 멤버는 바꿀 대상이 없어 「이 Mac 로그인 그대로」로 센다.
- 「현재 계정으로 세트 만들기」는 확인한 계정으로 편집기를 미리 채운다. GitHub는 이 Mac의 `gh` 로그인(`pcli_gh_…`), AI는 이 Mac 기본(없으면 「이 Mac 원래 로그인」)이다.
  GitHub는 같은 로그인이 기존 로그인·아젠투지 연결 두 ID로 보일 수 있어 **로그인 이름으로** 같은지 본다.
- 프로젝트의 「계정 세트」 줄은 세트 이름, 모두 이 Mac을 따르면 「이 Mac 따르기」, 어느 세트와도 다르면 「직접 고름」을 보인다. 「이 Mac 따르기」를 고르면 AI는
  `accountId:null`, 서비스는 `pcli_default`로 되돌린다. 세트 적용 뒤에는 아래 두 접힘(CLI 계정·AI 로그인 계정)을 다시 읽고, 거기서 손으로 고르면 세트 줄을 다시 읽는다.
- 앱 설정은 프로젝트 화면 위에 열리므로, 세트 저장·삭제·적용은 같은 창에 알리고(`agentstoz-account-sets-changed`) 열려 있는 세트 줄이 다시 읽는다.
- 원격·MCP에는 아직 세트를 싣지 않았다(휴대폰 DTO·MCP 도구 변화 없음).
- 검증: `tests/account-sets.test.ts`(요청 정규화·upsert·0600·이름 중복·16개·링크/권한 거절), `tests/account-sets-ui.mjs`(Chromium·WebKit × 390·1120, 실제 처리기 +
  가짜 CLI·키체인: 세트 저장 → 이 Mac 전환·복귀 → 프로젝트 적용·「이 Mac 따르기」 → 삭제; 테스터 `platform-cli-screen`에 묶음).

## 이 Mac 설정 함께 쓰기

추가 계정은 다른 사람이 아니라 다른 로그인이다. 이것이 없으면 계정 폴더가 비어서 MCP(아젠투지 포함)·지침·스킬·플러그인·훅이 없다(1호 NHUX Codex 실측). 새로 추가하는 계정은 처음부터 함께 쓰고, 기존 계정은 행의 **이 Mac 설정 함께 쓰기 / 설정 따로 쓰기**로 바꾼다(열린 세션의 계정은 닫은 뒤에).

- 공유 항목은 이 Mac 파일로의 **링크**다(`src/cliAccountSetup.ts`). Codex: `config.toml`·`AGENTS.md`·`hooks.json`·`skills`·`plugins`·`rules`·`prompts`. Claude: `CLAUDE.md`·`settings.json`·`skills`·`plugins`·`agents`·`commands`·`output-styles`·`hooks`·`keybindings.json`. 이 Mac 폴더는 명시적 `CODEX_HOME`/`CLAUDE_CONFIG_DIR`(계정 저장소 밖), 없으면 `~/.codex`·`~/.claude`다.
- Claude의 사용자 MCP는 계정 신원과 같은 `.claude.json`에 있어 그 파일은 링크하지 않는다. 실행마다 `mcpServers`만 계정 폴더의 `agentstoz-shared-mcp.json`(0600)으로 옮겨 `--mcp-config`로 넘긴다(가변 인자라 CLI 자체 인자 **앞**에 둔다).
- 켤 때 계정의 자기 파일은 `.agentstoz-own-setup/`에 보관하고, 끌 때 링크만 지우고 되살린다. 계정이 원래 가진 항목은 덮어쓰지 않는다.
- 저장소는 링크된 `config.toml`·`settings.json`을 **정확히 이 Mac 파일을 가리키고, 사용자 소유이며 그룹·기타 쓰기 권한이 없을 때만** 허용한다. 다른 곳을 가리키는 링크는 예전처럼 거부한다.
- 실측(Codex 0.167.0, Claude Code 2.1.319): Codex는 링크된 `config.toml`을 통해 쓴다(`codex mcp add`가 링크를 유지). Claude는 링크된 `CLAUDE.md`·`skills/`를 읽는다.
- 설정 상태는 로컬 관리 응답(`/accounts`)의 별도 `setup` 맵으로만 오간다. `CliAccountSummary`·원격 DTO에는 키를 더하지 않았다.

## Antigravity 추가 계정 (2026-11-14)

「워크룸에 클로드코드 코덱스는 있지만, '안티그래비티'는 계정설정할 권한이 없는데」에 대한 답. 정본 `src/cliAccountAgy.ts`.

**왜 폴더만으로는 안 되나(실측, agy 1.4.7).** agy의 로그인은 macOS Keychain 항목 하나(service `gemini`, account `antigravity`)이고, agy는 키체인 인자 없이 `/usr/bin/security`로 읽고 쓴다 — 그래서 한 Mac의 모든 agy가 같은 로그인을 본다. `ANTIGRAVITY_GEMINI_DIR` 등 문서화된 설정은 이 항목을 옮기지 않는다. 옮기는 것은 `HOME`이다: Security 프레임워크가 기본 키체인·검색 목록을 `$HOME/Library/Keychains/login.keychain-db`에서 정한다. `list-keychains -s`·`default-keychain -s`는 그 HOME에서 유지되지 않았다.

**설계.** 추가 agy 계정 = 계정 폴더를 HOME으로 쓰는 agy + 그 폴더 안의 자기 키체인.
- `<계정>/Library/Keychains/agentstoz-agy.keychain-db`를 64자리 무작위 암호로 만든다. 암호는 이 Mac의 진짜 Keychain(Bun.secrets, service `com.agentstoz.cli-account-keychain.v1`, 이름 = 계정 ID)에 **먼저** 저장한 뒤 키체인을 만든다(write-ahead). 평문 대체 저장은 없다 — OS 저장소를 못 쓰면 실패한다.
- `set-keychain-settings`(옵션 없음) = 스스로 잠기지 않음. `login.keychain-db`는 그 파일로의 **상대 링크**다. ⚠️ 처음부터 `login.keychain-db` 이름으로 만든 키체인은 한 번 잠긴 뒤 맞는 암호로도 다시 열리지 않았다(errSecAuthFailed, 실측) — 링크 이름을 바꾸지 말 것.
- 상태 확인·로그인·실행 **직전마다** `security -i`의 stdin으로 `unlock-keychain`한다(암호는 argv·환경·파일에 없다). 실패는 출력 `returned <code>`·`security:` 줄로 판정하고, 실패하면 agy를 그 계정으로 띄우지 않는다 — 잠긴 키체인은 사람에게 「"agentstoz-agy" 키체인 암호를 입력하세요」 창을 띄우는데, 그 암호는 사람이 정한 적이 없다.
- 폴더·파일 검사: `Library`·`Keychains`는 우리 소유 0700 실폴더, 키체인 파일은 우리 소유·링크 1개·그룹/기타 쓰기 없음, 링크가 다른 곳을 가리키면 거절(「키체인이 바뀌었습니다」). 파일은 있는데 암호가 없으면 「목록에서 제외한 뒤 다시 추가」로 멈춘다. 진짜 login 키체인·검색 목록·환경설정 plist는 건드리지 않는다(실측 불변).
- HOME은 agy 자신에게만 바뀐다: 계정 폴더에 만든 `.zshenv`·`.bash_profile`·`.bashrc`·`.profile`이 진짜 HOME(과 ZDOTDIR)을 되돌린 뒤 사람의 파일을 읽는다(zsh -c/-lc/-ilc, bash -lc 실측). ⚠️ `/bin/sh -c`는 계정 폴더를 HOME으로 둔다. git은 `GIT_CONFIG_GLOBAL`로 진짜 `~/.gitconfig`를 쓴다.
- 환경: 물려받은 `GEMINI_API_KEY`·`GOOGLE_API_KEY`·`GOOGLE_GENAI_*`·`GOOGLE_CLOUD_*`·`GOOGLE_APPLICATION_CREDENTIALS`·`AGY_ADC_AUTH`·`ANTIGRAVITY_*`와 다른 제공자 토큰·sidecar capability·SSH_*·BROWSER·ZDOTDIR을 지운다. `AGY_CLI_DISABLE_AUTO_UPDATE=1`.
- 상태 확인 = `agy models`(약 2초, 네트워크). 「id<TAB>이름」 목록 + exit 0이면 로그인, 「Please sign in」이면 로그아웃, 그 밖은 알 수 없음. 키체인을 열지 못하면 agy를 부르지 않고 「알 수 없음」.
- **공식 로그인은 터미널 창에서 한다** — agy 로그인 화면은 TTY가 필요하다. 계정 폴더를 HOME으로 한 agy를 Terminal에 열고(`openTerminalWithCmd`, 명령에 자격·암호 없음), 앱은 4초마다 상태를 확인해 로그인되면 끝낸다(취소·10분 제한). 로그인 뒤 터미널 창은 사람이 닫는다.
  - 처음 열 때 macOS가 AgentsToZ의 터미널 제어를 요청할 수 있다. 사용자가 승인하면 열린 Antigravity 터미널의 「Google OAuth」에서 공식 Google 계정 화면으로 이어진다. 브라우저에 코드가 표시되면 이 로그인 요청을 연 터미널의 코드 입력란에 붙여넣고 Enter로 제출한다. 코드가 거절되면 같은 터미널에서 새 Google OAuth 요청을 시작한다.
  - **계정 폴더는 그 로그인 세션에만 신뢰한다(2026-11-23, 사용자 결정).** 터미널이 계정 폴더에서 열리므로 agy는 Google 로그인 직후
    그 폴더를 프로젝트로 보고 「Do you trust the contents of this project?」를 물었다 — 사람에게는 뜻 없는 숨은 앱 폴더라 어색했다
    (그날 두 계정 모두 Yes, 각 `settings.json`의 `trustedWorkspaces`에 그 폴더가 남았다). 이제 로그인 명령 끝에
    `--settings '{"trustedWorkspaces":["<계정 폴더>"]}'`를 붙인다. agy 1.5.15 실측: 빈 폴더에서 질문이 사라지고, `settings.json`은
    바이트 단위로 그대로다(세션 전용·저장 안 함). 그 폴더 하나만 넣는다 — 프로젝트 폴더의 신뢰는 사람이 정한다.
  - 카드 문구: 로그인이 끝나면 「…로그인하세요. 자동으로 확인합니다」를 결과(「✓ 「이름」 로그인을 확인했습니다. 터미널 창의 Antigravity는
    닫아도 됩니다.」 또는 확인 실패 안내)로 바꾼다(`src/cliAccountLoginCopy.ts`, 앱 설정과 워크룸 계정 고르기 공통). 로그인이 끝난 직후
    관리자는 `checkedAt`을 비운 채 계정 확인을 한 번 더 하므로, 그 답(`checkedAt`)이 올 때까지 기다린다 — 그 순간을 결과로 읽으면
    「확인하지 못했습니다」가 잘못 나온다(실측, 화면 검사).
- **이 Mac이 신뢰한 폴더를 추가 계정도 그 세션 동안 신뢰한다(2026-11-23, 사용자 결정).** 추가 계정은 자기 HOME과 자기 `settings.json`을 가지므로,
  새 계정을 이 Mac 기본으로 고른 뒤에는 사람이 오래전에 신뢰한 모든 프로젝트에서 agy가 「Do you trust the contents of this project?」(Yes / No, exit)를
  다시 물었다. 이제 추가 계정으로 agy를 띄울 때(워크룸·터미널 심 — `CliAccountManager.#launch`) `--settings '{"trustedWorkspaces":[…]}'`를
  붙인다(`agySharedTrustArgs`). agy 1.5.15 실측: 도움말이 「Settings for this session only, never saved」이고, 이 값은 파일의 목록을 **대체한다**
  (파일이 신뢰한 폴더에서 그 폴더를 뺀 목록을 주면 물었다) — 그래서 **계정 자신의 목록 + 이 Mac 목록**을 준다. 하위 명령 앞에 와도 된다
  (`agy --settings … mcp list` exit 0). 두 파일 중 하나라도 못 읽거나(JSON 객체가 아님, 1 MiB 초과, 절대 경로가 아닌 항목), agy 설정 위치가
  `ANTIGRAVITY_APP_DATA_DIR`·`ANTIGRAVITY_CONFIG_REL_DIR`로 옮겨졌거나, 이 Mac이 더할 것이 없으면 붙이지 않는다(계정 목록을 잃지 않게).
  이 Mac 로그인 자체에는 붙이지 않는다. 어느 쪽도 신뢰하지 않은 폴더는 여전히 묻는다. 검사: `tests/cli-account-agy.test.ts`.
- 「이 Mac 설정 함께 쓰기」: `~/.gemini/config`의 `GEMINI.md`·`mcp_config.json`·`hooks.json`·`skills`·`plugins`를 계정의 `.gemini/config`에 링크한다. `config.json`과 agy 자체 상태는 링크하지 않는다.

**이 Mac 안에서만.** 계정은 이 Mac의 앱 설정·프로젝트 화면·워크룸에서 고른다.
- 옛 휴대폰·다른 Mac의 정규화기는 `agent:'agy'` 계정을 담은 세션 목록 전체를 거절하므로, 밖으로 나가는 세션 요약에서 agy의 `accountId`·`accountLabel`을 뺀다(`outgoingSummary`). 원격(authority)의 agy 계정 목록·선택 요청은 거절한다(「Antigravity 계정은 그 Mac에서 직접 고릅니다」). `CLI_ACCOUNT_REMOTE_AGENTS = ['codex','claude']`.
- MCP 계정 도구(`list/select_workroom_account`)의 agent 목록은 그대로 codex·claude다(계약 변경 없음). 팀 작전 팀원이 이름으로 고르는 계정도 Codex·Claude만이다(`teamLaunchSupport`·`readTeamAccountChoices`) — agy 팀원은 계정을 이름으로 고르지 않고, 그 워크룸 대상의 선택(없으면 이 Mac 기본)을 따른다(`CliAccountManager.launch`의 `store.selected`).
- 열린 agy 세션의 계정은 옮기지 않는다 — agy 대화는 계정 폴더 사이로 이어지지 않는다. 새 작업 계정을 고른 뒤 새 세션을 연다. 대화 이어 열기도 codex·claude만.
- Windows는 지원하지 않는다(화면에 줄이 없고, 서버도 계정 추가를 거절한다).

**검증 범위.** `tests/cli-account-agy.test.ts`: 판정·환경 정리·실제 zsh/bash로 HOME 복원·키체인 write-ahead와 stdin 전용·잠금/링크/권한 거절·**실제 macOS 키체인으로 만들기→잠그기→열기**(CI·비 macOS 건너뜀)·관리자 추가/확인/macOS 전용·터미널 로그인 감시·설정 공유·워크룸 서비스(계정 폴더 HOME, 키 제거, 요약에 계정 없음, 사용 중 제외 거절, 열린 세션 이동 거절, 원격 거절). 실제 Google 계정 두 개로 agy 로그인·모델 요청을 해 보지는 않았다 — 사람이 한 번 공식 로그인해 확인해야 한다.

## 열린 세션을 다른 계정으로

「다시 시작」(`resumeFrom`)에 `accountId`를 실어 보낸다 — Mac 전용(원격은 거절). 대화는 이어진다.

- 각 계정은 대화를 자기 폴더에 둔다(Claude `projects/<slug>/<id>.jsonl`, Codex `sessions/YYYY/MM/DD/rollout-…`). 새 계정 폴더의 같은 자리에 원본 파일로의 **링크**를 만든 뒤 그 계정으로 이어 연다(`src/cliAccountConversation.ts`). 실측(가짜 로컬 모델 서버, Claude 2.1.319·Codex 0.167.0): 둘 다 링크로 전체 기록을 이어 받고 원본 파일에 덧붙였으며 링크는 링크로 남았다.
- **복사하지 않는다**: '내가 한 말'·장기기억 관찰의 이벤트 ID가 (파일, 줄)이라 복사본은 이전 요청을 두 번 수집한다. 수집기는 링크 항목을 건너뛰므로 원본만 한 번 읽힌다.
- 링크는 **옛 세션을 닫기 전에** 만든다 — 대화 파일을 못 찾으면 「계정을 바꾸지 않았습니다. 세션은 그대로입니다」로 멈춘다. 그 자리에 다른 파일이 있으면 지우지 않고 `.replaced-<시각>`으로 옮긴다.
- 새 계정의 환경은 이전 계정의 환경이 아니라 호스트 기본 환경에서 만든다. 같은 계정으로의 「다시 시작」은 아무것도 링크하지 않는다.
- AI가 아직 답하는 중이면 확인창이 그 사실을 먼저 말한다.

## MCP

- `agentstoz_use_list_workroom_accounts(portId, agent)` 또는 `target=ops`: 등록 이름·캐시된 인증 상태·프로젝트 기본 선택 조회.
- `agentstoz_use_select_workroom_account(portId, agent, accountId, requestId)`: 인증 확인 후 이후 작업의 기본 선택 변경.
- `agentstoz_use_start_workroom_session(..., accountId?)`: 등록 계정으로 실행. 생략 시 프로젝트 기본 선택. `reuse=true`는 같은 계정의 실행 중인 세션만 재사용.

새 변경에는 새 요청 ID를 쓰고 같은 의도의 재시도만 같은 ID를 재사용한다. 이전 선택 재전송이 이후 선택을 되돌리지 않는다. 등록·로그인·이름 변경·목록 제외는 로컬 관리 경로에만 있다.

## 인증과 권한

앱 데이터의 `cli-accounts-v1/registry.json`에는 메타데이터만 저장한다. 계정 경로는 서버가 생성한 UUID로 만든다. POSIX 루트·계정 폴더는 `0700`, 레지스트리는 `0600`이다. 심볼릭 링크, 계정 폴더 inode 변경, 노출된 인증 파일과 잘못된 레지스트리는 거부하고 자동 덮어쓰지 않는다. Windows는 사용자 프로필 접근 제어를 따른다.
계정 폴더가 바뀌어 새 워크룸이 열리지 않으면 **새 작업에 이 Mac 원래 로그인 사용**으로 이 프로젝트의 해당 CLI 계정만 바꿀 수 있다. 작업 시작은 다시 직접 누른다. 같은 서비스 로그인이 필요하면 계정 관리에서 새 계정을 추가하고 공식 로그인한다.

추가 Codex는 전용 `CODEX_HOME`과 공식 `file` 저장 방식을 쓴다. 이는 암호화된 OS vault가 아니며 사용자 전용 파일 권한으로 보호한다. Claude는 전용 `CLAUDE_CONFIG_DIR`와 `auth login --claudeai`를 쓴다. macOS에서 CLI가 디렉터리별 Keychain 항목을 관리하며 공식 파일 fallback도 해당 프로필에 남는다. Console/API 인증은 추가 프로필 범위에서 제외한다. 알 수 없는 인증 방식은 로그인 성공으로 표시하지 않는다.

명시적 프로필은 상속된 OpenAI/Anthropic 토큰·대체 제공자 설정·sidecar capability를 제거한다. 로그인 출력·이메일·토큰·경로는 HTTP/MCP/원격 DTO에 포함하지 않는다. 공식 로그인은 한 번에 하나이며 취소, 10분 제한, 출력 상한, 정상 호스트 종료에서 소유 프로세스 트리를 정리한다. 새 실행은 인증 검사 뒤 실행 직전에 로그인·프로필·프로젝트·원격 권한을 재검증한다.

로컬 API는 기존 Agent Runtime capability 뒤의 정확한 `POST /api/agent-runtime/terminals/accounts`다. 원격 목록·선택은 기존 암호화 terminal envelope 안에서 등록 프로젝트를 다시 해석하고 `account.select`를 검사한다. 원격 등록·로그인·임의 경로·환경·credential 입력은 없다. 대직의 제한 실행은 기존 호스트 계정을 유지한다.

## 기록과 자원

기존 ‘내가 한 말’ 동의와 장기기억 관찰은 확인된 추가 프로필의 기록 폴더도 찾는다. 계정들은 기존 수집 바이트 예산, 최신 Codex 96개 후보, 장기기억 2 MiB 헤더 읽기·후보 제한을 공유한다. 계정별 타이머·AI 호출을 추가하지 않는다. CLI 선택은 기억 정리 제공자의 별도 동의·정책을 변경하지 않는다.

최대 24개 프로필, 2,048개 프로젝트·CLI 선택, 24시간의 최대 512개 변경 영수증으로 제한한다. 보관된 계정·원본 기록을 용량 때문에 삭제하지 않는다. 로그인 조회는 진행 중이고 관리 화면이 보일 때만 실행한다. 화면을 닫아도 로그인·실제 작업은 유지된다.

## 검증 범위

`tests/cli-accounts.test.ts`, `tests/cli-accounts-api.test.ts`, `tests/cli-account-observers.test.ts`는 이 Mac 기본·프로젝트 따르기·재시도·제외 시 해제·로그인 전 거절, 저장·재시도, 인증 격리, 원격 권한 회수, 로그인/실행 경합, 세션·재시작, MCP 재사용과 기록 수집을 검증한다. API는 실제 sidecar·MCP 어댑터·PTY에 가짜 인증을 연결한다. UI fixture: `bun tests/fixtures/cli-accounts-ui-server.ts`.

현재 Mac의 Codex CLI 0.160.0·Claude Code 2.1.296는 빈 전용 프로필의 읽기 전용 검사에서 모두 `signed-out`을 반환했다. 설정 공유·대화 이어 열기는 위 절의 버전으로 가짜 모델 서버에서만 실측했다(실제 두 계정 로그인 아님). 브라우저 검사 `bun tests/cli-accounts-ui.mjs`(Chromium·WebKit × 390·1120, `CLI_ACCOUNTS_UI_ONLY=<엔진-폭>`로 하나만)는 선택 표시·목록에서 선택·설정 전환, 그리고 앱 설정의 이 Mac 기본이 선택 없는 프로젝트의 워크룸에 보이고 프로젝트 화면에서 「이 Mac 원래 로그인」·「따르기」로 바꾸는 흐름을 포함한다 — 관리 화면을 열 때 목록 전체를 다시 그리면 WebKit에서 입력 중인 이름이 사라졌다(실측 ~30%), 그래서 열 때는 설정 맵만, 바뀌었을 때만 갱신한다. 기존 사용자 로그인과 모델 요청은 실행하지 않았다. 실제 두 계정 로그인·token refresh, 설치 앱·개인 인터넷 원격 연결, Windows/Linux 인증은 별도 실기 검증 대상이다.

공식 근거: [Codex 인증](https://learn.chatgpt.com/docs/auth), [Codex 상태 위치](https://learn.chatgpt.com/docs/config-file/config-advanced#config-and-state-locations), [Claude Code 복수 계정·인증 저장](https://code.claude.com/docs/en/authentication).

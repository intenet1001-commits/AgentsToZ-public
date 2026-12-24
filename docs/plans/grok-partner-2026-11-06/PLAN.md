# Grok Bot 파트너 연결 — Grok Bot이 아젠투지 MCP로 OPS·프로젝트와 대화한다 (2026-11-06)

상태: **1단계(명령 다리)·2단계(Grok Bot 한 줄) 구현, 설치본 2525에 들어 있다(8.3절, 2026-11-08 읽기 전용 실측). Grok Bot이 실제로 다리를 돌린 것은
아직 표시용 영수증으로만 추정한다(8.3절). 3단계 실사용은 미실기.** 처음 초안(같은 날)은 xAI의 Grok Build CLI를 대상으로 썼는데, 사용자가 말한
「그록봇」은 이 Mac에 이미 깔린 **Grok Bot 데스크톱 앱**이었다(「여기에 이미 그록봇은 설치되어있잖아」, 화면으로 확인). 이 판은 Grok Bot 기준으로
다시 썼고, Grok Build는 9절의 다른 길로 남긴다.

## 1. 요청과 범위

- 「같은 결로 그록봇 계정을 아젠투지와 파트너로 연결하는 기능도 고려해보자」 → 「Grok 맞아, 설계 문서부터 써줘」
- 「유즈로 만든 봇은 제약이 많을거같으면 안해도됨, 그록봇 연결이나 고민해보자」 → USE 워크룸 봇과 「작업공간 소스」 메뉴바는 **하지 않음**.
- 「그록봇이 오피에스나 프로젝트와 대화하는거지, 엠씨피로 되어있으니까」
- 「사실 아젠투지 엠씨피가 그록봇에서 작동만되면 되는거지」
- 「이렇게 만들어뒀을때 연결하거나 아예 기능으로 그록봇에 아젠투지가 열리면서 엠씨피 연동이 되게하는게 가능하면 그렇게 하거」
  (Grok Bot에 「아젠투지」라는 봇을 만들어 둔 화면)
- 「여기는 아젠투지 3호니 3호를 엠시피로 그록봇으로 연결하는 기능과 실기테스트를 해봐」

그래서 범위는 **Grok Bot → `agentstoz_use` MCP → OPS·프로젝트** 한 방향이다. 반대 방향(OPS가 Grok을 팀원으로 띄움)은 하지 않는다.

## 2. Grok Bot에 대해 확인한 것

이 Mac(아젠투지 3호)에서 본 것과 docs.x.ai Grok Bot 문서에서 가져온 것이다. 앱 내부(`app.asar`)는 열어 보지 않았다.

- 앱: `/Applications/Grok Bot.app`, 번들 `com.anysphere.sand` 0.78.1(11-06) → 0.79.2(11-08 실측)(Anysphere 서명 Electron 앱). URL 스킴 `grokbot`·`sand`가 등록돼 있다.
- **봇은 Cursor의 클라우드 컴퓨터에서 돈다.** 그래서 이 Mac의 stdio MCP 서버도, `localhost` 주소도 봇에 붙지 않는다.
- 맞춤 MCP는 두 가지로만 더한다: **공개 URL**, 또는 **클라우드 컴퓨터에서 도는 명령**. 「아젠투지」 봇에 서비스를 붙이려 하자 봇이
  `https://...` 주소를 달라고 했다(사용자 화면, 11-06·11-07 두 번).
  - 문서 원문(computer-and-apps): "A Bot can also add an MCP server that isn't in the catalog, by URL or by a command that runs on
    its computer" — 「its computer」는 봇의 클라우드 컴퓨터다. "Bots reach remote MCP servers from Cursor's servers"(security).
  - 인증은 OAuth다: "OAuth tokens are held on Cursor's connector backend". 고정 헤더·Bearer 토큰 칸은 Grok Bot 문서에 없다.
  - 사설망 주소는 승인을 먼저 묻는다고 적혀 있지만, 요청은 Cursor 서버에서 나가므로 3호의 LAN·Tailscale 주소에는 닿지 않는다.
    Grok 커넥터 문서는 localhost·사설 주소를 거절하고 ngrok·cloudflared 터널을 쓰라고 한다(custom-mcp-tunneling).
  - **그래서 3호의 아젠투지 MCP에는 지금 줄 URL이 없다.** 이 MCP는 stdio 프로그램(`~/.agentstoz/bin/agentstoz-use-mcp`)이고 HTTP 전송이
    없다. 이 Mac의 cloudflared(`~/.cloudflared/agentstoz-screen-*`)는 Screen 사설망 커넥터라 이 용도로 쓰지 않는다.
- **「이 컴퓨터에서 실행」(Execution on this computer)**: 봇이 이 Mac에서 명령을 돌리고 파일을 읽는다. 승인 단계는
  「매번 묻기」(기본)·「항상 허용」·「허용 안 함」이고, 승인 카드에 실행할 명령이 그대로 보인다.
- 루틴은 Slack·이메일·웹훅·X 같은 **바깥 신호로도 시작된다.** 「항상 허용」이면 남이 보낸 글이 이 Mac의 명령이 될 수 있다(프롬프트 주입).
- 설정 파일 `~/.grokbot/settings.json`에 `mcpBoxServers`(비어 있음)·`localToolPermission` 등의 키가 있다(키 이름만 봤고 값과 자격 파일은 읽지 않았다).
  **이 파일의 계약은 공개돼 있지 않다 — 앱이 쓰지 않는다.**

## 3. 설계 — 명령 다리

Grok Bot이 이 Mac에서 할 수 있는 일은 「명령 실행」이므로, MCP 서버에 **한 번 부르고 끝나는 명령**을 더했다(`39c5ac0f`,
`src/agentstozUseCallCommand.ts`). 모든 AI가 쓰는 고정 런처(`~/.agentstoz/bin/agentstoz-use-mcp`)가 그대로 진입점이다.

```
cd / && '<고정 런처>' call <도구> '<JSON 인자>'     # 도구 하나. 표준 출력 = 도구 결과 JSON
cd / && '<고정 런처>' call <도구> - <<'JSON'        # 작은따옴표가 든 인자는 표준 입력으로
cd / && '<고정 런처>' tools [<도구>]                 # 목록 / 한 도구의 입력 스키마
cd / && '<고정 런처>' instructions                  # 모든 AI가 initialize에서 받는 규칙 원문
cd / && '<고정 런처>' skill [--client <이름>]       # Grok Bot 같은 셸 에이전트에 줄 상시 지침(이 Mac의 런처 경로가 박힘)
                                                   # --client를 주면 모든 call 줄에 그 이름표가 붙는다(11-08, 2525 런처는 모름)
```

- 각 명령은 서버 자신의 요청 처리기를 지난다(`initialize` → 요청 하나). 도구·지침·호스트 검사가 다른 AI와 **같다.**
- 종료 코드: 0 완료, 1 도구·서버가 오류를 냄(그 JSON은 표준 출력에), 2 명령줄이 틀림(서버에 아무것도 가지 않음).
- `cd /`는 빼면 안 된다 — 실행 폴더의 `.env`를 읽지 않게 하는 에이전트 런타임 가드와 같은 이유다.
- 폼(elicitation)을 띄울 상대가 없으므로, 폼을 띄우는 도구는 폼을 못 받는 클라이언트에게 하듯 답한다.

### 3.1 권한 — 새 권한이 없다, 그리고 승인은 사람 몫이다

- 이 다리는 셸 이상의 권한을 더하지 않는다. 같은 사용자의 아무 프로세스나 이미 같은 서버를 띄울 수 있다. 아젠투지 쪽 경계(외부 메시지·파괴적
  동작의 사람 승인, 결과 모르는 요청 미재전송)는 서버·앱이 강제하므로 부른 AI와 무관하게 그대로다.
- 앱은 Grok Bot의 승인 단계를 바꾸지 않는다. **「아젠투지」 봇은 「매번 묻기」를 권한다** — 바깥 신호로 시작된 루틴이 아젠투지 명령을 승인 없이
  돌리지 않게 하기 위해서다. 파일 기반 차단 같은 것은 셸을 가진 봇에게 경계가 되지 못하므로 만들지 않는다.
- `skill` 지침은 바깥(Slack·이메일·X·웹훅)에서 온 요청으로는 이 명령을 돌리지 말라고 적는다. 지침은 경계가 아니라 기본 습관이다.

### 3.2 「기능으로 열리면서 연동」— 앱이 할 것 (2단계, 구현)

구현(2026-11-07): `src/grokBotConnection.ts`(판정·연결 글·복사·열기), `src/GrokBotConnectionRow.tsx`(아젠투지 설정 →
「AI별 MCP 사용 설정」의 Grok Bot 한 줄, 그 칸을 펼칠 때만 읽음), `GET`·`POST /api/control-profile/grok-bot`,
`call --client grok-bot`과 `src/agentstozCallReceipts.ts`(앱 데이터의 `agentstoz-call-receipts.json`, 이름표마다 마지막 호출 하나 —
도구 이름·성공·시각만, 인자·결과 없음). 연결 글은 ① URL 질문에 「없음 — 이 컴퓨터에서 실행」으로 답하고 ② 지침을 「AgentsToZ」 스킬로
저장하게 하고(Grok Bot 문서: 스킬은 봇에게 저장을 시켜 만든다) ③ `get_control_profile` 한 번으로 확인하게 한다.
설치된 런처가 `skill`에 지침을 찍지 못하면(옛 서버는 빈 출력·종료 0) 「업데이트 필요」로 보고 버튼을 막는다.
이 판정은 계속 인자 없는 `skill`로 한다 — 2525 런처는 `skill --client`에 사용법 오류(종료 2)를 내므로 그것으로 물으면 멀쩡한 런처를 「업데이트 필요」로 본다.

사용자가 바란 것은 「연결 버튼 → Grok Bot에 아젠투지가 열리고 바로 된다」다. 공개 계약이 없는 `~/.grokbot/settings.json`을 고치지 않고 할 수 있는 만큼:

- 「AI 연결」에 **Grok Bot 한 줄**: 상태 한 줄 + 버튼 하나 + 다음 할 일 한 문장(간단한 설정 UI 원칙).
  - 판정: `/Applications/Grok Bot.app`(또는 `~/Applications`)이 있고 번들 ID가 `com.anysphere.sand`인지, 설치된 런처가 `call`을 아는지
    (인자 없는 `skill`이 지침 표식 `# AgentsToZ on this Mac`을 찍는지 — 옛 서버는 종료 0·빈 출력이라 종료 코드로는 못 가린다).
  - 버튼 「Grok Bot에 연결」: `skill` 원문을 클립보드에 넣고 Grok Bot을 앞으로 가져온다. 다음 할 일 문장: 「아젠투지 봇의 지침에 붙여 넣고,
    '이 컴퓨터에서 실행'을 켜세요(매번 묻기 권장)」.
  - 「연결됨·확인됨」은 실제 호출이 있었을 때만: `call`이 `--client grok-bot` 같은 **표시용** 이름으로 마지막 호출 시각을 남기고, 그것을 보여 준다.
    표시용이지 권한이 아니다(같은 Mac의 아무 프로세스나 같은 이름을 쓸 수 있다).
- 하지 않음: Grok Bot 설정 파일 쓰기, 앱 내부 해석, 승인 단계를 「항상 허용」으로 바꾸기, 앱이 `~/.grokbot`을 만들기.

### 3.2.1 여러 Mac — 한 Mac에 붙이면 커뮤니티 전체가 된다 (2026-11-07)

사용자: 「그록봇을 특정맥(예를들어 아젠투지3호)에 쉽게 연결하는 프로세스를 만들어둬, 추후 다른맥들도 연결할거니까 … 아젠투지자체가 커뮤니티가
있으니 다른 맥의 아젠투지도 쉽게 제어가능하게될거고」

- **Mac마다 스킬 하나**: Grok Bot의 개인 스킬은 모든 봇이 함께 쓰는 한 서고라서, 이름을 `AgentsToZ · <기기 이름>`으로 한다(기기 이름은
  portal.json `deviceName`, 예: 아젠투지 3호). 같은 Mac을 다시 연결하면 같은 이름의 스킬을 새 내용으로 바꾸게 한다. 스킬 제목·문장도 그 Mac을
  이름으로 부르고, 여러 컴퓨터에서 명령을 돌릴 수 있는 봇에게 그 Mac을 고르게 하며, Mac을 말하지 않았는데 스킬이 여럿이면 묻게 한다.
  기기 이름이 기본값(「이 Mac의 AgentsToZ」)이면 상태 줄이 이름을 정하라고 말한다.
- **확인은 Mac마다**: 영수증은 명령이 실제로 돈 Mac의 앱 데이터에 남는다 — 그 Mac의 Grok Bot 줄만 「확인됨」이 된다.
- **다른 Mac은 연결하지 않아도 된다**: 스킬에 커뮤니티 경로를 넣었다 — `list_ops_devices`로 정확한 endpointId를 고르고
  `submit_ops_request`→`wait_ops_request`(중단되면 같은 ID로 `get_ops_request_result`, 새 requestId로 다시 보내지 않음), 모든 Mac에 한 질문은
  `ask_community_ops`→`wait_community_ops`. 받는 Mac의 OPS AI가 그 Mac의 기억으로 일한다. 사람이 다른 Mac을 말할 때만 쓴다.
- 그래서 다른 Mac을 Grok Bot에 **직접** 붙이는 것은 그 Mac에서 「이 컴퓨터에서 실행」을 쓰고 싶을 때만이다(그 Mac에 Grok Bot 앱 필요).

**새 Mac 연결 절차**(사람이 하는 일, 각 Mac에서 한 번)
1. 그 Mac에 Grok Bot 앱을 깔고 같은 계정으로 로그인한다. 「설정 → 컴퓨터 → 이 컴퓨터」의 「이 컴퓨터에서 실행」은 「매번 묻기」.
2. 아젠투지를 명령 다리가 든 빌드로 올리고, 기기 이름을 정한다(예: 아젠투지 1호).
3. 아젠투지 설정 → 「AI별 MCP 사용 설정」 → Grok Bot 「Grok Bot에 연결」 → Grok Bot 대화창에 붙여 넣고 보낸다.
4. 봇이 스킬을 저장하고 확인 명령 하나를 청하면, 승인 카드의 명령을 보고 이번만 허용한다. 줄이 「실제 호출 확인됨」이 되면 끝.

### 3.3 공개 URL — 나중 (만들면 필요한 구성)

봇이 URL을 물으면 지금 답은 「URL 없음 — '이 컴퓨터에서 실행'으로 `skill`의 명령을 쓴다」다. 봇의 MCP 목록에 아젠투지를 올리려면
아래가 모두 필요하고, 인터넷에서 이 Mac을 조작하는 새 경계가 생긴다.

1. **HTTP 전송**: MCP 서버에 Streamable HTTP(`POST /mcp`)를 더한다. `127.0.0.1`에만 묶고 처리는 같은 `handleAgentsToZUseMcpRequest`.
2. **공개 HTTPS**: cloudflared 빠른 터널(`cloudflared tunnel --url http://127.0.0.1:<포트>` → `https://….trycloudflare.com/mcp`)은
   재시작마다 주소가 바뀌어 봇에서 지우고 다시 더해야 한다. 고정 주소는 Cloudflare에 도메인이 있는 이름 있는 터널이 필요하다.
3. **인증**: Grok Bot이 문서로 밝힌 것은 OAuth뿐이다 → MCP 인가 규격(OAuth 2.1·동적 클라이언트 등록)과 이 Mac에서 사람이 승인하는 화면.
   비밀 경로(URL에 토큰)는 더 약하다 — URL이 Cursor 쪽에 저장된다.
4. **도구 범위**: 전체 121개를 열지 않는다. 읽기·OPS 요청(`submit_ops_request`→`wait`) 정도로 좁히고 컴퓨터 유즈·셸·워크룸 키·삭제는 뺀다.
   루틴은 바깥 신호로도 시작되기 때문이다.
5. **켜고 끄기**: 기본 꺼짐, 앱에서 상태 한 줄 + 버튼 하나. 이 Mac이 꺼져 있거나 잠자면 닿지 않는다.

명령 다리로 「3호에서 작동만 되면」이라는 요구는 채워진다. URL은 Grok Bot을 휴대폰·다른 기기에서 쓰면서 3호를 부를 때 필요해진다.

## 4. 단계

| 단계 | 할 일 | 끝난 기준 | 상태 |
|---|---|---|---|
| 1 | 명령 다리(`call`·`tools`·`instructions`·`skill`) | 단위·통합 테스트, 이 Mac의 실제 앱에 `list_projects` | **끝(39c5ac0f)** — 테스트 12개 통과, 실제 54개 프로젝트 |
| 1-실기 | Grok Bot 「아젠투지」 봇이 「이 컴퓨터에서 실행」으로 같은 명령을 돌림 | 봇의 답에 실제 결과가 나옴 | **추정만** — 3호 영수증 `grok-bot` · `agentstoz_use_computer_session` · 2026-11-07T11:52:11Z(표시용, 증명 아님). 새 확인 호출(`get_control_profile`)과 봇의 답으로 확정해야 한다(8.3절) |
| 2 | 「AI 연결」의 Grok Bot 한 줄(3.2) | 판정·버튼·확인 표시 회귀 | **구현** — 설치본 2525. 11-08 화면 흐름 결함 4개를 고쳤다(8.3절, 미설치) |
| 3 | 실사용: OPS 질의(`submit_ops_request`→`wait`), 프로젝트 워크룸 지시, `#프로젝트` 참고 | 세 흐름 각각 실제 결과까지 | 남음 |

설치된 앱 2525(3호, 2026-11-08 실측)부터는 고정 런처(`~/.agentstoz/bin/agentstoz-use-mcp` → 2525 번들 바이너리)가 명령 다리를 안다 —
`skill`이 2,849바이트(첫 줄 `# AgentsToZ on this Mac`)를, `tools`가 125줄을 찍는다. 그래서 실기는 워크트리 `bun` 경로가 아니라 `skill`·연결 글이 적는
런처 경로 그대로 한다. (예전 2371 런처에는 `call`이 없어 워크트리 소스를 `bun`으로 돌렸다 — 8.1절.)

## 5. 지키는 규칙

- 설정은 연결이 아니다 — 실제 호출이 있어야 「확인됨」.
- 다른 앱의 설정 파일을 쓰지 않는다. 승인 단계를 대신 풀지 않는다.
- 결과를 모르는 요청은 다시 보내지 않는다 — 같은 requestId로 확인한다(`skill`에 적혀 있다).
- 계정 토큰을 환경 변수·명령줄에 싣지 않는다. 이 다리는 토큰을 쓰지 않는다(인가는 이 Mac의 OPS 프로필 접근 파일).

## 6. 남은 위험

- 「항상 허용」으로 바꾼 봇은 바깥 신호로 시작된 루틴이 아젠투지 명령을 돌릴 수 있다. 앱은 막지 못한다 — 사람에게 알린다.
- 봇이 긴 결과(`list_projects`는 수십 KB)를 요약하면서 틀릴 수 있다. 지침은 「도구 결과에 있는 것만 보고」라고 적는다.
- **아젠투지 컴퓨터 유즈가 Grok Bot에 글자·키를 넣지 못하던 것**(`focus-unverifiable`, 8절)은 가드에 대체 경로를 넣어 고쳤다(8.2절). 다만 서명된
  Control 빌드로 실제 입력이 들어가는지는 아직 확인하지 않았다. 2단계 버튼은 컴퓨터 유즈에 기대지 않는다.

## 7. 출처

- Grok Bot 보안·로컬 실행 — https://docs.x.ai/grok-bot/security
- xAI Remote MCP — https://docs.x.ai/developers/tools/remote-mcp
- Grok Bot 앱 연결·맞춤 MCP — https://docs.x.ai/grok-bot/computer-and-apps (2026-11-07 읽음)
- Grok 커넥터 터널 — https://docs.x.ai/grok/connectors/custom-mcp-tunneling (Grok 커넥터용, Grok Bot은 언급 없음)

## 8. 실기 확인 (아젠투지 3호, 2026-11-06)

- 셸에서 워크트리 소스: `call agentstoz_use_list_projects '{}'` → 종료 0, `projectCount: 54`. `get_control_profile`(표준 입력 인자) → 종료 0,
  `state: ready`. 없는 도구 → 종료 1과 `Unknown AgentsToZ USE tool.`, 깨진 JSON → 종료 2. `tools` 121줄, `instructions` 13,973바이트.
- Grok Bot 「아젠투지」 봇에 시험 문장을 넣는 데서 막혔다. 아젠투지 컴퓨터 유즈(전체 Mac, 상시 허용)로 Grok Bot을 앞으로 가져오고 입력칸을 누르는 것은
  됐지만, 글자 입력(`type-text`)과 키(`key`)가 모두 `focus-unverifiable`로 거절됐다.
  - 원인(AX 메타데이터만 읽어 확인, 값은 읽지 않음): Grok Bot은 처음에 접근성 트리가 꺼져 있다. `AXManualAccessibility`를 켜자 트리가 생기고
    (요소 133개, 포커스된 `AXTextArea` 하나 — 보안 입력 아님) 그래도 **앱 차원의 `AXFocusedUIElement`는 값이 없다**(-25212).
    `ScopedOSGuard.focusedElement`는 앱 차원 값만 보므로 확인할 수 없어 거절한다. 검사를 우회하지 않았다.
  - 고칠 곳(제안, 이 브랜치에서 고치지 않음): 앱 차원 값이 없을 때 앞 창(`AXFocusedWindow`)에서 지금의 제한된 탐색(`focusedTextDescendant`)으로
    「포커스된 보안 아닌 텍스트 칸이 정확히 하나」를 찾는 대체 경로. 보안 검사이므로 따로 검토한다. → 2026-11-07 사람이 승인해 고쳤다(8.2절).
  - 클립보드를 잠시 빌려 「편집 → 붙여넣기」 메뉴 클릭으로 넣으려던 중, 다른 에이전트(Codex 앱의 「앱 열고 기본 기능 실기 테스트」)가 같은 화면에서
    다른 앱을 띄워 실기를 시작했다. 화면을 다투지 않으려고 물러났고 클립보드는 그대로 되돌렸다.
  - 27분 뒤(사람 입력 27분 없음, Codex 프로세스 CPU 0%) 다시 했다. 메뉴 막대 「Edit」 클릭은 `target-unavailable`로 거절됐고,
    입력칸 오른쪽 클릭은 **문맥 메뉴(Paste 포함)를 실제로 열었지만** 영수증은 `human-takeover`(`refusal.idleMs` 30, `sincePostMs` 31,
    직전 `idleMs` 600000)였고 grant가 `halted`·`owner: human`이 됐다. 직전 10분 동안 입력이 없었으므로 **자기가 보낸 포인터 사건을 사람 입력으로
    본 오탐으로 보인다**(추정 — 다른 증거는 없다). 규칙대로 다시 보내거나 접근을 다시 요청하지 않았다. 클립보드는 되돌렸고, 켰던
    `AXManualAccessibility`도 껐다. Grok Bot에는 문맥 메뉴가 열린 채 남았다.
  - **결론(11-06): Grok Bot이 이 명령을 실제로 돌린 것은 아직 확인하지 못했다.** 사람이 Control에서 컴퓨터 유즈를 다시 넘겨 주거나, 시험 문장
    (3절 `call agentstoz_use_list_projects`)을 「아젠투지」 봇에 넣으면 이어서 승인 카드와 결과를 확인한다. → 11-08 현재 상태는 8.3절.

### 8.1 2단계 실측 (2026-11-07)

- (당시 기준 — 지금은 8.3절) 이 Mac의 실제 Grok Bot(`/Applications/Grok Bot.app`, 번들 ID 일치)을 찾았다. 설치된 런처(빌드 2371)로는 `needs-update`(옛 서버가
  `skill`에 빈 출력), 워크트리 서버를 가리키는 시험용 런처로는 `ready`. 같은 시험 런처로 `call agentstoz_use_get_control_profile`은
  `success: true`, `state: ready`.

### 8.2 컴퓨터 유즈로 처음 연결하기 — 가드 대체 경로 (2026-11-07, 사람 승인)

「Grok Bot 연동하기」를 컴퓨터 유즈로 하려면 AI가 Grok Bot 입력칸에 글을 넣을 수 있어야 한다. 막던 것은 가드였다(8절). 승인을 받고 고쳤다.

- 무엇을 바꿨나(`native/computer-use`): 앱 자신의 포커스가 비면 같은 pid의 앞 창 아래에서 「포커스된 비보안 텍스트 칸이 정확히 하나」를
  찾는다(요소 1024개·1초). 예전 컨테이너 탐색과 같은 `FocusSearch`를 쓰고, 그 밖의 경우는 예전처럼 거절한다. Electron 트리는 세션이 켜고
  최대 3초 기다리며(실측 약 2초), 세션이 멈추면 끈다. 계약: `native/computer-use/SCOPE-CONTRACT.md`, 노트: `docs/claude/computer-use.md`.
- 실측(3호, 읽기 전용 드라이버, 값·입력 없음): 켜고 2112ms에 `AXTextArea` 하나, 요소 133개. 끈 값(`false`)도 확인했다.
- AI가 할 순서(사람이 컴퓨터 유즈를 Grok Bot이나 전체 Mac으로 넘겨 준 뒤): ① 사람이 「Grok Bot에 연결」을 누른다(글 복사·Grok Bot 열기 —
  아젠투지 창은 컴퓨터 유즈의 대상이 아니다). ② AI가 Grok Bot을 관찰하고 입력칸을 누른다. ③ `⌘V` 키로 붙인다 — 연결 글이 4,280바이트라
  `type-text` 한도(4,000)를 넘는다. ④ 보내기 키. ⑤ **명령 승인 카드는 사람이 누른다**(「이번만 허용」, 「매번 묻기」 권장). 컴퓨터 유즈로 누르지 않는다.
- 남은 것: 서명된 Control 빌드를 설치한 뒤 위 순서를 실제로 돌려 본다(이 브랜치는 빌드·설치를 하지 않는다). Chromium이 pid로 보낸 키나
  `kAXSelectedTextAttribute` 쓰기를 무시하면 관찰로 드러난다. 그것이 확인되기 전에는 연결 행 문구에 컴퓨터 유즈를 적지 않는다.

### 8.3 설치본 2525와 화면 흐름 고침 (2026-11-08)

**실측(3호, 읽기 전용).** 설치본 `/Applications/AgentsToZ_byCS.app`은 2525. 고정 런처로 `skill` → 종료 0, 2,849바이트, 첫 줄 표식 있음.
`tools` → 125줄. `skill --client grok-bot` → 종료 2(2525는 모름). Grok Bot 0.79.2. 실제 영수증 파일(`agentstoz-call-receipts.json`, 168바이트)에는
`grok-bot` 하나 — `agentstoz_use_computer_session`, ok, 2026-11-07T11:52:11.609Z. 감사에서 같은 날 이 Mac의 Claude·Codex 기록에 그 호출이
없었으므로 Grok Bot이 돌렸을 가능성이 크지만, 영수증은 같은 사용자의 아무 프로세스나 쓸 수 있는 **표시용**이라 증명이 아니다.
**Grok Bot이 「이 컴퓨터에서 실행」으로 다리를 돌리고 결과를 답한 것은 여전히 미확인이다**(이 작업은 Grok Bot을 조작하지 않았고 `~/.grokbot`을 읽거나 쓰지 않았다).

**고친 것(이 브랜치, 아직 빌드·설치 전).**
1. 이미 「확인됨」인 줄에서 「다시 연결」을 누르면 버튼이 그대로라 다시 복사만 했고, 어제 영수증이 새 확인 호출을 가렸다 → 누른 시각을 기억해
   그 시각 이후의 성공 호출이 보일 때까지 「연결 확인」으로 두고, 펼쳐져 있는 동안 5초마다 최대 3분 스스로 다시 읽는다(읽기마다 15초 한도,
   접으면 멈춤). 수동 확인에 새 호출이 없으면 「아직 새 호출이 없습니다…」, 들어오면 「새 호출을 확인했습니다」.
   연결 뒤 새 호출이 **실패**면 버튼은 「연결 확인」에 남지만 「아직 새 호출이 없습니다」는 띄우지 않는다 — 실패 줄이 그 호출을 보여 준다(리뷰 고침).
2. 실패한 호출 하나가 확인 상태를 지우고 「아직 호출이 없습니다」라고 했다 → 실패는 성공 영수증을 덮어쓰지 않는다. 영수증 파일에 최상위
   `failures`를 더해 마지막 성공보다 새 실패를 따로 두고(옛 앱은 이 키를 무시한다), 줄 아래에 「마지막 호출은 실패했습니다 · <도구> · <시각>」을
   그린다. 실패만 있으면 「Grok Bot이 불렀지만 아직 성공하지 못했습니다」.
3. 연결 글이 없는 최상위 `state`를 물었다 → `profile.state`(ready면 연결됨).
4. AI 연결 목록 읽기가 실패하거나 비면 칸이 접히지 않아 Grok Bot 줄이 사라졌다 → 그때도 그린다(자기 상태 줄과 함께).
5. `skill --client <이름>` — 스킬을 잃고 다시 받은 봇의 호출도 이름표를 지킨다. 이름 없는 스킬은 자기 이름표로 다시 받는 줄을 적는다.
   ⚠️ 런처는 Mac 이름을 모르므로 `skill --client`의 출력에는 「"<Mac>"을 고르라」·「어느 Mac인지 물어라」가 없다. 그래서 Mac 이름이 든 스킬(연결 글)은
   그 출력을 「같은 지침」이라 하지 않고, Mac 이름이 없으니 이 스킬 위에 저장하지 말라고 적는다(리뷰 고침 — 저장하면 다음 명령이 다른 컴퓨터로 갈 수 있다).
   앱의 업데이트 판정은 인자 없는 `skill` 그대로다.
6. (2026-11-09, 빌드·설치 전) 봇이 끝내 부르지 않으면 「연결 확인」에서 다시 복사할 길이 없었다 → 확인(사람의 「연결 확인」 또는 3분 자동 다시 읽기의 끝)에
   새 성공이 없으면 보조 버튼 「연결 글 다시 복사」를 보인다. 같은 connect 요청, 「확인됨」 유지, 누른 시각부터 다시 기다린다.
   자동 다시 읽기의 마지막 읽기가 실패했으면 확인으로 치지 않는다(「아직 새 호출이 없습니다」를 말하지 않는다, 리뷰 고침).

**검증.** `tests/grok-bot-connection.test.ts`·`tests/agentstoz-use-call-command.test.ts`(단위·하위 프로세스), 그리고
`tests/grok-bot-connection-bridge.test.ts` — 이 체크아웃의 실제 API를 임시 HOME·`APP_DATA_DIR`로 띄우고, 고정 경로 런처가 이 체크아웃의 MCP 서버를
돌리게 한 뒤, 연결 글에서 뽑은 확인 명령을 `sh`로 `/`에서 실행한다(종료 0, `profile.state: ready`, 임시 앱 데이터에 영수증, 줄 `verified`, 뒤의 도구 오류는
`lastFailure`로만, `skill --client grok-bot`). `connect`는 부르지 않는다(클립보드를 덮고 Grok Bot을 연다). 실제 영수증 파일은 실행 전후 해시가 같았다.

**사람이 할 다음 실기(빌드·설치 뒤).** ① Grok Bot 설정 → 컴퓨터 → 이 컴퓨터의 「이 컴퓨터에서 실행」이 「매번 묻기」인지 본다. ② 아젠투지 설정 →
「AI별 MCP 사용 설정」 → Grok Bot 「다시 연결」. ③ Grok Bot 「아젠투지」 봇에 ⌘V·보내기. ④ 승인 카드의 명령이
`cd / && '<런처>' call --client grok-bot agentstoz_use_get_control_profile '{}'`인지 보고 「이번만 허용」. ⑤ 줄이 새 도구·시각으로 바뀌고 「새 호출을
확인했습니다」가 뜨는지, 봇이 `profile.state: ready`라고 답하는지 본다. ⑥ 3단계 세 흐름(OPS 질의, 워크룸 지시 — 봇이 `prepare_agent_launch` 질문을
사람에게 되묻는지, `#프로젝트` 참고)을 승인 카드를 보며 각각 실제 결과까지 확인해 여기에 적는다. 2525에서 미리 해 보려면 ②~⑤ 뒤 칸을 접었다 펼쳐야 새 호출이 보인다.

## 9. 다른 길 — Grok Build CLI

xAI의 Grok Build(`grok`)는 이 Mac의 stdio MCP를 직접 붙일 수 있다(`grok mcp add agentstoz_use -- <고정 런처>`, `~/.grok/config.toml`).
이 Mac에는 깔려 있지 않다. 쓰게 되면 Codex와 같은 방식(그 CLI가 설정을 쓰게 하고, `~/.grok`이 이미 있을 때만, 남의 `agentstoz_use`는 충돌로 보고)으로
「AI 연결」에 넣는다. 출처: https://docs.x.ai/build/cli/reference ·
https://raw.githubusercontent.com/xai-org/grok-build/main/crates/codegen/xai-grok-pager/docs/user-guide/07-mcp-servers.md

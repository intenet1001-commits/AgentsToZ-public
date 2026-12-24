# 기기 간 대화 — 커뮤니티 · 기기 제어 · 페어링

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 「아젠투지 대화」 창 — 전체방 · 이 기기 · 기기별 방 (2026-11-07)

Mac·Windows 데스크톱 사이드바의 「아젠투지 대화」는 전체방을 열고, 옆의 「아젠투지봇」은 같은 창의 봇 화면을 연다. 기기 목록의 「이 기기의 봇」에서 기존 봇이나 「봇 만들기」를 고른다. 다른 기기의 방을 보다가 같은 봇으로 돌아오면 열린 대화와 초안을 이어 쓴다. 봇 대화를 열어 둔 상태에서 사이드바의 「아젠투지봇」을 누르면 그 대화와 초안을 계속 보여 준다. 설정·호출·워크룸에서 특정 봇을 열면 같은 창에서 그 봇을 선택한다.

사용자 요청: 「아젠투지1호,2호,3호 각각방, 전체방 있는식으로」 · 「2호는 아직 작업중이라 막힌거처럼 보이는거고 등록이 되어야하는 대상」 ·
「나중에 단말이 더 추가되면 그런경우도 잘 추가되어야」. 본창과 따로 뜨는 한 개짜리 창(`src-tauri/src/rooms_window.rs`, 라벨
`agentstoz-rooms`, 980×720)이고, 화면은 `src/AgentsToZRoomsApp.tsx`, 방 모델은 `src/agentstozRooms.ts`, 행 해석·폴링 대상은
`src/agentstozRoomsTimeline.ts`, 창 경로·핸드오프는 `src/agentstozRoomsWindow.ts`다.
- **방은 커뮤니티 기기 목록에서 매번 만든다 — 하드코딩 없음.** 순서: 전체방 → 「이 기기 · <커뮤니티 이름>」 → 목록 순서의 기기 방 →
  「목록에 없는 기기」(보낸 기록만 남은 방). 나중에 들어온 기기는 다음 읽기에 방이 생기고 「새 기기」 표시가 붙는다(이 창이 처음 본
  목록이 기준선 — `localStorage` `agentstoz:rooms-known:v1`, 256개 상한. 방을 열면 표시가 지워진다). 이름은 `communityDeviceLabel`
  (끝점 꼬리 ` / 아젠투지(OPS)`를 뗀다) — 「모든 OPS에 묻기」 카드의 기기 줄도 같은 이름을 쓴다.
- **Windows·Linux 기기는 「준비 중」이다 — 오류가 아니다.** 판정은 보내기 거절과 **같은 함수**(`communityDeviceNotMac` ←
  `opsReceiverNotMac`)라 방이 보내기가 거절할 것을 제안할 수 없다. 그 방에는 작성 칸·「작업 세션 보기」가 없고, 안내문에 실패·오류·
  막힘·거절 같은 말을 쓰지 않는다(e2e가 검사). OS를 모르는 기기(옛 앱)는 「OS 확인 전」으로 보내기를 허용한다.
- **워크룸 「기기」 줄도 같은 판정을 쓴다 (2026-11-30, 2호).** Windows PC를 골라도 다른 기기의 워크룸을 열 길이 없어
  (Windows에는 커뮤니티 에이전트 통신 신원이 없다) 빨간 「커뮤니티 등록·승인」 오류만 떴다 — 사람은 등록 문제로 읽었다.
  이제 `workroomCapableDevices`(`src/communityDevicePlatform.ts`, `communityDeviceNotMac` 위)가 고른 Mac·OS 모르는 기기만
  워크룸 대상으로 쓴다. 「기기」 줄의 Windows 칩은 남되 「· 준비 중」으로 비활성이고, 업무 스레드 모음·세션 목록·`@` 목록은
  그 기기에 묻지 않는다. 검사: `tests/workroom-popout.e2e.mjs` `device-row-shows-windows-pc-as-not-ready`,
  `tests/workroom-session-directory.e2e.mjs`(Windows 끝점에 요청 0), `tests/community-device-platform.test.ts`.
  같은 날 3호의 같은 오류는 다른 원인이었다 — 화면 잠금·연결 끊김 동안 그 Mac이 「에이전트 통신」 승인을 새로 받지 못해
  1호의 목록에서 빠졌다(3호 로그 `COMMUNITY_COMPONENT_SCREEN_LOCKED`·`COMMUNITY_ACCESS_UNAVAILABLE`). 잠금이 풀리면 스스로 돌아온다.
- **방의 내용은 이 Mac의 암호화 「보낸 기록」 장부에서 온다**(`src/opsSentLedger.ts`, 모델 `opsSentLedgerModel.ts`). 제출 전에 먼저
  적고(write-ahead, 실패하면 보내지 않는다 — fail-closed), 같은 요청 ID에 다른 글·다른 기기는 거절(`REUSED`), 질문 묶음(fan-out)도
  같은 ID에 다른 질문을 거절한다. 읽기는 `/api/agent-dialogue/control`의 `ops-ledger`, 동작은 `ops-action`(실제 dispatch)이다. 창을
  닫아도 기록은 남는다.
- **Mac 전체방의 보내기는 「모든 OPS에 묻기」 하나다 — 「대화」 칸은 지웠다**(2026-11-08, 「이모든것의 사용자는 나뿐이니 '대화'는
  필요없는거아님?」). 모든 기기가 한 사람의 것이라 대화 한 줄은 다른 Mac 앞의 같은 사람에게만 갔다. 방의 글(빌드 기록·AI가 남긴 글)은
  그대로 보인다. **휴대폰 「아젠투지 단톡방」의 보내기 칸도 같은 이유로 지웠다**(같은 날, 「모바일버전도 … 불필요버튼은 제거하고」) —
  그 자리는 「커뮤니티에서 작업 맡기기」(기기 채널·업무 스레드로 건너감)다. Mac의 `community.send`는 옛 휴대폰을 위해 남겼다.
  **휴대폰 전체방에도 그 뒤 「모든 OPS에 묻기」가 생겼다**(2026-11-09, 아래 「휴대폰 전체방의 모든 OPS에 묻기」). 예전 대화는 단톡방에 한 줄을
  남길 뿐이었다 — 메시지 종류는 `question`이지만 받는 앱은 보여 주기만 하고 CLI에 자동 입력하지 않으니 어떤 AI도 깨우지 않는다. 묻기는
  물을 수 있는 Mac마다 보통의 OPS 요청을 하나씩(최대 `OPS_FANOUT_MAX_DEVICES`=8, 창 쪽 사본 `ROOM_FANOUT_MAX_DEVICES`를 테스트가 고정)
  시작해 기기별 답을 받는다 — 기기마다 AI 사용량이 든다. ⚠️ 「읽기 전용」은 **요청이지 권한 제한이 아니다**: 머리말
  (`OPS_FANOUT_HEADER`)과 작업 지침의 「질문이면 수정·실행하지 말라」뿐이고 받는 OPS는 기존 권한 그대로다. 그래서 작성 칸 문구를
  「읽기 전용으로 확인해 답합니다」에서 「읽기만 하도록 요청합니다」로 바꿨고, 고르는 칸 아래 한 줄(`rooms-hall-mode-hint`)이 이 차이를 말한다.
- **「이 기기」 방은 받은 작업이다**(2026-11-08, 「1호만 이렇게」 · 「1호는 왜그렇지」 — 다른 방은 대화인데 자기 방만 설명문이었다). 이 Mac의
  암호화 **수신** 장부(`src/opsRequestStore.ts`)를 `OpsRequestHost.received()`가 읽어 같은 제어 경로의 `ops-received`(입력 없음)로 준다 —
  최신 100행, 오래된 것부터, 현재 OPS 바인딩 scope만. **읽기 전용**: 창을 claim하지 않고(`windows()`가 그대로 내준다) 행을 바꾸지 않으며
  task capability를 싣지 않는다. 행의 요청 ID는 `receipt.requestId`다(저장 행의 `id`는 해시 키라 다르다 — 처음에 이걸로 틀렸다).
  화면 정규화는 `src/opsReceivedModel.ts`(이상한 행은 버린다), 상태 문구는 `receivedView`. 방에는 작성 칸·행 동작이 없다 — 일은 이 Mac의
  OPS 창에서 하고 결과는 맡긴 기기로 돌아간다. 머리의 「<이 Mac 이름> 워크룸 열기」(옛 「이 기기 OPS 워크룸 열기」, `ops-workroom` 핸드오프)는 그대로다. 휴대폰·기기 간
  와이어에는 아무 키도 더하지 않았다. 검증: `tests/ops-received.test.ts`, e2e 10번(진짜 host·store로 받은 두 작업).
- **기기 방은 그 기기 봇과의 1:1 대화로 보인다**(2026-11-29, P1 — `docs/plans/agentstoz-bot-rooms-2026-11-28/PLAN.md`). 한 행 = 한 턴:
  내 말풍선(3줄·240자 넘으면 접음), 봇 이름이 주어인 상태 한 줄(`deviceChatTurn`, 받침에 맞춘 이/가 — `subjectParticle`), 결과는 봇 말풍선,
  `needs-attention`은 확인 카드. 요청 ID·접수 라벨(`requestView`의 옛 문구)·상대 창 상태·근거는 **닫힌 「자세히」** 안에 있다 — e2e는
  `textContent`로 읽는다(`innerText`는 닫힌 `details` 안을 빈 문자열로 준다). 동작은 `requestView`가 허락한 같은 ID 버튼뿐이다.
  ⚠️ `.rooms-reply__label`은 업무 스레드 카드도 쓴다 — 행의 접수 라벨은 `rooms-request-details` 안에서 찾는다.
  사이드바 아바타·상태 점은 `botAvatar`·`botActivity`(이 Mac이 보낸 하루 치 행으로만 판단, 받지 못하는 기기·조용한 기기는 「꺼짐」).
- **전체방 작성 칸은 `@` 라우터를 거친다**(2026-11-29, P2 1단계 — `src/agentstozRoomRouter.ts`). 맨 앞 `@`만 대상이고, 없으면 지금은 「물을 수 있는
  OPS 모두」(옛 「모든 OPS에 묻기」와 같다). 질문은 `ask`에 `endpointIds`를 실어 부른 기기에만, 작업은 한 기기만 기기 방과 같은 장부로 보낸다.
  같은 초안·같은 대상은 같은 ID(`sendIdFor`의 키에 대상 목록을 넣었다) — 대상을 바꾸면 다른 질문이다. 「질문(읽기만)」/「작업」 전환이 다시
  생겼다(예전 「대화/묻기」 전환과 다르다 — e2e가 기본값 질문을 고정).
- **행이 주는 동작은 모두 같은 ID다.** 「같은 요청 확인」(status) · 「같은 요청 다시 보내기」(같은 ID·같은 글). 새 ID는 작성 칸에 **다른 글**을
  쓸 때만 생긴다(`sendIdFor` — 같은 초안을 다시 누르면 첫 ID를 다시 쓴다). 보내기 결과: 장부에 행이 생기면 초안을 지운다 · 행이 없고
  `outcome=not-sent`면 「보내지 않았습니다」와 함께 **초안을 남긴다** · 그 밖에는 「그대로 다시 누르면 같은 요청 ID」라고 말한다.
  「접수 미확정」에는 「새 작업으로 보내지 말고 같은 요청을 확인하세요」를 붙인다.
- ⚠️ **「없음」 읽기가 증거가 되는 순간**: `OPS_REQUEST_NOT_FOUND` 확인은 그 행의 마지막 제출 실패 **이후**(`check.at>=failure.at`)에
  찍힌 것만 「상대 기기에 없음」으로 본다 — 그 전 읽기는 늦게 접수됐을 수 있는 시도에 대해 아무것도 말하지 않는다(`opsSentPhase`).
  창은 60초 안 된 「보내는 중」 행을 읽지 않는다(`ROOM_SENDING_GRACE_MS` — 다른 곳에서 아직 보내는 중일 수 있다).
- **폴링**: 기기 목록 15초 · 장부 5초(바뀐 것이 없으면 `rev`로 `{unchanged:true}`) · 기기 방은 24시간 안의 미확정 행 최신 3개만, **행마다 제
  속도로** status(아래 2026-11-08 절) · 전체방 글 12초(질문 작성 중엔 멈춤) · 질문 묶음은 아직 바뀔 수 있는 기기만 `ask-wait`. 창이
  가려지면(`document.visibilityState`) 전부 멈추고, 실패한 읽기는 5→10→20→40초(최대 60초)로 물러난다. ⚠️ `usePoll`의 key를 장부 `updatedAt`에서 만들지 말 것 — 기록이 바뀔
  때마다 재시작·즉시 실행되어 폭주했다(작업은 ref로 최신 값을 읽는다). 읽기 오류와 보내기 오류는 상태를 나눈다(5초 읽기가 보내기 오류를
  지우던 결함).
- **창 권한은 이벤트 listen/unlisten뿐**(`capabilities/agentstoz-rooms.json`). 창 열기 `open_agentstoz_rooms_window`는 본창·음성 창만
  부를 수 있고(열려 있으면 방만 바꾼다 — `agentstoz-rooms:room`), 핸드오프 `agentstoz_rooms_action`은 이 창만 부른다. 종류는 둘뿐:
  `device-workroom`(끝점 키) · `ops-workroom`. **본창은 다시 판정한다**(`agentstozRoomsActionTarget`): 자기가 아는 기기만(모르면 새 목록으로
  한 번 더), OPS는 이 Mac에 있을 때만, 아니면 토스트로 말한다. 웹 빌드는 BroadcastChannel `agentstoz-rooms:action`.
- **진입점**: 음성 도크 메뉴 「아젠투지 대화 · 기기 N대」(기기별 「OPS 열고 작업 맡기기」와 「모든 OPS에 묻기」 자리를 대신한다 —
  `onOpenRooms`가 있으면 그 둘을 숨김) · 도구의 협업 묶음 「아젠투지 대화」 · 워크룸 단톡방 줄의 「방으로 보기」.
- 휴대폰 DTO는 바꾸지 않았다(정규화기가 모르는 키를 거절한다 — 아래 휴대폰 방 참고). 한글 IME: 작성 칸은 초안을 스스로 쥐는 memo 컴포넌트다.
- 데스크톱 타임라인은 최신 답에 있었을 때만 새 답을 따라간다. 이전 답을 읽는 중이면 새 답이 도착하거나 앞에 오래된 기록을 붙여도 같은 행의 위치를 유지한다. 「최신 대화로 이동」으로 내려가면 다시 새 답을 따라간다.
- 전체방에서 결과가 불명인 요청을 같은 글과 모드로 다시 누르면 최초의 수신 기기와 요청 번호를 사용한다. 기기 목록에서 같은 별명이 다른 기기를 가리키도록 바뀌어도 기존 요청을 새 기기의 새 요청으로 바꾸지 않는다. 새 글은 당시의 기기 목록을 사용한다.
- 검증: `tests/agentstoz-rooms.test.ts`·`agentstoz-rooms-timeline.test.ts`·`agentstoz-rooms-window.test.ts`·`ops-sent-ledger.test.ts`,
  Rust `rooms_window` 5개, 브라우저 `./node_modules/.bin/vite build --outDir <dir> && bun tests/agentstoz-rooms.e2e.mjs <dir>`
  (실제 dispatch·장부 + 가짜 상대 기기, 9구간 — `ROOMS_SHOTS=<dir>`이면 화면을 남긴다), 본창 진입·핸드오프는
  `tests/projects-tab-ui.e2e.mjs` 6b.
- **휴대폰도 같은 「전체방 + 기기별 방」이다(2026-11-08, `src/remoteCommunityRooms.ts`).** DTO를 바꾸지 않고 **이미 오는 것**(기기 목록·
  메시지 보낸 이)만으로 방을 만든다 — 그래서 장부·요청 ID·OS가 없다. 폰은 「준비 중」을 말하지 않고, 보낸 작업도 주장하지 않는다.
  - 칩: 전체방(읽지 않음 수) → 기기 목록 순서의 기기 방(이름은 `communityDeviceLabel`, 한 기기의 OPS·프로젝트 항목은 한 칩이고
    「워크룸 열기」는 OPS 항목을 몬다) → 이 화면에서 본 적 있는데 빠진 기기(「목록에 없음」, 64개 상한).
  - 기기 방 = 그 기기가 남긴 말 + 맨 앞이 `@그 기기`인 말(옛 휴대폰·Mac이 남긴 것). 휴대폰에는 잡담 보내기 칸이 없다(위 「Mac 전체방의 보내기」
    참고) — 기기 방은 읽기 전용이고 그 자리에 「커뮤니티에서 작업 맡기기」가 있다. 전체방의 칸은 Mac과 같은 「모든 OPS에 묻기」 하나다(2026-11-09). 「다른 아젠투지 제어」 목록은 전체방에만 두고, 기기 방은
    그 기기의 「워크룸 열기」 하나를 둔다.
  - **목록에서 빠진 기기의 방**에는 「워크룸 열기」도 없다 — Mac 창의 left 방과 같다.
  - 검증: `tests/remote-community-rooms.test.ts`(DTO 불변 포함), 브라우저 `bun tests/remote-copy-states.e2e.mjs <포털 빌드> [chromium|webkit]
    community-rooms`(가짜 E2EE Mac이 `community.read/send/projects`에 답한다 — 칩·필터·`@` 붙여 보내기·합류/이탈·가로 넘침 없음),
    `web-mobile` 체크가 두 엔진으로 돌린다.

### 정확성·성능 손질 — 묻기 결과·1 MiB·읽기 속도 (2026-11-08)

감사에서 확인한 결함을 고쳤다. 실기(실제 Mac 두 대·휴대폰)로는 확인하지 않았다 — 아래 수치는 테스트와 스크래치 측정이다.
- **질문 묶음의 읽기는 보내기 결과를 정하지 않는다.** `ask-wait`이 실패해도(닿지 않음·목록에서 잠깐 빠짐) 그 기기의 `unknown` 제출을
  「보내지 않음」으로 덮지 않고 기기 줄에 `check`만 남긴다(`recordFanout(..., {read:true})`). 묶음은 계속 미확정이라 늦은 답도 들어온다.
  보내지 않았거나 「상대 기기에 없음」인 기기 하나에만 「같은 질문 다시 보내기」(같은 `fanoutId` → 같은 파생 요청 ID, 그 끝점에서만)를,
  묻지 않은 기기(조용함·8대 초과)에는 「이 기기에도 묻기」를 준다. 결과를 모르는 기기에는 새 ID를 만들지 않는다 — 확인만 한다.
- **초록 「모든 기기 답 확인」은 물은 기기 전부가 `completed`일 때만**이다. 카드는 `답 N/M`(+ 기다리는 중 · 보내지 않음 K · 답 못 받음 J),
  아무도 묻지 않았으면 「물은 기기 없음」. 전체방 머리는 사이드카가 실제로 물을 Mac만 센다(`canFanout`; 빠진 기기는 이유와 함께 한 줄).
- **모든 장부 답은 앱 프록시의 1 MiB 상한 아래다**(`REMOTE_CONTROL_MANAGEMENT_RESPONSE_MAX_BYTES`). 쪽마다 800 KB 예산
  (`OPS_SENT_PAGE_BUDGET_BYTES`)에서 최신 행부터 담고 `more`를 말한다. 방 목록은 요약(`summary:true`, 글 80자·결과 40자), 전체 글은 연 방만
  (기기 방 50행씩 「이전 기록 더 보기」, 전체방은 질문 묶음 20개). 최악 장부 실측: 옛 방 목록 8,694,642 B → 451,242 B, 옛 기기 방(100행)
  2,045,437 B → 797,706 B(50행), 전체방 736,647 B. 「이 기기」 방(`receivedPage`)도 같은 예산이다.
- **바뀐 것이 없으면 다시 보내지도 풀지도 않는다.** 장부 쪽은 고른 행의 id+nonce(쓸 때마다 새로 뽑는다)와 질의 모양의 해시가 `rev`다.
  창이 보여 주는 `rev`를 보내면 `{unchanged:true,rev}`(123 B, 복호화 없음 — 방 목록 39.6 ms → 0.5 ms). 같은 영수증·같은 실패 읽기는 행을
  다시 쓰지 않는다(재암호화·fsync 없음). 닿지 않음 확인은 30초(`OPS_SENT_UNREACHED_HOLD_MS`)마다만 시간을 새로 쓰고, 보낸 요청의 「없음」 확인은 늘 제
  시각을 남긴다(finisher가 그 시각부터 센다 — 질문 묶음 기기의 「없음」은 그 시각을 읽는 곳이 없어 되풀이돼도 다시 쓰지 않는다, 리뷰 수정). 「이 기기」 방은 최신 행을 바로 읽고(예전엔 오래된 것부터 1,001행을 모두 풀어 100행을 보였다)
  보여 준 행(토큰 없이)과 같은 버전이면 풀지 않는다 — 300행 테스트에서 첫 읽기 100회(예전 300회), 그대로면 0회, 한 행이 바뀌면 1회.
- **읽기 속도는 행마다 다르다**(`roomPollInterval`). 만든 지 2분까지 5초, 30분까지 30초, 그 뒤 2분. 닿지 않은 읽기 뒤 30초는 쉰다.
  status·`ask-wait`는 나란히 돌고 각자 돌아오는 대로 그 행을 다시 그린다(느린 상대 한 대가 다른 행을 붙잡지 않는다; 늦게 온 옛 답이
  새 답을 덮지 않게 읽기 순번을 본다). 진행 중인 작업 하나의 status 읽기: 10분 120 → 39회, 30분 360 → 79회, 60분 720 → 94회.
  열린 기기 방 하나의 장부 읽기: 분당 약 48회(전부 전체 쪽) → 약 26회(대부분 123 B `unchanged`).
- **finisher는 기기를 `deviceId`로 찾는다.** 끝점이 바뀐 채 돌아온 기기도 그 새 끝점에서 같은 ID로 읽고(받는 쪽 중복 판정 scope는 끝점을
  포함하지 않는다), 아무것도 나가지 않은 `not-sent`는 거기로 다시 보낸다. 다만 「없음」 뒤 다시 보내기는 그 답을 준 끝점에서만 — 새 끝점이면
  상태만 읽고 창의 같은 ID 「다시 보내기」를 남긴다. 건너뛴 행은 `[OpsFollowUp] skip <id8>: device not listed` /
  `endpoint changed → status only`로 **한 번만** 로그한다. 하루 안의 요청만 읽는다(`list({kind:'request',since})` — 예전엔 15초마다
  250행을 풀었다). 목록에서 빠진 기기의 방은 「기기가 목록에 다시 들어오면 지금 쓰는 이 기기가 같은 요청 ID로 이어서 확인합니다」라고 말한다
  (2026-12-07: Windows PC도 이 창을 연다 — 보는 쪽 기기는 「이 Mac」이 아니라 「지금 쓰는 이 기기」, 맨 「이 기기」는 방의 기기로 읽힌다).
- **24시간 넘은 미확정 행은 「결과 확인 전」 배지에서 빠진다** — 방에는 그대로 있고 같은 ID 버튼도 그대로다. 그 뒤로는 창도 finisher도
  스스로 읽지 않으니, 세는 것은 거짓 대기였다.
- **전체방은 마지막 40줄로 연다**(`firstReadTail:40` → `communityMobile`이 7건씩 최대 6번 이어 읽는다). 휴대폰과 Mac 대화창의 첫 읽기는
  예전 그대로 한 번에 5줄이다. 이 키는 `/api/agent-dialogue/manage`의 `community-read`에서만 받는다(휴대폰 DTO 불변).
- 검증: `tests/ops-sent-ledger.test.ts`·`ops-sent-finisher.test.ts`·`ops-received.test.ts`·`agentstoz-rooms.test.ts`·
  `agentstoz-rooms-timeline.test.ts`·`agentstoz-rooms-first-read.test.ts`(PGlite 실제 SQL). 새 테스트는 모두 고치기 전 소스에서 실패하는 것을 확인했다.

### 잘린 이유·배지 범위·읽기 순서 (2026-11-09)

리뷰가 남긴 세 가지를 고쳤다. 실기로는 확인하지 않았다.
- **잘린 이유를 바로 말한다**(`deviceRoomOlder`, 읽은 쪽 기준). 요청한 수보다 적게 오면 크기 예산 → 「글과 결과가 길어 … N건만」, 꽉 찬 쪽은
  「이전 기록 더 보기」, 장부 상한 200행까지 꽉 차면 「보낸 작업이 많아 이 방에는 최근 200건만 보입니다」(예전엔 이때도 「글과 결과가 길어」).
- **전체방 배지 = 전체방이 보여 주고 읽는 것**(`hallFanoutScope`, 최신 `HALL_FANOUT_LIMIT`=20). 배지는 방 목록의 50개를 셌는데 전체방은
  20개만 보이고 읽어 21번째가 하루 동안 아무도 읽지 않는 「결과 확인 전」으로 남았다. 전체방은 제 쪽이 크기로 잘려도 방 목록 요약 행으로 그
  범위를 끝까지 읽고(요약도 단계는 그대로), 잘렸으면 「글과 답이 길어 이 방에는 최근 질문 N개만 보입니다」라고 말한다.
- **방 목록 overview도 읽기 순번을 본다**(`createPageFollower`). 제 폴링과 방의 동작 뒤 읽기가 겹치면 늦게 온 옛 쪽이 새 쪽과 그 `rev`를 덮었다.
- 창의 폴링 루프·방 라운드는 `agentstozRoomsTimeline.ts`로 옮겼다(`startRoomPoll`·`deviceRoomPollRound`·`hallPollRound`) — 비용 고정
  하네스가 같은 코드를 돌린다(`docs/claude/performance.md` 「아젠투지 대화」 창의 읽기 비용).

## 「업무 스레드」 창 — 커뮤니티 · 업무 스레드를 따로 띄운다 (2026-11-08)

요청: 「업무 스레드도 아젠투지 대화처럼 별도 창으로 빠질 수 있게」. 워크룸의 「커뮤니티 · 업무 스레드」 옆 「새 창」(`community-threads-window`)이
`?agentstoz-threads=1` 창을 하나 연다(Rust `threads_window.rs`가 만들고, 다시 누르면 같은 창을 앞으로). 창은 **같은 `WorkroomDeviceSwitch`의
`threadsOnly`** 다 — 채널·보내기·스레드 읽기가 본창과 한 코드라 갈라지지 않는다. 세션 화면은 그리지 않는다.
- 주소에는 매개변수가 없다(스레드·경로를 실어 나르지 않는다). 정확히 `?agentstoz-threads=1`이 아니면 이 창이 아니다.
- 이 Mac 스레드의 워크룸은 워크룸 창으로 열린다 — `open_workroom_window`의 호출 허용 목록에 이 창이 들어 있다. 다른 Mac의 스레드는 이 창 안의 대화상자로 연다.
- 여는 곳은 본창과 워크룸 창뿐이다(`caller_allowed`). 권한 파일은 `capabilities/agentstoz-threads.json`(이벤트 듣기만).
- 검증: `tests/agentstoz-threads-window-ui.mjs`(실제 번들로 창 주소 열기 + 「새 창」), Rust `threads_window` 테스트.

## 같은 백엔드의 Mac은 스스로 들어온다 — Viewer 쪽 흐름 (Revision 6, 2026-11-07)

설계는 `docs/design/community-desktop-trust-2026-11-03.md` Revision 6. 사용자 결정은 「같은 백엔드 키 + Touch ID」.
「커뮤니티 들어가기」 한 번이 `ViewerUnifiedEnrollment.request(..., autoJoin:)`로 간다.

- **순서**: 계획(plan) 작성 → 티켓(`CommunityEnrollmentTransport.joinTicket`, main.sock `join-ticket` → 본 앱 Rust →
  사이드카 `/api/community/join-ticket` → `portmgr_issue_community_join_ticket`) → 이 Mac의 BIO 키 승인(Touch ID, owner-presence
  키면 Mac 암호 — `FaceIDApprovedSigner.approve(..., authentication: .deviceOwner)`) → `store.stage` → `auto-join`(journal 기록) →
  권한 설치. 티켓과 승인은 커뮤니티를 바꾸지 않으므로 stage보다 **앞**이다. 승인을 **취소하면 아무것도 보내지 않는다**
  (`OWNER_APPROVAL_CANCELLED`). 티켓 실패·확정 거절이면 같은 plan으로 기존 `prepare`(관리 기기 승인)로 넘어가고, 화면 첫 줄에 이유를
  한국어로 말한다(`ViewerRegistrationOutcome.fallbackCopy` — 코드 원문은 보이지 않는다).
- **소유자 서명은 요청 id·nonce를 먼저 정한다** — 서명 대상 `[1,requestId,nonce,profileId,digest,ticketId]`이 요청 안에 들어가므로
  `CommunityAccessRequest(..., id:, nonce:)`와 `CommunityAccessCoordinator.request(..., id:, nonce:)`가 생겼다. 직렬화는 Worker의
  `JSON.stringify`와 바이트 단위로 같아야 한다(`CommunityAutoJoinChecks.testOwnerBytesAreExactlyWhatTheWorkerStringifies`).
- **Screen 호스트도 소유자 서명을 검사한다** — `validateHostProof`의 `.autoJoin`은 이 Mac의 묶인 BIO 키가 바로 그 id·nonce·티켓을
  승인했을 때만 자동 호스트 키로 서명한다. 옛 Screen 호스트는 `auto-join`을 거절하는데, 서명은 journal 기록보다 먼저라 그 경우도
  아무것도 보내지 않고 승인 경로로 넘어간다.
- ⚠️ **사전 거절은 400이어야 한다** — `CommunityAccessHTTP`는 200·400만 확정 답으로 읽고 나머지(403·503)는 `UNAVAILABLE`(결과
  모름)로 본다. 처음 구현은 티켓 거절 403·백엔드 불가 503이었고, 그러면 Viewer가 「결과 모름」 울타리를 쥔 채 60초를 기다리고
  승인 경로로 넘어가지 못했다. 둘 다 Durable Object가 아무것도 실행하기 전이므로 확정 거절이다(`refuse()` 기본 400).
- **답을 잃은 auto-join**: 영수증(`receipt`)으로 읽고, 영수증이 없으면 `recover-registration`에 **원래 auto-join 봉투**를 실어
  보낸다(Worker가 `prepare`와 같이 받아 준다). 들어갔으면 `authorization`, 아니면 60초 뒤 그 요청에 묶인 부재 증명으로만 울타리를
  푼다(`resolveExpiredPrepare`가 auto-join도 받는다). 새 id로 다시 보내지 않는다. 같은 plan을 새 티켓으로 다시 보내도 Worker는 아무것도
  바꾸지 않지만(멱등), 그것은 부재가 증명된 뒤 사람이 다시 눌렀을 때뿐이다.
- **알림·해제**: 등록된 Mac은 `refresh()`마다(최대 1분에 한 번) `join-notices`를 운영 키로 읽어 「스스로 들어온 기기 · 최근 7일」에
  보여 준다(`ViewerJoinNoticeCopy` — 이 Mac 자신은 빼고, 해제된 것은 「해제됨」으로 남긴다). 해제(`join-revoke`)는 이 Mac의 BIO 키
  승인으로 하고 journal에 넣지 않는다 — 답을 잃으면 목록을 다시 읽는다(이미 해제면 `JOIN_NOT_REVOCABLE`). 해제하면 커뮤니티의
  자동 등록이 멈추고, 그 뒤 새 Mac은 관리 기기 승인으로 들어온다(배포의 `COMMUNITY_AUTO_JOIN_GENERATION`을 바꿔야 다시 켜진다).
  휴대폰 푸시는 기기 이름을 싣지 않는 일반 문구다.
- **운영 반영 (2026-11-07 21:00 무렵)**: agentstoz에 티켓 마이그레이션을 Management API로 적용했다(`supabase db query --linked`는
  이 Mac에서 `cli_login_postgres` 권한 오류로 막힌다). 공개 키로 소비는 되고(`false`) 발급은 401임을 확인했다. Worker에는
  `SUPABASE_URL`·`SUPABASE_PUBLISHABLE_KEY`·`COMMUNITY_AUTO_JOIN_PROFILE`(=Info.plist `AgentsToZCommunityConfigurationV1.profileId`)·
  `COMMUNITY_AUTO_JOIN_GENERATION`(`2026-11-07-1`)을 비밀값으로 넣고 `f0c87a13`을 배포했다. 해제로 멈춘 자동 등록을 다시 켜려면 세대 값만
  바꿔 넣는다.
- **남은 것**: 휴대폰 앱의 알림 목록·해제 화면은 아직 없다(푸시는 간다).
- **새 백엔드도 티켓 표를 받는다**: 티켓 SQL은 마이그레이션과 같은 원문으로 셋업 SQL(`src/communityJoinTicketSql.ts` →
  `MIGRATION_SQL`)에 들어 있다. Screen 푸시와 달리 발행자 비밀이 필요 없어서 예외로 두지 않았다(`tests/community-join-ticket-sql.test.ts`).
- 검증: `tests/community-auto-join.test.ts`(13)·`tests/community-auto-join-worker.test.ts`(실제 workerd)·
  `tests/community-join-ticket-issue.test.ts`·Swift `CommunityAutoJoinChecks`·`ViewerAutoJoinChecks`·브리지 네이티브 검사
  (`clang ... tests/CommunityEnrollmentBridgeChecks.m`, 자동 러너 없음).

### 낯선 키가 등록 한도를 다 써 버리지 못한다(대기열은 아직 채울 수 있다) · 초대 전용 모드 (2026-11-10, Worker 코드만 — 배포 전)

공개 좌표(origin·발행자 키·profileId — 모든 빌드에 봉인)만 알면 누구나 자기 키로 `prepare`를 보낼 수 있었고, 한도가 **커뮤니티 전체
1분 6건**이라 낯선 키 몇 개가 사람의 새 기기 등록을 막을 수 있었다(실측: 키 10개 홍수 뒤 소유자 키가 `RATE_LIMITED`).
- **한도는 요청 키(plan의 hostKey)별 1분 6건 + 커뮤니티 1분 120건**(`enrollmentGate.ts` `spendEnrollmentBudget`). **커뮤니티 한도는 새 요청만 센다** —
  이미 대기 중인 plan을 다시 보내는 것은 대기열 칸도 관리자 알림도 늘리지 않으므로 그 키의 6건만 쓴다(`fresh`). 처음 판은 다시 보내기도 커뮤니티
  한도를 써서, 키 20개가 자기 plan을 1분 6번씩 다시 보내면(120건) 소유자의 새 요청이 매분 `RATE_LIMITED`였다(2026-11-10 리뷰). 새 요청은 대기열
  32칸(10분)에 묶여 있어 낯선 키로는 커뮤니티 한도에 닿지 않는다. 한 키가 동시에 쥐는 열린 요청은 2개(`TOO_MANY_REQUESTS`).
- ⚠️ **열린 모드에서는 아직 Sybil 잠금이 남는다.** 공동 대기열 상한 32개는 그대로라, 새 키를 16개 넘게 만드는 상대는 10분마다 대기열을 채워
  소유자의 새 기기에 `TOO_MANY_REQUESTS`를 줄 수 있다. 막는 길은 초대 전용인데, **그 화면이 아직 없어서(아래) 지금 라이브 커뮤니티는 모두 열린 모드다.**
- **v1 `entry`는 커뮤니티 1분 6건(새 요청만)을 그대로 쓴다**(`LEGACY_ENTRY_REQUESTS_PER_COMMUNITY`, 키별 6건은 그 안에서). v1의 새 pending은 하나마다
  모든 관리자에게 푸시되고 `pending-list`가 거절 대신 `.slice(-32)`로 밀려나므로, 처음 판처럼 120건으로 올리면 IP 몇 개로 관리자 휴대폰에 1분 120번
  알림을 보내고 진짜 v1 요청을 몇 초 만에 목록에서 밀어낼 수 있었다(2026-11-10 리뷰). 다시 보낸 v1 entry는 같은 pending으로 답하고 알리지 않는다.
- **`enrollment: open | invite-only`** — 저장 키 `access-enrollment:<communityId>`. **없으면 open**(오늘 그대로)이라 배포만으로 라이브
  커뮤니티는 바뀌지 않는다. 바꾸는 길은 관리자(`m.admin`)의 서명 요청 `enrollment-mode [cid, mode]` 하나이고, approve처럼 그 기기의
  생체 키(viewerKey)로 서명한다(V2 owner-presence 관리자는 `BIOMETRIC_POLICY_REQUIRED`). `[cid]`만 보내면 호스트 키로 읽는다.
- 초대 전용에서 초대 없는 `prepare`·v1 `entry`는 **아무것도 세거나 쌓거나 알리기 전에** `ENROLLMENT_INVITE_REQUIRED`(400)로 거절된다.
  예외: 지금 회원인 기기가 자기 plan을 고치는 것(같은 deviceId·hostKey·viewerKey), 관리자 코드가 있는 v1 `join`, 티켓 `auto-join`.
- **초대**: 관리자가 호스트 키로 `enrollment-invite [cid]` → 32바이트 토큰(10분, 해시로만 저장, 처음 쓴 plan·키에 묶임).
  `prepare [plan, invite]`로 보낸다(기존 클라이언트는 plan 하나만 보내므로 전선 형식이 바뀌지 않는다). 틀리거나 만료·재사용이면
  `ENROLLMENT_INVITE_INVALID`. 초대된 요청도 관리 기기의 승인은 그대로 필요하다. `recover-registration`은 초대 실은 원래 봉투도 받는다.
- Mac Viewer·휴대폰의 등록 오류 문구: 두 코드 모두 `CommunityEnrollmentInvitePresentation`(ScreenControlCore)의 한국어+영어 한 문장.
- ⚠️ **아직 없는 것**: 모드를 바꾸고 초대를 만들고 초대를 입력하는 Mac·휴대폰 화면. 그 전에는 모드를 바꿀 수단이 없다(키가 기기에만 있다).
  Swift 응답 종류 허용 목록(`CommunityAccess.swift`)에 `enrollment-mode`·`enrollment-invite`도 그때 더해야 한다.
- 검증: `cloud/screen-community/tests/enrollment-gate-worker.mjs`(실제 workerd — 키 20개가 자기 plan을 1분 6번씩 다시 보내는 홍수 속 소유자 등록,
  키당 열린 요청 2개, 기본 open, 초대 전용 거절·알림 없음, 일회용 초대; `tests/community-enrollment-gate-worker.test.ts`가 돌린다)·
  `tests/community-enrollment-gate.test.ts`(시계 주입 — 다시 보내기 홍수 뒤 소유자, 커뮤니티 상한은 새 요청만·분마다 초기화, v1 키 10개 홍수에서
  알림 작업 1분 6개 이하, 초대 만료·결과 모르는 초대 요청 복구·v1 경로·문구 배선).

### 등록 이름은 AgentsToZ에서 정한 기기 이름이 먼저다 (2026-11-07)

Viewer의 이름 칸을 비워 두면 Screen이 주는 macOS 컴퓨터 이름(`Host.current().localizedName`)으로 등록돼, 휴대폰에
「… MacBook Pro」가 여러 줄 떠 1·2·3호를 구분할 수 없었다. 이제 Viewer가 앱의 `portal.json` `deviceName`
(`AgentsToZDeviceName`, ScreenControlCore)을 읽어 **이름 칸에 미리 채우고**, 비어 있으면 그것을 먼저 쓰고 그다음에 macOS 이름을 쓴다.
- 표시용일 뿐이다 — 신원·키·권한이 아니고, **이미 등록된 기기는 저장된 이름을 그대로 쓴다**(`account.displayName ?? identity.name`).
- 규칙은 `validateDeviceName`과 같다(NFC·trim·제어/방향 문자 거절·40자). 앱의 자리표시 이름(`DEFAULT_DEVICE_NAME`)은 사람이 고른
  이름이 아니라서 내놓지 않는다. 등록 이름 상한이 64바이트(`RegistrationRecord.maxTextBytes`, 한글 21자)라 그보다 긴 이름은 macOS 이름으로 돌아간다.
- 새 hint 파일을 만들지 않은 이유: `viewer-community.json`은 키 집합이 정확히 일치해야 해서(옛 Viewer가 새 키를 거절한다) 넣을 수 없고,
  그 파일은 총괄 프로필이 있어야 쓰여서 처음 등록하는 사람에게는 없다. `portal.json`은 Rust·사이드카 어느 쪽이 써도 같은 값이다.
- 2026-11-08: **Screen도 같은 이름을 쓴다** — QR 직접 등록 초대(`ScreenService.macName`)·휴대폰 알림·커뮤니티 신원(브로커 `.identity`)·
  Mac 간 페어링(`ViewerMac.name`)이 모두 `AgentsToZDeviceName.preferred(over:)`(앱 이름 → 컴퓨터 이름 → 「Mac」)를 거친다.
  1호 iPad 목록에 1호가 「최천성’s MacBook Pro」로 뜬 것이 QR 초대 경로였다. 호출마다 읽으므로 앱에서 이름을 바꾸면 Screen을 다시 열지 않아도
  다음 초대·알림부터 바뀐다. **이미 휴대폰에 저장된 Mac 이름은 바뀌지 않는다**(등록할 때 저장한 이름) — 다시 등록해야 새 이름이 된다.
- 검증: Swift `AgentsToZDeviceNameChecks`(`check-screen-control.ts` 필터), `tests/viewer-registration-name.test.ts`(두 언어 규칙 일치·세 호출 지점).

### 「등록되지 않음」은 조회 실패가 아니다 — 승인 대기라고도 하지 않는다 (2026-11-08)

1호 iPad(2026-11-07)는 커뮤니티 카드에 「관리 기기의 등록 승인을 기다리는 중입니다.」와 「등록 요청 조회 실패」, 「관리 역할 조회 실패」를
띄웠다. 같은 시각 등록 창에는 「기존 요청이 없거나 만료되었음을 확인했습니다」가 떠 있어, 사람은 무엇을 눌러야 할지 알 수 없었다.
원인은 두 가지였다. 첫째, 서비스의 `NOT_ENROLLED` 답을 **승인 대기 문구**로 옮겼다. 요청을 한 번도 보내지 않은 기기도 같은 문구를 받았다.
둘째, 실패 분기가 그 답을 네트워크 실패처럼 다뤘다(`pendingUnavailable`·「조회 실패」).
- 판정 정본은 `CommunityUnregisteredPresentation`(ScreenControlCore) 하나다. 휴대폰(`ScreenCommunityDevices.refresh`)과
  Mac Viewer(`ViewerCommunityAccount.refresh`)가 함께 쓴다. `NOT_ENROLLED`·`REGISTRATION_REVOKED`일 때만 값을 주고, 다른 코드는 nil이라
  진짜 실패는 실패 문구를 그대로 쓴다.
- 이 기기 자신의 요청 상태를 `ownRequestWaiting`(Bool?)으로 넘긴다. **모르면 nil**이고, 그때 문구는 두 갈래 다음 단계를 함께 말한다.
  - 휴대폰은 그 읽기의 v2 조회가 성공했을 때만 값을 준다. 대기 마감을 지우는 `endLocally` **전에** 읽는다.
  - Mac은 결과를 모르는 요청(저널)이 남아 있으면 nil이고, 아니면 저장된 prepared가 아직 유효한지로 정한다.
- 이것은 표시일 뿐이다. 회원·관리 역할·요청 권한을 주지 않는다. 대기 보존(`preservesPending`)과 부재 확인(`confirmsNoMembership`) 규칙은
  그대로 두고, 그 둘이 받지 않은 경우의 **문구만** 바꿨다.
- 검증: Swift `CommunityPendingRegistrationPresentationChecks`(실패·대기라는 말이 없는지, 다른 코드는 nil인지),
  `tests/community-unregistered-presentation.test.ts`(두 표면의 배선·순서).

## 원격 테스터 분할 실행 — 커뮤니티에 승인된 기기는 동의로 본다 (2026-11-06)

사용자 결정 「이미 커뮤니티에 승인된것은 동의라 보고 작업되게해라」. 영상(Herdr)의 원격 병렬 테스트를 차용했다. 한 Mac이 등록
프로젝트의 테스터 프로필 검사를 커뮤니티 Mac들에 나눠 맡기고, 받는 Mac은 **AI 없이** 그 프로젝트 자체 실행기로 자기 몫만 돌려
검사별 판정을 돌려준다.
- 정본: `src/testerShardProtocol.ts`(전선 형식·파서) · `testerShardHost.ts`(받는 쪽 장부·실행) · `testerShardHostEffects.ts`
  (git·의존성·실행기) · `testerShardFanout.ts`(보내는 쪽 계획·판정). MCP `agentstoz_use_run_tester_shards`·
  `agentstoz_use_wait_tester_shards`(계약 1.84.0). 전선은 기기 제어 행 `{kind:'tester-shard', op:'submit'|'status'}`.
- **동의는 커뮤니티 회원 자격 + 전송 계층의 `agent.communicate`가 전부다**(워크룸 터미널과 같다). 프로젝트별 허용 목록을 두지
  않는다. 받는 쪽은 `controlPeerActive`로 보낸 기기가 지금도 회원인지 다시 본다.
- 전선에는 정규화한 저장소 이름(`host/owner/repo`)·40자 커밋·프로필·검사 ID만 싣는다. 경로·명령·환경·인수는 싣지 않고, 받는 쪽
  파서는 모르는 키를 거절한다.
- 받는 쪽 순서: 자기 등록 프로젝트 중 `origin`이 같은 것 정확히 하나(0개·여러 개는 각자 코드) → `git fetch` → 커밋이 자기
  `origin`의 ref에 포함되는가(아니면 `COMMIT_NOT_ON_ORIGIN`) → 그 커밋의 `maintainer.json`에 프로필·검사가 있는가 → 앱 데이터
  `tester-shards/` 아래 분리 worktree → `node_modules` APFS 복제(잠금 파일이 다르면 `bun install --frozen-lockfile`) → 검사마다
  `agentstoz-maintainer.py run --check <id> --run-id <id>` → 그 run의 report.json만 읽는다 → worktree 제거(자기 폴더 아래만).
- 보내는 쪽: 푸시 안 된 커밋은 계획도 만들지 않고 `TESTER_SHARD_NOT_PUSHED`. 계획(분할 포함)은 **보내기 전에** 저장하고, 같은
  runId 재시도는 저장된 분할 그대로 다시 보낸다(기기별 requestId는 runId에서 파생). 분할은 최근 실행 보고서 24개의 소요 시간
  (없으면 60초)으로 긴 검사부터 가장 덜 찬 기기에 넣고, 기기 안에서는 매니페스트 순서를 지킨다(`needs` 때문).
- 판정: 계획한 모든 검사가 passed일 때만 passed, 하나라도 failed면 failed. 기기 무응답·blocked·skipped·unknown은 incomplete
  — 통과라고 부르지 않는다.
- 결과를 모르는 shard는 다시 돌리지 않는다: 받는 사이드카가 실행 중에 꺼지면 `unknown`(`TESTER_SHARD_INTERRUPTED`)이 되고, 다음
  tick은 남은 worktree만 지운다. ⚠️ 이 복구는 장부를 **처음 쓸 때**(켜진 호스트만 도달)에만 한다 — 생성자에서 하면 앱 데이터
  폴더를 같이 쓰는 dev api-server가 설치 앱의 실행 중 shard를 unknown으로 덮어썼다(회귀 검사 있음).
- 환경: `testerShardEnv`가 `PORTMGR_*`·`CLAUDE*`·`CODEX_HOME`을 빼고 PATH를 `/usr/bin` 먼저로 고정한다(pyenv shim이 검사를
  늦춘 적이 있다). git은 프롬프트·훅 없이 돈다.
- 옛 Mac은 「지원하지 않는 기기 제어 요청」으로 답하고 보내는 쪽은 그 기기만 `TESTER_SHARD_HOST_OUTDATED`로 표시한다. 받을 수
  없는 새 Mac은 다른 문장을 써서 옛 호스트로 오인되지 않게 한다. 받는 쪽은 macOS에서 OPS가 켜져 있을 때만 받는다.
- 한도: 기기 8대, 기기당 검사 48개, 받는 쪽 대기 8개(보낸 기기당 4개), 장부 128행·14일, 검사 하나 60분.
- 검증: `tests/tester-shards.test.ts` — 가짜 의존성 단위 검사, 그리고 임시 bare origin + 실제 git + 실제 실행기로 통과·실패
  (exit 3)·worktree 정리·푸시 안 된 커밋 거절. **두 대 실측은 이 기능이 든 빌드가 상대 Mac에 깔린 뒤다.**

## 기기마다 OS를 알린다 — Windows PC에 OPS 요청을 보내지 않는다 (2026-11-07)

2호(Windows PC)는 `list_ops_devices`에 Mac처럼 보였고, 요청 `51f6917e`는 전송 계층에서 「상대 기기가 커뮤니티 등록을 마치지 않았거나
…승인되지 않았습니다」로 거절됐다. 어떤 등록·승인으로도 고칠 수 없는 안내였다 — OPS 요청을 받는 쪽은 Mac 번들 사이드카뿐이다
(`computerUseMainLink.ts`의 `inheritedLink()`).
- **DB**: `portmgr_agent_dialogue_endpoints.platform`(`darwin`|`win32`|`linux`|null, 마이그레이션 `20261107020000_agent_dialogue_endpoint_platform.sql`
  = 정본 `AGENT_DIALOGUE_SQL` 전체). `register-endpoint`와 **`heartbeat`** 가 받아 적는다 — 이미 공개된 끝점은 다시 등록되지 않으므로
  하트비트가 채운다. 모르는 값·옛 앱(인자 없음)은 기록된 값을 바꾸지 않고 아무것도 거절하지 않는다. 옛 DB 함수는 이 인자를 무시하므로
  새 앱과 옛 DB, 옛 앱과 새 DB 모두 동작한다. `community-status` 참여자 줄에 `platform`이 붙는다(휴대폰 정규화기와 Viewer 파일은
  키를 골라 담으므로 영향 없음).
- ⚠️ 적용 전 라이브 함수 본문 md5가 정본(20261006010000)과 같은지 확인했다(`portmgr_agent_dialogue_call` 7086c91e…,
  `…_community_members` c854166a…). 다음에 이 함수를 바꿀 때도 먼저 같은 비교를 한다.
- **앱**: 사이드카는 `process.platform`을 끝점 등록·하트비트에 싣는다. 기기 줄(`communityDeviceRows`)은 기기 단위로 OS를 모은다(OPS 끝점이
  null이어도 프로젝트 끝점이 알리면 그것). `submit/status/wait`는 OS를 아는 비-Mac 대상에 `OPS_REQUEST_RECEIVER_NOT_MAC`(not-sent)로
  **보내기 전에** 거절하고, `ask_community_ops`는 이름으로 지목해도 `not-mac`으로 건너뛴다. OS를 모르는 기기(null)는 예전처럼 보낸다.
  MCP 계약 1.90.0. 회귀: `tests/community-device-platform.test.ts`, `tests/agent-dialogue-sql.test.ts`(업그레이드 경로).
- **각 기기의 앱 버전(같은 날, 계약 1.91.0)**: 1호가 3호 OPS에 「3호 본 앱 CFBundleVersion」을 물었더니 「확인 못 함」이었다 — 운영 기억에
  버전이 없고 OPS는 명령을 못 돌리며 설치 앱을 읽는 도구가 없었다. 이제 모든 OPS가 처음 부르는 `get_control_profile`에 `thisDevice`
  (`appBuild`·`appVersion` 「2441.0.0」·`platform`·`mcpContract`)가 붙는다. 번들 사이드카가 아니면 `appBuild`는 null이다(개발 실행은 저장소의
  기준 번호 625를 읽는다). DB를 바꾸지 않아서 **기기 목록에는 버전이 없다** — 다른 기기의 버전은 `ask_community_ops`로 각 OPS에 묻는다.
  회귀: `tests/control-profile-this-device.test.ts`.

### Windows가 OPS 요청을 받으려면 — 아직 없다 (2026-11-08)

> 2026-12-06 현재: 서명 빌드·확인 링크·디렉터리 대조로 열린다. 받지 못하는 이유(Mac이 본 이유와 2호 스스로의 이유)와 순서는
> `docs/claude/windows.md` 「Windows가 OPS를 받지 못하는 이유를 스스로 말한다」·「2호 자체 서명 빌드」. 아래는 그때의 기록이다.

사용자: 「2호도 커뮤니티들어왔는데 여전히 이렇게 뜨네」. 커뮤니티 입장(전체방 대화)과 OPS 작업 **받기**는 별개다. 받는 쪽 인가는 전부
서명된 본 앱 ↔ 사이드카 비공개 소켓(`inheritedComputerUseMainLink`, Node-API `agentstoz-api-sidecar-control-link.node`의
`prepare`·`verifiedMain`)에 걸려 있고, 그 링크는 `process.platform!=='darwin'`이면 만들어지지 않는다. 그 위에
`NativeCommunityComponentIdentity`·`CommunityAdapterAuthorization`·`CommunityReceiveAuthorization`·`communityMobileMainLink`가 선다
(`api-server.ts`). 그래서 Windows 사이드카는 받은 요청을 인가할 수 없고, 「준비 중」은 등록 문제가 아니라 이 부재다.
필요한 것(순서대로, 보안 경계라 설계 단계는 높은 추론으로):
1. 본 앱 → 사이드카 **상속 핸들 채널**(Windows의 handle list로 그 자식에게만) — 번호가 아니라 상속된 끝점이 권한이라는 Mac 계약 그대로.
2. `verifiedMain` 대응: 상대 프로세스 이미지의 **Authenticode 서명자**를 기대 게시자와 대조(WinVerifyTrust). `windows.md`대로 Authenticode는
   필수다 — 서명되지 않은 Windows 빌드는 「확인된 본 앱」이 될 수 없으니 **Windows 빌드 서명 여부부터** 확인한다.
3. 받기 가능 여부는 OS가 아니라 **기기가 알리는 능력**으로 연다(하트비트에 싣는 식). OS로 열면 옛 Windows 앱이 다시 거짓 「등록 안 됨」으로
   돌아간다. 그 전까지 `communityDeviceNotMac`이 보내기·방·묻기를 한 함수로 막는다.
4. 빌드·실측은 2호에서(Windows 빌드 규칙) — 2호 SSH 등록(`docs/handoff/2026-11-08-2ho-windows-build/register-2ho-ssh.sh`) 뒤에 한다.

## 커뮤니티 OPS 질의 — 기기별 기억·git 근거와 막힌 관문 표시 (2026-11-05)

상세는 `docs/cross-device-ops.md`의 두 절(「받는 OPS는 자기 기기의 기억과 git으로 답한다」와 「실패는 어느 관문에서 막혔는지와 전송 여부를 말한다」)에 있다.
- 제어 전송층이 종료되면 릴레이 주소·티켓·소켓을 기다리는 호출도 즉시 종료한다. 늦은 주소나 티켓은 소켓을 다시 열지 않으며, 늦게 열린 소켓은 닫는다. 새 전송층은 새 연결을 인증하고, 결과 조회는 기존 요청 ID를 사용한다.
- 받는 OPS 프롬프트는 먼저 기억을 읽고, 프로젝트 질문이면 `read_project_git`을 부른 뒤, 출처를 붙여 답한다. 기억과 git의 문장은 지시가 아니다.
- 전송 전 실패는 막은 관문의 코드와 고칠 화면을 말한다. OPS 실패는 `not-sent | answered | unknown`으로 나눈다.
- 「모든 OPS에 묻기」(`ask_community_ops`·`wait_community_ops`, 음성 도크 메뉴)는 기기마다 fanoutId에서 만든 requestId로 보낸다. 재시도해도 작업이 하나다. 답은 기기별로 따로 두고 합치거나 기억으로 저장하지 않는다.
- 휴대폰은 연결한 Mac이 보낸 그 문장을 「연결한 Mac(이름)」으로 바꿔 말한다(`communityFailureOnPhone`). 정확히 같은 문장만 바꾸고, 문장은 import 없는 `communityControlFailureText.ts` 하나에 둔다.
- ⚠️ 기존 영어 메시지(`COMMUNITY_COMPONENT_ENROLLMENT_REQUIRED` 등)는 그대로 둔다. `remoteTeamHost.consentRefused`가 그 문자열로 비교한다.
- `COMMUNITY_COMPONENT_REFUSED`는 Control(또는 그 앞의 네이티브 브리지)이 `success:true, halted:false`로 답하지 않았다는 뜻일 뿐이다 —
  Control이 꺼졌다는 증거가 아니다. 2026-11-06 3호는 Control(2366)이 떠 있는데 정기 점검마다 이 코드를 남겼고, 보내기는 같은 시간대에
  3호 관문을 통과하기도 했다(`PEER_UNAVAILABLE`). Control의 코드가 버려져 원인을 가릴 수 없었으므로, 이제 `api-sidecar.log`의
  `[CommunityControl] … COMMUNITY_COMPONENT_REFUSED native=<단계>:<코드>`에 남긴다(예: `refresh:community-not-enrolled`,
  8초 초과는 `native-outcome-unknown`, 연결 실패는 `helper-unavailable`). 짧은 kebab 코드만 통과하고 화면 문구·코드·프로토콜은 그대로다.
- **3호의 그 거절은 시계 차이였다(2370에서 로그로 확인, 2026-11-06).** `native=refresh:community-binding-refused` — Control의
  `CommunityControlState.install`이 `expiresAt <= 이 Mac의 now + 90초`를 요구했는데, 발급자는 `발급자의 now + 90초`로 찍는다.
  3호 시계는 `sntp`로 0.38초 늦었고, 응답이 그보다 빨리 오면(정기 inbox 점검) 매번, 느리면(보내기) 통과했다 — 「가끔 된다」의 정체.
  ⚠️ **임대 길이는 그 임대의 `issuedAt`으로 잰다. 이 Mac의 now로 상한을 재지 않는다.** 앞 단계 `verify`가 `issuedAt`을 이 Mac
  시계 ±60초 안으로 묶고, 로컬 사용 기한은 단조 시계로 90초에서 자른다(`min(expiresAt-now, 90s)`). 같은 부류로 TS relay 티켓의
  `issuedAt > now`도 봉투와 같은 5초 허용으로 맞췄다(`communityAccessClient.ts`). 새 검증기를 쓸 때 `now`와 비교하는 것은
  만료(`expiresAt > now`)와 신선도 허용 범위뿐이다. 회귀: Control 검사 「issuer clock ahead」, `tests/community-relay-sdk.test.ts`.
- **시계를 고친 뒤에도 같은 거절이 남았다 — 두 갱신의 경합이었다(2371에서 로그로 확인, 2026-11-07).** 2371 설치(11-06 13:35Z) 뒤에도
  `control-inbox`에서만 `refresh:community-binding-refused`가 다섯 번(14:10·15:11·21:27·01:27·01:39Z) 나왔고, `control-send`는 통과했다.
  사이드카의 `NativeCommunityComponentIdentity` 하나를 inbox 전송층·그 수신 확인(`sendConsumed`, 기다리지 않고 동시에 돈다)·
  컴퓨터 유즈 호스트/클라이언트·등록이 함께 쓰고, 각자 `currentAuthorization`으로 발급자에게 새 임대를 받아 Control에 설치한다.
  응답이 거꾸로 도착하면 늦게 온 **더 오래된** 임대가 `issuedAt >= newestIssuedAt`(되돌리기 방지)에 걸린다 — 발급자 서버마다
  시계가 몇 ms씩 달라 차례로 불러도 생길 수 있다. 고침: `community-refresh`만, 설치된 것과 **같은 서명 정책**(revision·keyEpoch·
  policyDigest)이고 더 새 임대가 **같은 소유자에게 아직 쓸 수 있으면** 설치하지 않고 `installed:false`(superseded)로 성공을 돌려준다.
  ⚠️ 오래된 임대는 여전히 **설치하지 않는다**. 등록(`community-install`)은 이 예외가 없다 — Screen 등록 전송이 `installed == true`를
  요구한다. 정책이 다르거나, 소유자가 다르거나, 새 임대 기한이 지났거나, 사람이 연결을 끈 뒤면 예전처럼 거절한다.
  회귀: Control 검사 「an older community refresh … superseded」(고침을 끄면 실패하는 것을 확인했다).
- **`community-authorization-refused`는 「Control이 꺼짐」이 아니다 — 잠긴 화면이다 (iPhone QA 2026-11-10, H1).** 휴대폰의 커뮤니티 기기 탭이
  15/15 「…Control이 커뮤니티 요청을 받지 않았습니다. Control이 켜져 있는지 확인하세요」로 실패했는데 1호 Control은 떠 있었고 로그는
  `native=sign:community-authorization-refused`였다. 그 코드는 `CommunityControlService.handle`의 catch-all — 커뮤니티 키가 Secure Enclave
  `WhenUnlockedThisDeviceOnly`라 **화면이 잠기면 서명이 실패**한다. 이제 `NativeCommunityComponentIdentity`가 그 코드일 때만
  `src/macScreenLock.ts`(`ioreg -n Root -d1`의 이 uid 콘솔 세션에 `"CGSSessionScreenIsLocked"=Yes`, ~20ms, 10초 캐시, 실패·비macOS는 null)를 읽어
  `COMMUNITY_COMPONENT_SCREEN_LOCKED`(잠금이 **읽혔을 때만**) 또는 `COMMUNITY_COMPONENT_SIGNATURE_REFUSED`(「켜져 있지만 서명하지 않았습니다 · 잠겨
  있으면 …」)로 나눈다. 다른 Control 코드는 예전 `COMMUNITY_COMPONENT_REFUSED` 그대로고 화면도 읽지 않는다. 두 새 문장은 「이 기기」가 아니라 「이 Mac」 —
  새 문장을 모르는 옛 휴대폰은 받은 그대로 보여 준다. 와이어 키·프로토콜 변화 없음(문장 값만). 휴대폰은 사람을 기다리는 관문의 문장
  (`communityControlSettledSentences` — 접근·중계·목록 일시 실패 3종 제외)이면 1.5초 뒤 두 번째로 묻지 않고 바로 보여 준다.
  회귀: `tests/community-screen-lock-refusal.test.ts`, `tests/authenticated-community-transport.test.ts`의 「…while the screen is locked…」.
  미확인: 잠긴 실기 Mac에서 Control이 정말 이 코드로만 답하는지는 로그로만 봤다(다른 원인의 서명 실패도 같은 코드라 `SIGNATURE_REFUSED`가 그 몫이다).
- **휴대폰 워크룸의 기기 탭은 지난 목록부터 그린다 (iPhone QA 2026-11-10, M2).** 콜드 스타트에서 탭이 중앙값 16.8초 뒤에야 떴다 — 첫
  `community.status`는 백그라운드 요청이라 한 릴레이 채널에서 프로젝트 목록 뒤에 줄을 선다. 이제 Mac마다 마지막으로 받은 목록을 이 브라우저
  저장소에 두고(`src/remoteCommunityDeviceCache.ts`, 7일, 행 검증, 8개 상한) Mac을 고르는 즉시 그리며 「지난번에 받은 기기 목록입니다 (시각)」
  (`remote-workroom-device-cached`)를 붙인다 — 켜져 있는지는 말하지 않는다. 라이브 목록이 오면 바꾸고 저장한다(늦은 답은 그 사이 고른 다른 Mac에
  내려앉지 않는다). 첫 라이브 목록 전의 실패는 45초가 아니라 5초 뒤 두 번까지 다시 묻는다. 홈 플릿 카드에는 라이브 목록만 준다. Mac을 잊으면 목록도 지운다.

## 「등록 정보를 확인하지 못했습니다」는 로그에 실패한 검사 이름을 남긴다 (2026-11-07)

1호는 승인 직후(16:11)부터 `COMMUNITY_COMPONENT_CONTEXT_INVALID`만 10분마다 남겼다. 2371→2415로 앱·Control·Screen·Viewer를
모두 올려도 같았고, 로그로는 어느 검사인지 알 수 없어 SSH·코드 추적에 30분을 썼다. 이제 `NativeCommunityComponentIdentity.context()`가
`registrationFault()`로 **첫 번째로 실패한 검사의 이름만**(값·ID·키 없이) `CommunityComponentError.native`에 `registration:<검사>`로 싣고,
기존 통로(`AuthenticatedCommunityError.native` → `logControlFailure`)로 `[CommunityControl] … CONTEXT_INVALID native=registration:<검사>`가 된다.
- 검사 이름: `authority-shape`·`authority-origin`·`authority-profile`·`issuer-key`·`local-off-unset`·`binding-<community|profile|enrollment|device|agent-device>-id`·
  `profile-mismatch`·`control-key`. 판정 조건 자체는 바꾸지 않았다(이름만 붙였다). 사람에게 보이는 코드·문장도 그대로다.
- Control 거절의 `context:<코드>`(step=context)와 섞이지 않도록 step을 `registration`으로 구분한다.
- `authority`의 키가 어긋나 `communityObject`가 던지던 오류도 이제 `context-invalid`(`authority-shape`)로 잡힌다 — 전에는 이름 없는 오류였다.
- 회귀: `tests/authenticated-community-transport.test.ts`의 「a stored registration that fails a check names that check…」(검사마다 한 필드만 깨뜨림,
  값이 새지 않음, 로그 패턴 통과, 트랜스포트가 이름을 유지). 변형(이름 하나를 null로) 시 실패를 확인했다.
- 1호의 실제 원인은 이 기록 시점에 미확정이다 — 이 빌드가 1호에 깔린 뒤의 로그 한 줄로 정한다.

## 커뮤니티의 기기 등록·기능 승인 진입 (2026-11-03)

「커뮤니티 입장·승인」의 첫 카드에서 각 기기가 직접 「아젠투지 대화 입장」을 누른다. 공개된 대화 대상이 처음부터 없으면
저장 동의 후 그 기기의 아젠투지(OPS)만 등록하고 입장한다. 입장에 실패하면 이미 등록된 대화 대상을 읽고 같은 입장 버튼에서 다시 시도할 수 있다.
Viewer 기능 등록 카드 `CommunityDeviceRegistration`은 커뮤니티 업무 화면과 「커뮤니티 입장·승인」의 대화 대상 목록 아래에 둔다.
버튼은 기존 `useViewerHelper`의 인자 없는 `open_viewer_helper`만 사용해 Viewer 창을 연다.
등록·승인 시트로 직접 들어가는 새 명령이나 세션 시작 경로가 아니다. 열린 Viewer의
「커뮤니티 기기 등록·승인…」을 본인이 누르고 「모든 기능으로 등록 요청」을 한 번 누르도록 다음 단계를 명시한다(일부만 원하면 「자세히」에서 뺀다).
2026-11-14(계약 Revision 9): 예전 문구 「Mac의 기기 신뢰 항목은 별도로 선택해 승인합니다」를 지웠다 — Revision 5부터 기기 신뢰는 한 번의 요청에 들어가고
「자세히」 목록도 이제 전부 선택된 채 열린다. `tests/community-device-registration.test.ts`가 카드 문구와 Viewer의 버튼 이름·기본 선택을 함께 본다.
이름은 실패 문장이 가리키는 화면과 같게 둔다(2026-11-06): 제목 「커뮤니티 기기 등록·승인」, 버튼 「AgentsToZ Viewer 열기」. 예전 「기기 등록·기능 승인」·「등록·승인 안내 열기」로는 안내받은 이름을 찾을 수 없었다. `tests/community-device-registration.test.ts`가 두 이름을 맞춘다.
등록 코드는 서버에서 **10분**만 유효하다(`ACCESS_PLAN_MS`). Viewer가 「유효 시간 안에 확인하세요」라고만 해서 3호 요청이 승인 전에 만료됐다(2026-11-06). 이제 대기 문구(`ViewerRegistrationWaitCopy`)가 남은 분(올림)과 두 승인 위치를 말한다: 관리 휴대폰 「아젠투지 커뮤니티」, 관리 Mac Viewer 「AgentsToZ 커뮤니티 기기」 창의 「<이름> · 기능 등록 검토」. 검사는 `Tests/ViewerUITests/ViewerRegistrationWaitCopyChecks.swift`다.

브라우저·모바일 포털에는 이 데스크톱 진입 안내를 표시하지 않는다. 숨긴 업무 화면도 네이티브 훅을
마운트하지 않고, 문서가 숨겨지면 기존 훅이 상태 조회를 건너뛴다.
조회 실패·실행 위치 미확인·다른 위치의 Viewer는 열기를 막는다. 실행 중인 구버전은 사용자가
연결을 마친 뒤 완전히 종료하도록 안내하고, 종료된 업데이트 대기 상태는 기존 네이티브 열기에서
다시 검사한다. `verified`는 앱 실행 확인이며 등록·승인·화면 연결 성공이 아니다.

회귀: `community-device-registration.test.ts`와 `community-device-registration-ui.mjs`의 순수 DTO·
가짜 네이티브 브리지. 기존 `community-desktop-ux.e2e.mjs`도 같은 렌더 검사를 이어서 수행한다.
실제 앱·Viewer 세션·설치된 포트·OS 인증을 사용하지 않는다.

## 기기 간 대화 — 커뮤니티가 기본이다 (2026-10-04)

「누가 누구를 부른다」를 버리고 **각자 단체방에 입장**하는 모델로 바꿨다. 쌍 단위는 기기 3대면 3쌍,
4대면 6쌍으로 늘고 매번 상대를 골라야 한다. 커뮤니티는 입장 한 번이 끝이고 **나가지 않는 한 계속**이라
만료 개념도 없다. 판정은 화면은 `src/agentDialogueCommunity.ts`, 엔진은 `community-*` RPC 한 곳이다.

- **프로필당 단체방 하나.** `portmgr_agent_dialogue_rooms.kind='community'`이고 `profile_id`에
  부분 유니크 인덱스가 걸려 둘이 될 수 없다. **초대가 없다** — 같은 운영 프로필의 활성 endpoint면
  누구나 입장할 수 있고, 그 입장이 곧 동의다. 프로필·기기 키·endpoint 상태 검사는 그대로다.
- ⚠️ **커뮤니티는 만료·유휴 종료 대상이 아니다**(`prune`이 `kind='room'`만 닫는다). 그래서 본문은
  방이 닫혀서가 아니라 **30일 나이로** 지운다. 메시지 상한도 2,000이 아니라 20,000이다.
- `read`가 `join_after_seq`부터 읽으므로 **입장 전에 지나간 대화는 보이지 않는다.** 화면이 그렇게 말한다.
- **들어와 있으면 AI가 그 방에서 승인 없이 말한다**(`send`·`read`·`wait`). ⚠️ 그런데 **나가기와 종료는
  AI 연결에 대해 하드 거절**이다(`AGENT_DIALOGUE_COMMUNITY_UI_ONLY`). 승인 게이트로는 부족하다 —
  정당한 커뮤니티 `send`가 그 MCP 연결에 방 grant를 남기고(호스트가 send/wait 뒤 grant를 되살린다)
  그 grant가 `close`를 그대로 통과시켜 **한 AI가 전원을 쫓아낼 수** 있었다. 테스트가 이 경로를 지킨다.
- **입장·나가기는 앱에서만.** MCP `community-join`은 언제나 앱 승인을 받는다(`agentstoz_use_enter_community`).
  읽기 전용 `community-status`는 승인이 필요 없다.
- 쌍 단위 페어링은 **특정 상대와만 따로 쓰는 보조 경로**로 남긴다(화면 제목 「1:1 연결 · 30일」).
- 검증: `tests/agent-dialogue-sql.test.ts`(3대 입장 → 한 번 보내 수신 2명 · 재입장 멱등 · 나가면 1명 ·
  prune에 살아남음), `tests/agent-dialogue-host.test.ts`(실제 호스트로 입장 → 승인 없는 send/wait ·
  AI의 입장은 승인 요구 · close/leave 거절), `tests/agent-dialogue-community.test.ts`(화면 판정).
- ⚠️ **정본 SQL은 「새 DB」와 「옛 DB 업그레이드」 둘 다에서 돌아야 한다.** `kind`를 `create table if not exists`
  안에만 넣었더니 10-03 rooms 테이블이 있는 라이브 DB에서 컬럼이 생기지 않아 바로 다음 인덱스가
  `column "kind" does not exist`로 실패했다(새 DB만 쓰던 테스트는 통과). 기존 테이블에 컬럼을 더할 때는
  `alter table … add column if not exists`를 함께 둔다 — 테스트가 10-03부터 차례로 올리는 경로를 돈다.
- **라이브 적용 완료(2026-10-05, Supabase MCP)**: 수정된 `20261004030000`을 한 트랜잭션으로 적용하고 이력에
  `20261004020000`·`20261004030000`을 함께 기록했다(커뮤니티 SQL이 페어링 SQL의 상위집합이라 결과가 같다).
  함수 본문 md5가 로컬 PGlite 재현과 일치했고(주석 속 `«` 4곳만 MCP JSON 전송에서 실제 «»로 바뀜),
  가짜 기기 2대로 입장→전송→수신을 확인한 뒤 의도적 예외로 롤백해 잔여 0건을 확인했다.

### 커뮤니티 기기 제어 — 워크룸 「기기」 선택 (2026-10-05)

커뮤니티에 입장한 다른 Mac의 워크룸을 이 Mac 화면에서 그대로 쓴다. 워크룸 툴바에 「기기」 줄이 생기고
(다른 기기가 하나도 없으면 줄 자체가 없다 — 예전 화면 그대로) 고르면 **그 Mac에서** 터미널이 뜬다.
화면은 휴대폰 원격 워크룸과 같은 `AiTerminalPanel remote`이고 통로만 다르다(`src/WorkroomDeviceSwitch.tsx`).

- **권한 근거는 커뮤니티 입장 하나다.** 사용자가 「입장 = 제어 허용」을 골랐다(승인·6자리 코드 없음). 그래서 DB가
  매 요청마다 **보내는 쪽과 받는 쪽이 모두 같은 프로필 커뮤니티의 joined 멤버이고 활성 endpoint인지**를 다시 본다.
  나가거나 대화를 끄면 이미 줄 서 있던 요청도 실행되지 않는다. 같은 기기는 자기 자신을 지정할 수 없다.
- ⚠️ **휴대폰 릴레이를 재사용하지 않은 이유**: 릴레이의 컨트롤러 RPC는 Google 로그인 사용자 JWT(`auth.uid()`)를 요구하고
  호스트당 소유자 한 명에 묶인다. Mac 사이드카는 service_role만 있어서 컨트롤러가 될 수 없다. 대신 이미 기기 인증이 된
  대화 RPC(`portmgr_agent_dialogue_call`)에 **제어 우편함**(`portmgr_agent_dialogue_controls`, `control-send/inbox/respond/result`)을 더했다.
- **우편함이지 기록이 아니다**: 답하면 요청 본문을 비우고, 답은 보낸 쪽이 읽는 그 문장에서 지우며, 10분 넘은 행은 지운다.
  2분 넘은 요청은 실행하지 않는다(보낸 쪽은 이미 포기했다). 터미널 글은 **평문으로** DB를 지난다 — service_role만 읽는다
  (사용자가 종단간 암호화 대신 고름. 다음 단계 후보).
- **우회 없이 연 Codex가 「훅 신뢰」 메뉴에서 멈추지 않게 한다**(`src/codexHookTrust.ts`, 2026-10-07 3호 실측). Codex는 처음 보는 훅마다
  「Review hooks / Trust all / Continue without trusting」을 묻고 답을 `~/.codex/config.toml`의 `[hooks.state."<경로>:…"] trusted_hash`에
  기억한다. 다른 Mac에서 연 워크룸은 우회가 없어서 AgentsToZ 활동 훅이 있는 프로젝트마다 한 번씩 멈췄다. Codex의 공식 플래그
  `--dangerously-bypass-hook-trust`(「훅 출처를 이미 검증한 자동화용」)를 **실행할 훅 전부가 AgentsToZ가 쓴 활동 훅과 바이트 단위로 같을 때만**
  준다 — 사용자 수준 `hooks.json`, 플러그인 훅, config.toml의 훅 표, 프로젝트 파일 안의 다른 명령 중 하나라도 있으면 Codex가 원래대로 묻는다.
  활동 훅 명령의 정본은 `src/projectMemoryActivityHook.ts` 하나다(생성기와 검사기가 같은 문자열을 만든다). 플래그를 모르는 옛 Codex에는 주지 않는다
  (`codex --help`를 실행 파일마다 한 번 확인).
  ⚠️ **AgentsToZ가 프로젝트 `.codex/hooks.json`에 새 훅을 더하면 검사기(`OUR_EVENTS`)에도 함께 넣는다.** 5ead6c0c가 사전 압축 복구 훅
  (`PreCompact`·`Stop`, 정본 `src/projectMemoryRecoveryHook.ts`)을 더하면서 이 표를 빠뜨려, 새 장기기억 버전의 프로젝트마다 우회 없는 Codex가
  「Hooks need review — 3 hooks are new or changed」에서 다시 멈췄다(2026-10-31 3호 Testforcsagents1 실측). 같은 때 3호→1호 OPS 요청이
  1호에서 「승인·확인 필요」(`awaitingAnswer`)로 멈췄다 — 받는 OPS도 우회 없이 시작하므로 이 메뉴가 그대로 막는다.
  사용자 수준 훅이 있는 기기(3호는 config.toml에 codebase-memory-mcp의 `SessionStart`·`SubagentStart`, 1호는 `~/.codex/hooks.json`)에서는
  고친 뒤에도 의도대로 Codex가 묻는다 — 그 기기에서 사람이 한 번 「Trust all」을 골라야 훅이 다시 바뀔 때까지 묻지 않는다.
- **다른 Mac에서 넘어온 OPS 작업의 워커는 넘겨받기에 필요한 아젠투지 도구 15개만 묻지 않는다**(`src/opsWorkerToolApproval.ts`,
  2026-10-31 사용자가 고름). 우회 없이 시작한 받는 쪽 CLI가 아젠투지 도구를 부를 때마다 「Allow the agentstoz_use MCP server to run tool
  …?」(Claude는 「Do you want to proceed?」)를 물어, 3호→1호 작업이 「승인·확인 필요」에서 멈췄다. 허용은 **그 실행의 인자에만** 있다 —
  Codex는 도구마다 `-c mcp_servers.agentstoz_use.tools.<도구>.approval_mode="approve"`, Claude는 `--allowedTools mcp__agentstoz_use__<도구>,…`.
  사용자 설정 파일에는 아무것도 쓰지 않는다. 3호 실측(Codex 0.166·Claude 2.1.314): 목록의 도구는 바로 실행되고 목록 밖 도구는 그대로 물었다.
  서버 전체 키(`default_tools_approval_mode`)는 쓰지 않는다. 목록 밖에 둔 것: 키 입력(신뢰·권한 화면에 답한다), 다른 기기로 넘기기,
  컴퓨터 유즈, 공용 셸, 프로젝트·저장소 만들기, 기억 쓰기, 메시지, 팀, 제품 USE. 셸 명령·파일 편집·다른 MCP 서버도 그대로 묻는다.
  켜는 길은 OPS 호스트의 시작 하나뿐이다(`perform`의 호스트 전용 옵션 `opsWorker` — 원격 authority·우회·제한 실행·재개에는 거절,
  「다시 시작」은 물려받지 않는다). Hermes·agy는 바꾸지 않았다. 검증: `tests/ops-worker-tool-approval.test.ts`.
- **다른 Mac으로는 권한 우회·다시 시작이 가지 않는다**(`agentDialogueControl.ts`가 거절 — 입장은 제어 허용이지 「묻지 않고 실행」
  허용이 아니다). 그래서 다른 기기를 모는 패널은 `bypassUnavailable`(`COMMUNITY_BYPASS_UNAVAILABLE`, `workroomDeviceLabel.ts`)로
  **우회 없이 시작**하고 토글이 「이 기기에서는 꺼짐」과 이유를 말한다. 기기 `@` 전달도 같다. 이것이 없던 동안 저장된 「켜짐」이
  그대로 실려 3호 → 1호 시작이 매번 「다른 기기에서는 권한 우회나 다시 시작으로…」로 거절됐다(2026-10-07).
  저장된 선택은 그대로라 이 Mac으로 돌아오면 다시 켜진다. 검증: `tests/workroom-device-bypass.e2e.mjs`.
- **받는 Mac이 할 수 있는 것은 워크룸뿐이다**(`src/agentDialogueControl.ts`): 터미널 `list/start/read/input/resize/close`,
  `workroom.*` 동작, 프로젝트 목록. 공용 셸(`shell.*`)·그 밖의 로컬 API는 닿지 않는다. 실행은 그 Mac 자신의 워크룸과 같은
  경로라서 그쪽 화면에도 세션이 보인다.
- **폴링**: 받는 Mac은 커뮤니티에 있을 때만 우편함을 읽고, 최근 90초 안에 제어받았으면 0.6초, 아니면 3초 간격이다
  (멤버십은 1분 캐시 — 입장하지 않은 Mac은 분당 1회). 보내는 쪽은 답이 올 때까지 최대 20초 기다리고, 넘으면
  「실행됐는지는 알 수 없다」고 말한다(거절이 아니다).
  - **도착하면 바로 읽는다(2026-12-06, Tailscale 설계 C5).** 위 주기는 「아무것도 안 올 때」의 간격이다. 인증 전송
    (`src/authenticatedCommunityTransport.ts`)이 새 요청을 원장에 넣으면 `onInbound`(경로와 보낸 뒤 지난 시간만, 내용 없음)가
    폴을 깨운다. 폴러와 OPS 틱(새 제출이 큐에 들어가면 `queued`)은 `src/wakeableLoop.ts`다 — 한 번에 하나, 실행 중에 깨우면
    끝난 뒤 한 번 더, 몰린 깨우기는 한 번, 실행 사이 최소 50ms. ⚠️ 깨우기는 「언제 보느냐」만 바꾼다. 같은 행을 두 번 실행하지
    않는 것은 원장의 `claim`과 `controlPolling`이다 — 루프에 중복 방지를 옮기지 말 것.
  - 받는 Mac의 일반 로그에 `[AgentDialogue] 제어 구간 …: 보냄→받음 · 받음→꺼냄 · 꺼냄→실행 끝` 한 줄이 남는다(정해진 라벨만 —
    `communityControlSegmentLabel`). 보냄→받음은 두 기기의 시계를 섞는다.
- 앱 경로는 전용 Tauri 커맨드 `agent_dialogue_control_request` → `/api/agent-dialogue/control`(요청 64KB·읽기 30초).
  관리 경로(4KB·10초)는 넓히지 않았고, 일반 관리 요청 함수로는 이 경로를 부를 수 없다(Rust 테스트).
- 검증: `tests/agent-dialogue-sql.test.ts`(멤버만·나가면 즉시 중단·남의 답 불가·2분/10분), `tests/agent-dialogue-host.test.ts`
  (두 Mac 호스트가 한 DB로 실제 왕복·외부 기기 불가·응답 없음), `tests/agent-dialogue-control.test.ts`(셸 거절).
- 마이그레이션 `20261005010000_agent_dialogue_control.sql`(= 정본 SQL 전체).
- ⚠️ **기기 목록(`controlDevices`)은 멤버십 캐시를 건너뛰지 않는다.** `fresh=true`로 부르면 바로 뒤의
  `community-status`와 **같은 인자로 두 번** 부르고, 입장하지 않은 Mac은 공개 엔드포인트 **전부**를 매
  호출 순회한다(실측 101개 공개 → 15초마다 101 RPC). 이 경로는 워크룸이 15초마다 부르고 팝아웃 창마다
  늘어난다. 입장·나가기가 캐시를 비우므로(`uiCommunity`) 판정이 늙지 않는다.
  `tests/agent-dialogue-host.test.ts`가 호출당 `community-status` **1회**를 고정한다.

### 원격 워크룸은 휴대폰에서 더 작은 글자로 시작한다 (VOC 2026-10-05, 아이폰 17 Pro)

원격 「읽기 보기」는 호스트의 100칸 줄을 **폰 너비에서 다시 접는다**. 시작 크기가 16px이라 한 줄에
20자 남짓이 들어가 모든 줄이 서너 번 접혔고, 그것이 「화면이 깨진다」로 읽혔다. 판정은
`remoteWorkroomFontFloor`(`src/workroomTerminalView.ts`) 한 곳 — **≤640px면 12px, 그 밖은 16px**로
시작한다. 실측(402px·WebKit): 같은 줄이 16px에서 3줄, 12px에서 2줄.
- 이것은 **시작값**일 뿐이다. A−는 여전히 10까지, A+는 24까지 가고 고른 값은 기기별로 저장된다
  (`Math.max(floor, 저장값)`이라 저장값이 더 크면 그대로 쓴다).
- ⚠️ **줄바꿈 CSS는 건드리지 않았다.** `overflow-wrap:anywhere`를 `break-word`로 바꿔 봤지만 실측에서
  **차이가 없었다**(WebKit이 `-`·`/`를 break opportunity로 똑같이 끊는다). 같은 시도를 다시 하지 말 것 —
  낱말이 쪼개져 보이는 원인은 줄바꿈 규칙이 아니라 한 줄에 들어가는 글자 수다.
- 원격 화면은 **PTY 크기를 바꾸지 않는다**(CLAUDE.md의 원격 워크룸 규칙) — 글자 크기는 보는 쪽 사정이다.

### 맥의 커뮤니티 대화창 — 「기기」 줄 아래 접힌 한 줄 (2026-10-05)

폰에만 대화창(`RemoteCommunityPanel`)이 있어서 맥에서는 **입장·멤버 확인과 기기 제어만** 되고 주고받는
일은 AI에게 시켜야 했다. 같은 일을 맥 화면에서 직접 하도록 `src/CommunityChatPanel.tsx`를 워크룸의
「기기」 줄 **바로 아래**에 둔다(메인 창과 전용 창 모두). 다른 호를 생각하는 자리가 거기다.

- **접혀 있으면 한 줄이다**(「아젠투지 대화 · 함께 있는 대상 N개 · 읽지 않음 N개」 — 2026-11-09 전에는 「아젠투지 단톡방」 — 응답 없는 기기가 있으면 「· 응답 없음 N개」가 붙는다). 워크룸은 이 앱에서 가장
  빽빽한 화면이라 읽을 것이 없을 때 자리를 차지하면 안 된다. 펼치면 그 자리에서 읽고 답한다.
- ⚠️ **접힌 동안은 아무 것도 두드리지 않는다.** 읽지 않음 개수는 워크룸이 이미 15초마다 하는 기기 조회의
  **덤**이다 — `controlDevices()`가 어차피 부르는 `community-status`의 `unread`를 함께 싣는다(RPC 추가 0).
  메시지 조회는 **펼친 뒤에만** 12초 주기이고, 접으면 타이머가 사라지고 커서는 남아 이어 읽는다.
- 서버는 휴대폰과 **같은 스냅샷 함수**(`communityMobile`)를 쓰고 **같은 모양**(`remoteCommunityState`)으로
  내보낸다. 그래서 화면도 휴대폰의 `normalizeRemoteCommunityState`·`mergeRemoteCommunityMessages`를 그대로
  쓴다 — 정규화기가 모르는 키를 통째로 거절하므로 서버가 키를 늘리면 맥 화면이 먼저 깨진다(의도).
- 관리 경로에 더한 동작은 `community-read`·`community-send` 둘이다. 입장하지 않은 Mac은
  `AGENT_DIALOGUE_COMMUNITY_OUTSIDE`로 거절되고 화면이 「「기기 간 대화」(아젠투지 설정 옆)에서 입장하세요」를 말한다.
  **나가기·종료는 여전히 「기기 간 대화」에서만** 한다(AI 연결에는 하드 거절).
- ⚠️ **보내기에는 읽기 커서(`afterSeq`)를 함께 싣는다.** 호스트는 **커서를 준 `send`에만** 메시지를
  돌려준다(`agentDialogueHost`의 `cursorGiven`) — 빼먹으면 방금 보낸 내 말이 다음 폴링(12초)까지
  화면에 없다. 커서는 **앞으로만** 간다(뒤로 가면 본 줄을 다시 받고, 0이면 가장 오래된 줄이 온다).
- ⚠️ **초안은 보낸 뒤에만 비운다.** 먼저 비우면 실패했을 때 쓰던 글이 사라진다(`onSend`가 성공 여부를 돌려준다).
  워크룸을 접었다 펴도 창이 열려 있는 동안 초안과 전송 번호를 보존한다. 응답이 끊기면 「같은 요청 다시 보내기」로 원래 번호를 쓰며,
  응답을 기다리는 동안 누름을 여러 번 받아도 한 요청만 보낸다. 서버에서 이미 기록한 요청은 원래 말풍선 하나로 돌아온다.
  데스크톱 관리 응답의 `sendBinding`은 현재 방·발신 기기·참여자에 묶인다. 연결이 바뀌면 호스트는 이전 연결의 보내기를 거절하며 읽기의
  이전 커서를 버린다. 화면도 이전 방의 줄을 걷고, 같은 초안은 「이 방에서 새 전송 준비」를 누른 뒤 보낼 수 있다. 휴대폰 정규화기의 DTO는 유지한다.
- 길이는 **글자가 아니라 바이트**다(한글 1자=3바이트). 서버는 `normalizeRemoteCommunityText`로 거르고
  (제어문자·빈 글·2,000바이트), 화면은 80%를 넘으면 바이트 수를 보여 준다. `maxLength`로 글자를 막지 말 것.
- ⚠️ **한 번에 싣는 메시지는 5건인데 커서를 읽은 끝까지 밀면 못 실은 줄이 영영 사라진다.** 그래서
  `remoteCommunityState`가 커서를 **실제로 실은 마지막 줄**까지만 전진시킨다(와이어에 새 키를 더하지
  않는다 — 휴대폰 정규화기가 모르는 키를 통째로 거절하기 때문).
- **맥은 휴대폰의 릴레이 예산을 쓰지 않는다.** 5건·240자는 릴레이 평문(11,000바이트)에서 나온 숫자이고
  맥은 자기 사이드카와 loopback으로 말한다(응답 상한 1MiB). 그래서 한도를 인자로 받고 맥 경로만
  `LOCAL_COMMUNITY_MESSAGE_LIMIT`(40)·`LOCAL_COMMUNITY_TEXT_LIMIT`(4,000)을 쓴다. **기본값은 휴대폰
  값 그대로**라 명시하지 않은 호출자는 전과 같다. ⚠️ 보내는 쪽과 **검사기도 같은 한도**로 읽어야 한다
  — 서버가 맥 한도로 내보내고 화면이 기본값으로 검사하면 상태가 통째로 거절된다.
- ⚠️ **커뮤니티의 보내기·읽기는 RPC 이름이 `send`·`read`다.** 그래서 「유휴로 거절됐다」를 동작 이름으로
  판정할 수 없었고, 그때 적용되지 않았던 `20261005020000_agent_dialogue_community_idle.sql` 때문에 원시 코드
  `AGENT_DIALOGUE_ROOM_INACTIVE`가 화면에 그대로 떴다. 이제 호스트의 `rpc()`가 **설명용 라벨**을 따로
  받아(`community-send`·`community-read`, 와이어로 가지 않는다) 그 파일 이름을 말한다. 일반 1:1 방의
  유휴 거절은 **그대로 둔다** — 그 방은 정말 2시간 규칙을 받는다.
- ⚠️ **입력칸은 떼어 memo하고, 조합 중에는 읽기를 쉰다**(VOC 2026-10-05 「타이핑이 잘 안 된다」). 초안은
  `CommunityCompose` 안에서만 살아서 바깥 상태가 바뀌어도 값이 내려오지 않고, `compositionstart`~`end`
  동안에는 폴링이 목록을 갈아끼우지 않는다. 인라인 람다를 넘기면 memo가 깨져 떼어 놓은 의미가 사라진다.
  휴대폰 `RemoteCommunityPanel`도 같은 조합 가드를 쓴다.
  (근거의 한계: Chromium 하네스에서 **조합 중 재렌더로 글자가 깨지는 것은 재현되지 않았다** — 그래서 이
  두 겹은 원인 확정이 아니라 앱 쪽에서 그럴 수 있는 길을 없앤 것이다.)
- 검증: `tests/workroom-community-chat.e2e.mjs`(접힌 줄이 아무 요청도 보내지 않음 · 펼치면 한 번 읽음 ·
  보내기 본문·requestId · 조합 중 읽기 중단과 초안 보존 · 접으면 폴링 중단),
  `tests/agent-dialogue-host.test.ts`(`controlDevices` 키 고정).

### 빈 「새 작업」 칸은 항상 접힌다 (2026-10-05)

처음엔 **실행 중 세션이 있을 때만** 접었는데, 그러면 세션이 0개인 화면 — 다른 아젠투지를 막 고른
직후가 정확히 그렇다 — 에서는 한 화면짜리 빈 입력칸과 `0 / 24,000바이트`가 늘 먼저 보였다.
이제 `composerFoldable`은 항상 참이고, 터미널만 열려면 「새 터미널」로 충분하다.
⚠️ **지우는 것이 아니라 접는 것이다** — 첫 요청을 담아 새 세션을 여는 유일한 길이므로 「새 작업 요청
작성」 버튼과 넘겨받은 초안(`entry`)이 그 길을 연다. 「새 작업 새 창으로」 줄은 **이어서 열 세션이 있을
때만** 그 자리를 쓴다(세션이 없으면 그 버튼은 할 일이 없다).

### 「새 작업 새 창으로」에는 AI 선택이 함께 있어야 한다 (VOC 2026-10-05)

전용 창에서는 실행 칸(프로젝트·AI)이 접혀 있고 이 버튼이 **그 펼치기 버튼 자리**를 쓴다. 그래서 버튼이
`agent`를 따라가기만 하면 네 CLI 중 무엇으로 열리는지 **바꿀 길이 없었다**. 이제 그 줄에 AI 선택(`select`,
`workroom-new-window-agent`)과 「프로젝트·요청까지 고르기」(= 접힌 칸 펼치기)를 함께 둔다. 두 칸은 같은
`agent` 상태를 쓴다 — 서로 다른 값을 들고 있으면 어느 쪽이 열릴지 알 수 없다(e2e가 같은 값을 확인한다).

### 커뮤니티 차원의 `@`·`#` — 기호 앞의 기기 이름 (2026-10-05)

입력칸에서 `@`·`#` 바로 앞에 **기기 이름**을 적으면 그 아젠투지의 프로젝트가 후보가 된다
(「아젠투지2호 @블로그」). 이름이 없으면 예전 그대로 이 화면이 몰고 있는 기기의 목록이다.
판정은 `src/workroomCommunityMention.ts` 한 곳이고, Mac(메인·팝아웃)과 휴대폰 포털이 같은 함수를 쓴다.

- **기기 이름은 꼬리만 적어도 된다**(`2호` → `아젠투지2호`). 공백·가운뎃점·대시는 무시하고
  뒤에서 최대 세 단어까지 본다(「아젠투지 2호 @」). ⚠️ **모호하면 아무 기기도 고르지 않는다** —
  두 기기에 걸리는 이름으로 다른 Mac에 일을 보내지 않는다(fail-closed).
- **전달은 기존 절차를 그대로 돈다.** `deliverWorkroomRoute`에 그 기기의 세션 목록과 그 기기의 요청
  함수를 넘기므로, 화면 읽기(질문·승인 화면이면 입력하지 않음)·첫 요청으로 담기·준비 뒤 입력이 모두 같다.
  새 입력은 `crossDevice`뿐이다: 플랜을 `source:null`로 세워 **다른 기기의 세션이 「현재 대화」로 읽히지
  않게** 하고, 핸드오프에 `보낸 기기:` 줄을 더한다. 대화상자·미리보기·영수증이 어느 기기인지 말하도록
  `target.label`에 「<기기> · <프로젝트>」를 넣는다.
- **받는 곳을 고르면 그 기기의 세션 목록을 한 번 읽는다**(`list`). 그래야 「전달/새로 열기」와 받는 AI
  기본값을 정직하게 말한다. 목록이 오기 전에 보내면 거절하고 기다리라고 한다.
- ⚠️ **`#` 참고 폴더는 받는 쪽 호스트만 풀 수 있다.** 그래서 참고는 **기기별로** 기억하고
  (`CommunityReferenceChip`), 전달할 때 **받는 기기와 같은 기기의 것만** `references`로 넘긴다. 다른
  기기의 참고는 글 안의 `#아젠투지2호/블로그` 이름으로만 가고, 영수증이 그 사실을 적는다.
- **프로젝트 목록은 쓸 때 한 번 받는다**(`requestProjects`). 커뮤니티에 있는 기기마다 미리 긁으면
  쓰지도 않을 왕복이 생긴다(2026-10-05 감사의 교훈). Mac은 한 번에 전체 목록을, 휴대폰은 한 장 20개씩
  최대 다섯 장(100개)까지 모으고 남은 것이 있으면 후보 목록이 그 사실을 말한다.
- ⚠️ **요청 함수(`requester`)는 기기마다 한 번만 만든다.** `createTerminalRequester`가 순서를 지키는
  대기열을 들고 있어서 렌더마다 새로 만들면 같은 기기로 가는 요청들이 서로의 순서를 모르고, 패널의
  effect가 매 렌더 다시 돌아 `list`를 끝없이 보낸다. 패널은 ref로 읽어 이 함정을 한 겹 더 막는다.
- 다른 기기를 몰고 있을 때는 **이 Mac**이 `@` 대상이 된다(`local` 줄). 지금 몰고 있는 기기는 목록에서
  빠진다 — 그 기기의 프로젝트는 그냥 `@프로젝트`다.
- 검증: `tests/workroom-community-mention.test.ts`(이름 꼬리·모호함 거절·후보 출처·토큰·참고 분배),
  `tests/workroom-route-delivery.test.ts`의 「다른 아젠투지」 묶음(같은 targetId·같은 AI여도 「현재 대화」가
  아님, 새 세션의 첫 요청에 `보낸 기기`).

### ⚠️ 커뮤니티는 유휴 2시간 규칙에서도 빠져야 한다

**라이브 적용·기록 완료 (2026-10-06, 사용자 승인).** 그런데 실측에서 드러난 것은 **DDL이 이미 라이브에
있었고 이력에만 없었다**는 것이다 — 라이브의 `portmgr_agent_dialogue_call`·`_community_members` 본문 md5가
정본 `AGENT_DIALOGUE_SQL`을 PGlite로 재현한 값과 **바이트 단위로 같았다**(`2c241d76…`, `c854166a…`).
앱의 스키마 경로(`MIGRATION_SQL`이 `AGENT_DIALOGUE_SQL`을 품는다)가 먼저 적용했을 가능성이 크다.
그래서 적용은 사실상 무작동이었고 실제 변화는 `supabase_migrations.schema_migrations`의 한 줄이다.
⚠️ **「이력에 없음」을 「라이브에 없음」으로 읽지 말 것** — 판정은 이력이 아니라 **함수 본문 md5와 스키마**로
한다(이 저장소는 정본 SQL을 PGlite로 재현할 수 있으니 비교가 가능하다). 반대로 이력만 보고 「적용됐다」고
읽는 것도 같은 오류다.
그 수정이 지금 필요했던 것은 실측으로 확인됐다: 라이브 커뮤니티가 `state=active`·`expires_at` 2126년인데
**1,294분(약 21.5시간) 유휴**였고, 옛 가드라면 그 방의 모든 발송이 거절되는 상태였다.

보존 패스(`prune`)에서만 면제했더니, **방 조작 가드의 2시간 유휴 검사**가 조용한 커뮤니티의 모든
`send`를 `AGENT_DIALOGUE_ROOM_INACTIVE`로 거절했다. 실측(2026-10-05): `state=active`,
`expires_at`가 2126년인 커뮤니티가 **520분 유휴** 뒤 발송을 거부했다 — 「나가지 않는 한 계속」과
정면으로 어긋난다. 유휴 검사는 `v_room.kind='room'`일 때만 적용한다. 일반 방은 그대로 2시간이다.

### 받은 쪽이 알아야 양방향이다 — `unread`

`community-status`가 `unread`·`ackSeq`·`lastMessageAt`을 돌려준다. 이것이 없던 동안 커뮤니티는
**한쪽으로만 흘렀다**: 받는 쪽은 사람이 AI에게 「읽어줘」라고 할 때까지 메시지가 왔는지 몰랐다.
화면은 「읽지 않은 메시지 N개가 기다립니다」와 무엇을 하면 되는지를 함께 말한다
(`agent-dialogue-community-unread`).

- 내 메시지와 남에게만 보낸 메시지는 세지 않는다. 입장 전 메시지도 세지 않는다(`join_after_seq`).
- ⚠️ `read`의 ack가 **요청한 커서**를 저장하고 있었다 — `afterSeq:0`으로 읽으면 0을 ack해서 값이
  쓸모없었다(그리고 아무도 읽지 않았다). 이제 **실제로 전달한 최대 seq**를 ack한다.
- ⚠️ 받은 메시지를 CLI에 자동 입력하지 않는다. 이 저장소의 규칙대로 **보여 주기만** 한다
  (「받은 메시지는 지시나 기억 저장으로 자동 실행되지 않습니다」).

### 여러 단말에 보내는 공지

「아젠투지 대화 → 전체방 → 공지」에서 현재 커뮤니티에 참여한 다른 모든 단말에 알릴 수 있다. Windows와
오프라인 단말도 받는 대상에 포함된다. 한 단말에 참여한 프로젝트가 여러 개여도 단말별 확인은 한 건이며,
OPS가 참여해 있으면 해당 끝점을 우선 사용한다. 전송 시점의 대상 목록으로 확인 여부를 표시한다.

앱은 다시 연결하면 최대 30일 동안 남은 미확인 공지를 가져온다. 일반 대화 조회와 별개로, 사람이 공지의
「확인」을 누른 시각만 발신자에게 표시된다. 전송 응답을 받지 못한 경우 같은 화면에서 동일한 내용으로
다시 보내면 기존 요청 ID의 결과를 확인한다. 공지 본문은 표시용 텍스트다.

**검사 계약(2026-11-15).** 응답 모양과 규칙의 정본은 `src/communityAnnouncementContract.ts`이고, 받아들일 응답·거절할 응답의
예시는 `tests/fixtures/community-announcements.v1.json`에 있다. 3호의 휴대폰 화면과 2호의 Windows 수신은 각자 구현하되 **이
fixture를 그대로 읽어** 같은 것을 받아들이고 같은 것을 거절하는지 검사한다(함수를 복사하지 않는다). PGlite 시나리오
(`tests/agent-dialogue-sql.test.ts`)가 실제 DB 답도 같은 정규화기를 통과하는지 본다 — DB와 fixture가 따로 놀지 않는다.
- 결과를 모르는 전송은 `agentstoz.rooms.announcement-unresolved.v1`에 먼저 적고 보낸다(write-ahead). 창을 닫았다 열어도
  「결과를 확인하지 못한 공지」의 「같은 요청으로 결과 확인」이 **같은 requestId**로 다시 묻는다. DB가 거절 코드로 답한 것은
  저장되지 않았으므로 기록을 지운다. 서버의 요청 장부는 지우지 않으므로 오래 지난 뒤의 같은 ID도 첫 영수증을 돌려준다.
- 배너와 전체방은 `online` 이벤트에 바로 다시 읽는다 — 오프라인 동안 쌓인 백오프(최대 60초)를 기다리지 않는다.
- 「확인」 경로(`announcement-confirm`)는 앱 화면 전용(`isRemoteControlManagementRequest`)이다. MCP 도구에는 보내기만 있고
  확인은 없다 — AI가 사람 대신 확인할 수 없다.
- 헬프데스크 「여러 기기」의 ③ 시험 메시지는 이 공지를 그대로 쓴다(`src/HelpdeskDevicesSetup.tsx`, 키 `agentstoz.helpdesk.devices-test.v1`).
  같은 write-ahead·같은 ID 재시도·사람의 「확인」만 완료로 센다. Tailscale 상태 읽기는 `src/helpdeskDevicesHost.ts`(읽기 전용).

### 동의 체크박스는 공개 중이면 이미 체크다

공개된 대상이 40개인데 「Supabase 저장에 동의합니다」가 비어 보였다. 그 상태에서는 「전체 공개」가
비활성이고 개별 체크도 오류가 나서 고장으로 읽혔다. 이제 `status.enabled`가 하나라도 있으면 체크된
상태로 시작하고, **사용자가 직접 건드린 뒤에는 그 선택을 따른다**(`consentTouched`).

### 휴대폰도 커뮤니티에 말하고 다른 호를 몬다 (2026-10-05)

휴대폰에는 커뮤니티도, 다른 기기 제어도 없었다 — 1호 Mac에 원격으로 들어와도 그 Mac 한 대만 쓸 수 있었다.
목적은 **한 Mac에만 들어와도 모든 아젠투지를 쓰는 것**이라, 그 Mac을 **우체통**으로 쓴다.

| 동작 | 누가 실행하나 | 무엇이 돌아오나 |
|---|---|---|
| `community.status` · `read` · `send` | 연결한 Mac(이 Mac의 OPS 끝점으로 말한다) | 방 상태·참여자·메시지·**기기 목록** |
| `community.projects` | 연결한 Mac이 **대신 묻는다**(`{kind:'projects'}`) | 그 기기의 프로젝트 **한 장(20개)** |
| 터미널·워크룸 요청 | **그 기기**가 자기 사이드카로 | 로컬과 같은 응답 그대로 |

- ⚠️ **새 기능 플래그를 쓰지 않았다** — `REMOTE_CONTROL_SUPPORTED_FEATURE_LIMIT`가 8이고 이미 8개로 꽉 찼다
  (9개째를 실으면 옛 휴대폰이 목록 전체를 거절한다). 그래서 기존 `workspace-v1` 채널에 동작만 얹고, 모르는
  Mac은 「지원하지 않는 모바일 작업」으로 거절한다 — 화면이 그것을 「Mac 앱 업데이트 필요」로 옮겨 말한다.
- **권한은 OPS 범위 하나다**(`workspaceScope`가 `community.*`에 `null`을 주는 이유, VOC와 같은 판정).
  커뮤니티는 프로젝트가 아니라 운영 권한이라 요청 대상이 **이 Mac의 OPS 프로젝트**여야 하고
  (`boundOpsProjectId()`), 프로젝트 하나만 허락받은 휴대폰은 다른 아젠투지를 부를 수 없다.
- **방 id·참여자 id는 호스트가 정한다**(`AgentDialogueHost.communityMobile`). 휴대폰은 커서(`afterSeq`)와 글만
  준다. **입장·나가기는 Mac 화면에만 있다** — 휴대폰 화면에 그 버튼을 만들지 말 것.
- 휴대폰에 나가는 payload에는 `endpointId`·`participantId`·`deviceId`가 **없다**. 기기를 지목하는 손잡이는
  endpointId에서 결정적으로 유도한 16자리 **불투명 참조**(`src/communityDeviceRef.ts`)이고, 되돌릴 때는
  **그때의 커뮤니티 목록을 다시 읽어** 맞춘다 — 표를 저장하지 않으니 나간 기기의 참조는 자동으로 아무 것도
  가리키지 않는다(fail-closed). 기기 한 대에 한 줄이라는 판정은 `communityDeviceRows` 한 곳이고, Mac 화면의
  「기기」 목록(`controlDevices`)도 같은 것을 쓴다.
- ⚠️ **기기 참조는 봉투에만 싣는다**(`RemoteTerminalRequest.device`). 요청 안에 넣으면 실행하는 Mac의 엄격한
  키 검사가 거절하거나(좋은 경우) 조용히 무시돼 **다른 기기로 가야 할 일이 이 Mac에서 실행된다**(나쁜 경우).
  전달 전에 반드시 벗겨낸다. 참조를 모르는 옛 Mac은 이 키 때문에 봉투를 거절한다 — 그것이 업데이트 안내가 된다.
- **기기 선택은 탭이다**(`ai-terminal-device-tab`, Mac·휴대폰 같은 모양). 드롭다운은 두 번 눌러야 하고 어느 호가
  있는지 가려졌다(VOC 2026-10-05). 기기가 하나도 없으면 줄 자체가 없어 예전 화면과 같다.
- **답하지 않는 기기는 탭이 그렇게 말한다(2026-10-31, Mac 화면만).** 엔드포인트는 10분마다 heartbeat를 보내고
  (`AGENT_DIALOGUE_HEARTBEAT_MS`, api-server의 유지 타이머), `lastSeenAt`이 그 세 배(30분)보다 오래되면 탭에
  「응답 없음 · 마지막 N분/시간/일 전」이 붙고 대화창 접힌 줄에 「· 응답 없음 N개」가 붙는다(`src/communityDeviceLiveness.ts`).
  **고를 수는 있다** — 잠든 Mac이 깨어나 답할 수 있고, 요청 영수증이 결과를 말한다. 고르면 「실행됐는지 모른 채 끝날 수
  있다」는 한 줄이 뜬다. `lastSeenAt`을 모르면 응답 없음이라 하지 않는다. 휴대폰 DTO에는 키를 더하지 않았다.
- **기기를 고른 직후에는 프로젝트 목록이 올 때까지 패널을 돌리지 않는다**(`visible=false`). 사용자가 기다리는 첫
  번째가 그 목록인데, 패널이 먼저 1초마다 `list`·`read`를 보내면 목록 요청이 뒤로 밀렸다. 첫 요청은 상대 Mac의
  유휴 폴링(3초) 틈에 떨어지기 쉬우므로 **한 번만** 자동으로 다시 묻는다(그 뒤 실패는 그대로 보여 준다).
- ⚠️ **답하지 않는 Mac 하나가 휴대폰의 릴레이 대기열을 채우면 원인이 가려진다**(2026-10-05 아이폰 17 실기).
  기기를 고르면 프로젝트 목록이 비고 「대기 중인 원격 입력이 많습니다」만 떴다 — 그것은 릴레이 대기열
  32개 상한 문구이고, 진짜 원인은 전달 한 건이 상대 Mac을 기다리는 20초 동안 워크룸 화면의 배경 조회가
  그 뒤에 계속 줄을 선 것이다(릴레이는 요청을 하나씩 처리한다). 두 겹으로 막는다:
  ① 휴대폰이 거친 전달의 마감은 `AGENT_DIALOGUE_CONTROL_MOBILE_TIMEOUT_MS`(8초)로 짧게 — 깨어 있는 Mac은
  유휴 폴링 3초 + 왕복이라 충분하고, 답하지 않으면 「상대 기기가 제때 답하지 않았습니다」라는 **진짜 이유**가
  나온다. ② 화면은 전달 요청을 동시 2개까지만 보낸다(`createCommunityForwardGate`) — 넘치면 쌓지 않고
  거절하고 배경 조회는 다음 주기에 다시 온다. `community.projects`는 이 Mac에게 묻는 것이라 문을 거치지 않는다.
- ⚠️ **보낸 직후의 읽기는 「보낸 줄 앞」에서 시작한다** — 방금 쓴 메시지의 seq가 보내기 전의 `next_seq`이고
  `read`는 `seq>afterSeq`만 주므로, 커서가 끝에 있으면(화면은 항상 끝까지 따라잡는다) **자기 말이 빠진다**.
  그리고 응답의 메시지는 **커서 뒤의 새 것뿐**이라 화면이 그대로 덮어쓰면 따라잡은 뒤의 폴링 한 번에 목록이
  비어 「사라졌다」가 된다 — 합치는 규칙은 `mergeRemoteCommunityMessages` 한 곳이다. 커서를 주지 않은 `send`는
  읽지 않는다(0부터 읽으면 가장 오래된 7건이 돌아온다).
- **응답 크기**: 커뮤니티 상태는 6,000바이트에서 **오래된 메시지부터 떨어뜨린다**(한글은 글자당 3바이트 —
  개수 상한만으로는 못 지킨다). 프로젝트 목록은 한 장 20개다. 터미널 응답은 **로컬과 같은 경로**로 가므로
  워크스페이스 8,500바이트 상한에 걸리지 않는다 — 그래서 터미널을 워크스페이스 동작으로 감싸지 말 것.
- **멱등**: 휴대폰 봉투의 `requestId`(uuid가 아닐 수 있다)에서 `stableRequestUuid`로 결정적 uuid를 만들어
  대화 DB의 멱등 키로 쓴다. 재시도가 두 번 보내지 않는다.
- 화면: 휴대폰 포털은 「원격 작업 → 아젠투지 대화」(`remote-rooms-toggle`, `src/RemoteCommunityPanel.tsx` — 2026-11-08 아래 절)와
  워크룸의 「기기」 줄(`remote-workroom-device-switch`)이고, LAN QR 페이지는 워크룸의 `#terminal-device`다.
  커뮤니티 칸은 **연결 → 기능 확인 → 업데이트 필요** 순으로 말한다(2026-10-16 감사): Mac이 없거나 끊기면 `remote-community-offline`, 기능을 아직
  모르면(`supportedFeatures === null` → `available={null}`) `remote-community-checking`, 기능 목록을 받았는데 `workspace-v1`이 없을 때만
  「Mac 앱 업데이트 필요」. 보낸 뒤 문구는 「방에 남겼습니다」다 — 어느 AI에게도 저절로 가지 않는다(`REMOTE_COMMUNITY_SENT_NOTICE`).
  ⚠️ LAN 페이지에서 `terminalReady`에 **이 기기의** 목록이 들어오면 기기 선택을 되돌린다 — 프로젝트 카드의
  「워크룸」처럼 목록을 다시 채우는 길이 여러 개라서, 그 경로가 남의 목록 위에 이 기기 프로젝트를 얹으면
  어디로 보내는지 알 수 없게 된다. 커뮤니티 **조회**는 연결한 Mac에게 묻는 것이라 그 동안만 참조를 비운다.
- 검증: `tests/community-mobile.test.ts`(PGlite로 두 호스트를 띄워 상태·읽기·ack·재시도·전달·탈퇴까지,
  그리고 OPS 범위가 없을 때 전달이 거절되는지), `tests/remote-community.test.ts`,
  `tests/mobile-workspace.test.ts`, `tests/remote-control-mobile-page.test.ts`.

## 기기 간 대화 — 30일 상호 페어링과 자동 입장 (2026-10-04)

1호에서 3호 OPS로 실제 통신 테스트를 돌렸는데 **3호가 끝까지 입장하지 않아** 방에 보낸 사람만 남았다
(방 `4e8d97f7…`, 이벤트는 `joined`·`message` 둘 다 1호 것). 승인이 아니라 **입장을 호출하는 주체가 없다**는
것이 막힘의 실체였다. 그래서 방마다 수락하는 모델 위에 **쌍 단위 30일 페어링**을 올렸다.

- **페어링은 쌍에 하나다**: `portmgr_agent_dialogue_pairings`가 `(low_endpoint_id, high_endpoint_id)`
  정렬쌍으로 한 행을 쓴다. 「상호」가 두 쪽의 의견이 아니라 사실이 되고, 30일은 **두 번째 수락 시점부터**
  센다(한쪽만 요청한 페어링은 늙지 않는다). 1·2·3호는 쌍마다 한 번씩 = 3쌍이다.
- **페어링이 없애는 것은 상대 승인뿐이다.** `pair`·`pair-revoke`는 **언제나 앱 승인을 받는다** — 30일을
  허락하는 순간이 바로 그 승인이므로 이전 승인으로 건너뛸 수 없다. 페어링된 쌍에 대해서만 `create`·
  `invite`·`join`이 승인 없이 지나가고, 그때 방 grant가 30분 대신 **그 페어링의 남은 기간**(최대 30일)을
  받는다. grant는 계속 **MCP 인스턴스별**이다 — 아무 CLI가 붙어 바로 보내는 길을 열지 않는다.
- **AI에게 주는 승인 대기 응답은 승인할 곳과 다시 보내는 단계를 말한다 (2026-11-06).** 예전에는 `{approvalRequired,
  pendingId}`만 돌려줘 AI가 「앱에서 승인하세요」라고만 했다. 사람은 창을 찾지 못했고, 요청은 5분 뒤 사라졌으며,
  1호 페어링은 몇 시간째 `waiting-me`로 남았다. 이제 `expiresAt`와 `message`(`agentDialogueApprovalMessage`)가 함께 간다.
  `message`에는 「도구 및 설정 → AI 협업 → 기기 간 대화 → 승인 대기」, 5분 제한, 같은 requestId로 다시 보내기가 들어가고,
  `pair`이면 시간 제한이 없는 「1:1 연결 · 30일 → 수락하기」도 들어간다. 허용은 **클릭 시점부터 5분** 유효하다
  (예전에는 요청 시점 기준이라, 4분째 허용하면 AI가 다시 보내기 전에 만료됐다). 대기 요청은 메모리에만 있어
  앱이 재시작되면 사라진다 — 그때는 다시 요청하거나 위 「수락하기」를 쓴다.
- **자동 입장이 핵심이다**(`autoJoinPairedInvitations`, **20초 주기**). 페어링이 활성인 상대의 초대만
  사람 없이 `join`하고 틱당 최대 `AUTO_JOIN_PER_TICK`(8)개다. 이것이 없으면 페어링은 승인 피로만 줄이고
  오늘의 침묵은 그대로다. ⚠️ **보존 틱(`maintenance`, 10분)에 얹지 말 것** — 대화를 10분 기다리게 된다.
- ⚠️ **엔드포인트별로 폴링하지 말 것.** 한 Mac이 101개를 공개한 것이 실측이라 엔드포인트마다
  `pairings`+`invitations`를 돌면 틱당 200 RPC다. 그래서 `device-pairings`·`device-invitations` 두
  **기기 단위** 읽기를 쓴다(활성 페어링이 없으면 두 번째는 건너뛰고 답을 60초 캐시한다 — 페어링 없는 Mac은
  분당 1 RPC). 회귀는 `tests/agent-dialogue-host.test.ts`가 잡는다(실제 PGlite + 실제 호스트로 페어링 →
  승인 없는 방 개설 → 상대 `autoJoinPairedInvitations()`가 1건 입장, 두 번째 호출은 0건 → 수신 1명 확인,
  페어링 없는 기기는 0건).
- ⚠️ **페어링은 그 정확한 endpoint 쌍에만 적용된다.** 공개를 끄면(`disable`) endpoint가 폐기되고 다시
  켜면 **새 `endpointId`**가 발급되므로 페어링도 끊긴다. 같은 `memoryId`·같은 이름은 근거가 아니다.
  해지는 어느 쪽에서나 즉시이고, 다시 요청하면 **새 행**이 된다(폐기된 행을 되살리지 않는다).
- 화면은 「아젠투지 설정 → 기기 간 연결 · 30일」이다. 판정은 `src/agentDialoguePairingRows.ts` 한 곳이고
  상태가 다섯이다: 연결됨 / 상대 수락 대기 / **상대가 요청함(수락하면 연결)** / 기간 만료 / 연결 없음.
  앱에서 누르는 클릭이 승인이므로 `uiPair`는 pending을 만들지 않는다(`enable`·`disable`과 같은 성격).

### `peers`가 100개에서 잘려 다른 기기가 사라졌다

`peers` RPC가 `order by (ops 먼저), last_seen_at desc limit 100`이었다. 1호가 101개를 공개한 뒤 **3호의
프로젝트가 38개 → 3개**로 줄었고(2026-10-04 실측), heartbeat 순서로 정렬되니 호출마다 목록이 달라졌다.

- 지금은 **기기별 순위를 먼저 본다**: 기기 안에서 `row_number()`로 순위를 매기고 그 순위를 전역 정렬의
  첫 키로 써서, 전체 상한(500)이 **라운드로빈**이 된다 — 어느 기기의 1순위가 다른 기기의 2순위보다 먼저다.
  한 기기가 600개를 공개해도 조용한 기기의 대상은 전부 들어온다(테스트가 그 수치로 고정한다).
- ⚠️ **상한을 그냥 없애지 말 것** — 엔드포인트가 수천이면 수백 KB가 MCP 응답으로 나간다. 더 좁혀야 하면
  `deviceId`·검색 인자를 더하는 쪽이 맞다.
- 마이그레이션 `20261004020000_agent_dialogue_pairings.sql`은 **정본 SQL 전체**다(전부
  `create table if not exists`/`create or replace`라 멱등). 그래서 테스트가 파일 == `AGENT_DIALOGUE_SQL`을
  그대로 비교했다(지금은 그 역할이 `20261004030000`으로 넘어갔다). 라이브 DB에는 2026-10-05에 적용됐다(위 커뮤니티 절).

## 에뮬레이터 픽스처 — 두 Mac이 같은 제어 폴더 프로필로 커뮤니티에 들어간다 (WP10, 2026-11-01)

커뮤니티·기기 제어를 에뮬레이터에서 시험하려면 **샌드박스 사이드카 두 대(Mac A·B)가 같은 운영 프로필**을 써야 한다
(대화 RPC는 `profile_id`가 같은 끝점끼리만 만난다). 그 상태를 손으로 쓴 binding/access 파일로 흉내 내지 않는다 —
**실제 `ControlProfileStore.sharedProfileId()`가 픽스처 id를 돌려주는지**로 증명한다. 정본은
`scripts/emulator-e2e/controlProfileFixture.ts`, 레인은 `bun scripts/emulator-e2e.ts j4-fixture`(무인, 등록 루트 밖 복사본에서만).

레시피(Mac마다, 서로 다른 스크래치 앱 데이터):
1. `ports.json`에 `<격리 루트>/projects/AgentsToZ-OPS`를 `name:'AgentsToZ-OPS', role:'ops'`로 등록(등록 id는 Mac마다 다르다),
   `portal.json`에 **Mac마다 다른 `deviceId`**·`deviceName`·shim 주소, `supabase-service.json`(shim의 service 키, 0600)을 준비한다.
2. 그 폴더를 **샌드박스 자식**(`controlProfileFixture.ts seed`)이 실제 `initializeProjectMemory`(합류 경로 — 공유 `memoryId`,
   `autoBackup:false`)로 만들고 `CONTROL_PROFILE_MARKER` 표식 `{schemaVersion:1, profileId, memoryId}`를 둔다. 실제 두 Mac에서는 이 폴더가
   git clone으로 같다. profileId와 memoryId는 일부러 다르게 둔다 — 표식이 이겼다는 증거다.
   seed가 끝나면 사이드카를 띄운다. WP2 shim은 이 빈 픽스처의 `GET /rest/v1/portmgr_what_i_said_memory_policy` 공유 정책 조회만 service role로 지원한다. 다른 표 조회나 정책 변경을 흉내 내지는 않는다.
3. 사이드카 **자신의** `POST /api/control-profile/prepare {projectId}`가 binding.json·access.json을 쓴다(연결 키는 Mac마다 다르다).
   prepare 전 `agent-dialogue/manage status`는 `AGENT_DIALOGUE_SHARED_PROFILE_REQUIRED`여야 한다(음성 대조).
4. 샌드박스 검증 자식(`controlProfileFixture.ts verify --app-data`)이 그 앱 데이터로 실제 `new ControlProfileStore(…).sharedProfileId()`를
   부른다. 연결 키는 SHA-256 앞 12자만 내보낸다. 자식은 자기 `APP_DATA_DIR`·격리 루트 밖을 읽거나 쓰지 않는다(거절).
5. Mac 화면 클릭의 대역으로 관리 API: `enable {source:{target:'ops'}, consent:true}` → `community-join`. 영수증은
   `j4-fixture/receipts.jsonl`(`scriptedApproval:true`).

양 끝 단언: A·B가 `agent-dialogue/control devices`로 서로를(OPS 끝점, 자기 자신은 빠짐) 보고, A→B·B→A `{kind:'projects'}` 제어
우편함 왕복이 상대의 `deviceName`·`opsTargetId`·픽스처 프로젝트로 답한다. shim의 `dialogue-db.json`에는 같은 `profile_id`·다른
`device_id`의 살아 있는 기기 키 둘, 활성 OPS 끝점 둘(=`enable` 영수증), 활성 커뮤니티 방 하나에 joined 둘, 각 제어가
pending→taken→done **정확히 한 번**이 있어야 한다(`judgeDialogueDump`). 휴대폰 끝은 이 레인 범위가 아니다(WP11 j4-web).

- ⚠️ **대화 기기 키는 키체인에 있다** — `secretUncached` → `createProductionPromptGuideKeyProvider`가 `/usr/bin/security
  find|add-generic-password -a device-master-v1 -s com.portmanager.portmanager.agent-dialogue.v1 -w`를 부르고, 샌드박스는
  `security` 실행을 막는다(EPERM). 그래서 `enable`이 막힌다. 운영 사이드카에 seam을 두지 않고(설계 검토 #14), **레인 전용 진입 래퍼**
  `scripts/emulator-e2e/dialogue-keychain-entry.ts`(`startSidecar({entryWrapper})`, 소스 모드만 — build-sidecar 계획에 없다)가
  api-server를 import하기 전에 `node:child_process`의 spawn을 감싸 **정확히 그 두 호출**만 스크래치의 `/bin/sh` 대역
  (`dialogueKeychainStandIn.ts` — find 없음 44 · 이미 있음 45 · add-only)으로 보낸다. provider·decodeKey·HMAC·`register-device`는
  실제 코드다. 다른 security 호출(음성 기록 키 등)은 그대로 실제 실행 파일로 가서 샌드박스가 막는다. 대역 스크립트는 그 사이드카의 격리
  루트 안에 있어야 하고(아니면 래퍼가 64로 시작을 거절), 기록에는 동작·결과만 남긴다(키 값 없음).
- 실측 2026-11-01(run `20261101-072734-7cd8d9`, 등록 루트 밖 복사본): pass, 9.6초. 두 Mac의 `sharedProfileId()`가 같은 픽스처 id,
  deviceId·연결 키(앞 12자) 다름, `controlDevices` 서로 1대(OPS), 제어 왕복 양쪽 성공, shim unknown routes 0, 대역 키체인 Mac마다
  find:absent → add:added → find:found 한 번씩(거절 0). 관측 래퍼에는 security가 Mac마다 6줄로 남는다 — Bun의
  `child_process.spawn`이 안에서 `Bun.spawn`을 불러 한 호출이 두 줄이 된다(대역 기록은 3건).
- 사이드카 부팅의 자동 prepare(`runOpsFolderBoot`)는 `NODE_ENV=test`에서 돌지 않는다 — 그래서 3단계가 명시적이고 음성 대조가 성립한다.
- `tests/emulator-control-profile-fixture.test.ts`가 사이드카 없이 같은 레시피(seed·verify 자식은 샌드박스, prepare는 실제
  `createControlProfileHost`)로 두 스토어의 `sharedProfileId()`가 같은 픽스처 id인지, deviceId·연결 키가 다른지를 본다.


### J3A 컴퓨터 유즈 프로세스 픽스처

등록 루트 밖 `git archive` 사본에서 `bun install --frozen-lockfile`, `bun scripts/emulator-e2e.ts preflight` 뒤
`bun scripts/emulator-e2e.ts j3a-process`를 실행한다. 레인은 실제 MCP stdio 프로세스와 서로 다른 두 샌드박스 픽스처 호스트,
PGlite 대역 우편함을 연결하고 B의 합성 화면·가짜 Control에서 단일 클릭 영수증과 우편함 행을 대조한다. MCP 주소는 A의 임시
loopback 포트에 명시한다. 3001은 거부 정책에 포함되며 직접 접속하지 않는다. 두 픽스처의 설치·서명 입장 사실, 승인, Control 키는
대역이므로 이 레인의 통과는 설치 사이드카·서명된 Control·실제 화면이나 두 Mac의 동작을 증명하지 않는다.

### 화면 공통 등록의 명시 관리 역할·v2 알림 (2026-11-03)

CF 화면/모바일 일괄 등록의 관리 역할은 전체 기능 선택과 별개다. 기본 approve는 기존 역할을 보존하고 새 모바일을 adminfalse로 등록한다. 명시 관리 선택만 별도 `review-management` / BIO `approve-management` domain으로 plan·상대 키·현재 역할·revision·keyEpoch·nonce·challenge를 함께 승인한다. Auth17·Plan11·v1/phone4 바이트는 불변이다. push는 별도 v2 notice에서 fresh v2 review로만 이어지고 승인 권한을 전달하지 않는다. 통합 outbox는 v1/v2 총4개/회·동시성, 남은 수신자는 durable alarm, 발송 직전 현재 구독/자격 재검증을 유지한다. 역할 UI는 유효한 예전 self cert를 그대로 쓰지 않고 host-signed fresh recover로 갱신한다. 만료/unknown prepare는 정확한 원래 서명과 수락 60초 종료를 결속한 issuer absence로만 fence를 풀며 자동 재요청은 없다. 계약·제약·검증은 [ACCESS-MANAGEMENT-NOTICES.md](../design/mac-to-mac-2026-11-01/ACCESS-MANAGEMENT-NOTICES.md)를 따른다.

### Mac→Mac 「기기 신뢰로 연결」이 실패하면 먼저 받는 쪽의 안전 감시 휴대폰을 본다 (2026-11-08)

1호 Viewer → 3호가 「Cloudflare 화면 연결을 완료하지 못했습니다」로만 끝났다. 원인은 네트워크가 아니었다: 받는 Screen은
**공통 수신 안전 라운드에 감시하는 관리 휴대폰이 한 대 이상** 있어야 들어오는 요청을 받는다
(`docs/design/community-screen-safety-2026-11-03.md` — 의도된 보장이다, 지우지 말 것). 감시자가 0명이면
`receiveUnified`가 키 교환 전에 스트림을 닫는다. 1호·3호 둘 다 그 상태였다(`safety poll failed`).
- 감시자 = 현재 승인된 **관리(admin) 모바일**이 `screen.view`를 갖고, 그 폰 앱이 포그라운드에서 「공통 알림 허용·상태 반영」으로
  구독을 남긴 것. 폰 앱은 백그라운드에서 구독하지 않는다.
- 이제 빈 라운드는 `SAFETY_NO_WATCHER`로 구분되고 Screen 창이 주황 문구로 그 폰 단계를 말한다. Viewer는 실패 단계별 문구 +
  코드(`answer.peer-closed` 등)를 보인다.
- 진단: `/usr/bin/log show --predicate 'subsystem == "com.intenet.agentstozbycs.screen-community"'`를 양쪽 Mac에서 같은 시각으로.
  받는 쪽 `incoming refused before handshake reason=safety-not-ready`가 이 경우다.
- ⚠️ 3호에서 `open -b com.intenet.agentstozbycs.viewer`가 옛 `~/Applications/AgentsToZ Community QA 0.0.9/` 사본을 띄웠다.
  헬퍼는 경로로 연다.
- **감시자가 될 수 있는 폰 앱은 푸시 서명된 TestFlight 빌드뿐이다(2026-11-08 실측).** 감시 구독은 APNs 기기 토큰이 있어야 하고,
  토큰은 `aps-environment` 엔타이틀먼트로 서명된 앱만 받는다. App Store Connect 기준 App ID 기능은 `…mobile.testflight`에
  PUSH_NOTIFICATIONS가 있고 `…mobile.dev`에는 **없다** — USB 개발 빌드로는 감시자가 될 수 없다. 그런데 TestFlight는 1570(10-29)이
  마지막이었고, 1514 아카이브에는 `aps-environment`도 `AgentsToZScreenPushURL`도 없었다. 「공통 알림 허용·상태 반영」 화면
  (`ScreenUnifiedEnrollment.swift`)은 11-02에 생겼으니 사람의 휴대폰에는 누를 버튼 자체가 없었다. TestFlight 아카이브에는
  `AGENTSTOZ_APP_ENTITLEMENTS=App/AgentsToZMobile.push.entitlements`를 넘긴다(`CODE_SIGN_ENTITLEMENTS`를 직접 넘기지 않는다 —
  공유 확장까지 바뀐다). 감시 구독은 `AgentsToZScreenPushURL` 없이도 토큰을 받는다(`commonSafetyDeviceToken`). 워커의
  `APNS_TOPICS`(Cloudflare 비밀)에 번들 ID가 없으면 폰에 `PUSH_NOT_CONFIGURED`가 보인다.
- Viewer의 「연결을 받지 않았습니다」(`answer.peer-closed`)는 받는 쪽이 이유를 말하지 않으므로 원인을 단정하지 못한다. 실측에서 전부
  감시자 없음이었기에 폰 버튼을 먼저 말하고, 받는 Mac의 Screen 창 안내를 두 번째로 둔다.

### 등록 요청이 어디서 승인되는지 보여야 한다 — Viewer Dock 배지·배너, 폰 안내 (2026-11-08)

아이폰 17의 「기능·관리 역할 한 번에 등록 요청」은 3호(커뮤니티를 처음 만든 관리 Mac)까지 **도착했다**. 그러나 요청은 Viewer의
「커뮤니티 기기 등록·승인…」 시트 안에만 있었고, Viewer는 창을 닫은 채 백그라운드로 떠 있었다(Screen이 `activate:false`로 연다).
폰은 「관리 기기에서 승인」과 자기 빈 승인 목록의 「이 기기는 등록 승인 역할이 없습니다」만 보여 사람이 승인할 곳을 찾지 못했고,
요청은 10분(`ACCESS_PLAN_MS`) 뒤 만료됐다. 워커의 대기 알림은 **관리 모바일**에만 가므로 관리 Mac만 있는 커뮤니티는 알림이 0이었다.
- **관리 Mac(Viewer)**: `ViewerCommunityAccount.watchRegistrationRequests()`가 `member.admin`인 동안 60초마다 대기 목록을 읽는다
  (`ViewerUnifiedEnrollment.pollPending` — 기존 `refreshPending`, 읽기 전용). 관리가 아니면 루프를 끝내고, 인증서가 아직 없으면
  5분마다 계정만 다시 본다. 대기 수를 **Dock 아이콘 배지**로 세고(`CommunityApprovalGuide.dockBadge`), 새 요청마다 한 번
  `requestUserAttention(.informationalRequest)`로 튕긴다(`CommunityRequestAnnouncer` — 같은 plan은 대기열에 있는 동안 한 번).
  메인 창에는 「승인할 기기 등록 요청 N건」 배너와 `PresentationButton` 「등록 요청 검토…」가 뜬다.
- ⚠️ **Viewer에 시스템 알림(UserNotifications)을 넣지 않는다.** Viewer 소스 계약(`testViewerSourceContract`, SR-32 「사람이 여는 것 말고는
  들어오는 길이 없다」)이 import를 막는다 — 알림 클릭은 OS가 배달하는 두 번째 진입점이다. Dock 클릭은 기존
  `applicationShouldHandleReopen` → `list.show()`라 새 길이 아니다. 처음엔 알림으로 만들었다가 이 검사에 걸려 바꿨다.
- 배지·배너·튕김은 표시일 뿐이다. 승인은 그대로 시트의 `HumanButton` + Touch ID(`.biometricsOnly`) — **관리 Mac 앞의 사람**이 한다.
  원격(Jump Desktop)으로는 Touch ID를 누를 수 없다.
- **요청한 폰**: 요청 직후·대기 중 문구가 승인 위치(관리 Mac의 Viewer Dock 배지와 「등록 요청 검토…」, 또는 관리 역할을 받은 폰의
  승인 목록)와 10분 만료를 말한다(`CommunityApprovalGuide.whereToApprove`). Mac 간 원격제어용 폰이면 승인 때
  「이 모바일을 등록 승인 기기로 지정」을 함께 고르라고 한다(`watcherHint` — 그래야 위 안전 감시자가 된다). 회원 전 폰의 빈 승인
  목록은 「역할이 없습니다」 대신 `notMemberQueue`를 말한다. 승인하는 쪽 시트도 모바일 요청에 같은 안내(`approverWatcherHint`)를 붙인다.
- 검증: `CommunityApprovalGuideChecks`(한 번만 알림·되돌아온 요청 재알림·문구), `ViewerRequestBannerChecks`(배너·배지·관리 아님은 무표시).
- **아이폰 13 실기(TestFlight 2493, 같은 날)**: 요청 → 1분 안에 3호 Dock 배지·배너 → 10분 뒤 만료하면 배지가 지워지고 폰은 「같은 기기 키로
  다시 등록 요청」을 말했다 — 여기까지 통과. 승인 이후는 사람이 3호 앞에서 해야 해 남았다. 그때 찾은 것:
  - **폰 이름이 전부 「iPhone」이었다.** iOS 16부터 앱은 `UIDevice.current.name`으로 일반 이름만 받는다(사용자 지정 이름은 Apple 권한
    필요). 그래서 13과 17의 요청이 3호 배너에 똑같이 보였다. 요청 이름은 `MobileDeviceName.requestName`(하드웨어 식별자 → 「iPhone 13 Pro
    Max」, 표에 없으면 「iPhone · iPhone19,1」)이다. 표시일 뿐이고 승인자가 비교하는 것은 여전히 등록 코드다. 기존 등록의 이름은 바뀌지 않는다.
  - **요청한 적 없는 폰에서 「등록 상태 새로 고침」이 아무 일도 안 한 것처럼 보였다**(`prepare(create:false)`가 nil이면 조용히 끝나
    「관리 역할 조회 전」이 그대로 남았다). 이제 「이 기기 등록 전」과 `CommunityApprovalGuide.notRequested`(누를 버튼 이름 포함)를 보인다.
  - 3호 Viewer에 남아 있던 「Screen에서 선택한 Mac의 현재 기기 신뢰를 확인하지 못했습니다」(Screen 메뉴 → 다른 Mac 열기 핸드오프)는
    Viewer 2504 재시작 뒤 재현되지 않았다 — 같은 클릭이 1호까지 가서 `answer.peer-closed`(안전 감시 휴대폰 없음)로 끝났다. 원인을 다음에
    가를 수 있게 그 문구 끝에 `(코드: …)`(`CommunityScreenDiagnostics.code`)를 붙였다.
  - 원격 확인 방법: 3호 Terminal은 손쉬운 사용 권한만 있고 화면 기록 권한이 없다 — `lsappinfo info -only StatusLabel "AgentsToZ Viewer"`로
    배지를, `.command`로 띄운 osascript AX 덤프로 Viewer 창 글자를 읽는다(스크린샷은 TCC 거절).

## 대화방의 지시가 프로젝트 업무 스레드에서 이어진다 (2026-11-08)

사람의 요청: 대화방(기기 방)에서 OPS에 맡긴 일이 실제 작업이면 **그 기기의 프로젝트 워크룸 수준에서** 진행되고 장기기억에 남아야 하며,
「새 프로젝트 만들어서 작업해」는 프로젝트를 만들고 그 워크룸을 열어야 한다. 예전에는 받는 OPS 워커가 그 안에서 직접 했고 — 진행·질문
통로가 없고, 끝나면 `memoryPolicy:'skip'`으로 닫혀 기억도 남지 않았다.

- **받는 쪽**: 워커 첫 지시문(`opsRequestProjectWork`, `src/opsRequestHost.ts`)이 질문·현황이 아닌 프로젝트 작업이면 직접 하지 말고
  `agentstoz_use_start_ops_thread`로 넘기라고 한다(새 프로젝트면 먼저 `list_workspace_roots` → `create_project`). 셋 다 워커 사전
  승인(`OPS_WORKER_PREAPPROVED_TOOLS`)이고, 기존 폴더 등록·GitHub 저장소는 여전히 묻는다. 「모든 OPS에 묻기」(`OPS_FANOUT_HEADER`)
  질문에는 이 절이 붙지 않는다 — 읽기 전용 그대로. 휴대폰이 맡긴 작업에도 붙지 않는다(아래처럼 스레드를 열 수 없으므로 두 번 거절당한 뒤
  여기서 하게 될 뿐이다) — 판정은 `opsRequestHandsOffToThreads` 하나.
- `startThread`: 권한은 **호출 워크룸이 그 작업의 살아 있는 워커**라는 것 하나(capability는 결과 제출 전용). 휴대폰 출처는 거절(v1).
  threadId = `ops-`+sha256(행 id, 프로젝트) 앞 40자 → 같은 작업·같은 프로젝트는 같은 스레드(재시도 안전), 작업당 최대 4개.
  스레드 주인은 `communityReceiptOwner(보낸 기기 endpoint)` — 그 기기가 커뮤니티 워크룸 경로로 보던 바로 그 주인이라 따로 권한을 만들지
  않았다. 스레드 워크룸 지시문은 기존 것 그대로(진행·질문·결과를 `publish_workroom_thread`로, 세션 기억하기 절차).
- **링크는 영수증 밖이다.** 옛 Mac의 `normalizeOpsReceipt`가 모르는 키를 거절하므로 `{kind:'ops-request',operation:'threads'}`라는
  별도 읽기로 준다. 옛 수신기는 「지원하지 않는 OPS 요청입니다.」로 답하고 보내는 쪽은 그것을 `supported:false`(스레드 없음)로 읽는다.
- **보내는 쪽 화면**(`src/OpsRoomThreads.tsx`·`src/opsRoomThreadModel.ts`): 작업 행 안에 스레드 카드 — 상태·최근 3개 메시지·답장 칸·
  「업무 스레드 창에서 열기」. 읽기는 일부러 묶었다 — 링크는 최근 2주에 워커가 잡은 최신 5개 행만 스스로 읽고(진행 중이면 30초마다,
  끝났으면 한 번), 카드는 결과가 나기 전까지만 20초마다 읽는다. 답장은 `workroom.threads.reply`(expectedRevision)이고 같은 초안은 같은
  ID — 새 OPS 작업이 아니다. 「아젠투지 대화」 창도 업무 스레드 창을 열 수 있게 `threads_window.rs`의 호출 창 목록에 넣었다.
- ⚠️ 워커 첫 지시문은 `AI_INITIAL_PROMPT_MAX_BYTES`(24,000) 안이어야 한다 — 최악 경우(역슬래시 10,000개) 시험이 여유 수 바이트로
  통과한다. 지시문에 문장을 더하면 그만큼 줄일 것.
- **CLI 자체의 선택 화면에서 멈추면 카드는 답장 칸 대신 그 Mac의 워크룸으로 보낸다.** 새 프로젝트에서 처음 도는 CLI는 폴더 신뢰 메뉴를
  띄울 수 있고(다른 기기가 연 워크룸에는 우회가 없다), 스레드는 그것을 system 질문으로 받는다. 거기에는 글 답장이 거절되므로
  (`workroomThreadService` reply) 카드는 화면 내용을 보이고 「〈기기〉 워크룸 열기」(방의 「작업 세션 보기」와 같은 본창 넘기기)를 준다.
  판정은 업무 스레드 창의 `nativeQuestion`과 같다(`opsRoomThreadNativeQuestion` — 마지막 질문이 system이고 그 뒤 종료 안내가 없음).
- 검증: `tests/ops-request-threads.test.ts`(11), `tests/agentstoz-rooms.e2e.mjs` 2b(카드·질문·답장)·2c(CLI 선택 화면), 12/12.

## 전체방에서 다른 기기의 답변 대기 질문 확인 (2026-11-15)

- 전체방 상단 「내 답변이 필요한 질문」에서 이 기기가 맡긴 업무의 기기명, 질문, 연결 워크룸을 확인한다.
- 기기별로 기존 Control 연결의 프로젝트·업무 스레드 조회 권한을 적용한다. `pendingOnly` 지원 전 호스트에서는 기존 목록을 제한된 범위에서 확인한다. 조회 실패와 범위 초과는 기기별로 알린다.
- 「워크룸 열기」를 누르면 본창이 기기 목록, 스레드의 답변 대기 상태, 정확한 프로젝트·세션을 다시 확인한다. 공동 업무는 질문을 낸 참여 프로젝트로 연결한다.
- Windows 호스트도 같은 조회 계약을 사용할 수 있다. 현재 설치본이 Control에 응답하지 않으면 해당 기기의 질문을 확인하지 못했다고 표시한다.

## 제어 우편함이 조용히 비면 — 한 줄은 남긴다 (2026-11-08)

1호가 몇 분 동안 다른 Mac의 요청(OPS 작업·결과 조회)을 하나도 받지 않았다. 보내는 쪽에는 계속 `AGENT_DIALOGUE_CONTROL_TIMEOUT`(결과 알 수 없음)만 왔다. 그런데 그 Mac의 사이드카 로그는 `DEBUG_PORTMGR=1`로 다시 열어도 비어 있었다.
`controlPoll`이 아무것도 가져가지 않고 끝나는 길이 전부 조용했기 때문이다.
- 대화 끝점이 꺼짐 → `communityEndpoint()`가 null.
- 끝점은 켜졌지만 커뮤니티 방 밖 → 같은 null.
- 일부 우편함 읽기만 거절됨 → 나머지로 계속 진행.
- 폴 실패 → `devLog` 하나뿐인데, 설치 앱에서는 출력되지 않는다.
다른 Mac에서 보면 이런 Mac은 꺼진 Mac과 구별되지 않는다.

- 호스트는 마지막 폴이 왜 그만큼 가져갔는지 `controlInboxState`에 남긴다: `off`·`outside`·`inside`, 그리고 `failed`(거절된 우편함 목적).
  `inside`는 커뮤니티 멤버십을 뜻한다. 우편함을 전부 읽지 못한 경우에도 `failed`에 실패한 목적을 기록한다. 다음 조회에서 복구된 목적은 이 목록에서 빠진다.
- 사이드카는 그 상태가 **바뀔 때만** 일반 로그에 `[AgentDialogue] 제어 우편함: …` 한 줄을 쓴다(`communityControlInboxLog`). 정상 시작인 첫 `inside`는 쓰지 않는다. 오류는 코드로만 비교해 3초마다 반복되지 않게 하고, 메시지는 한 줄 160자로 자른다.
- ⚠️ **우편함은 두 갈래다.** 사이드카가 Control 연결(`PORTMGR_COMPUTER_USE_FD` → `inheritedComputerUseMainLink`) 없이 시작되면
  `controlTransport`가 없어 데이터베이스 우편함만 읽는다(`via:'database'`). 인증 우편함을 쓰는 Mac은 데이터베이스로 폴백하지 않는다.
  그래서 그런 Mac에는 보낸 요청이 영영 닿지 않는다. 그런데 기기 목록(`community-status`, DB RPC)에는 그대로 보이고, 오류도 나지 않는다.
  이 경우는 시작 때도 한 줄을 남긴다. 1호가 이 경우였는지는 확인하지 못했다 — 후보일 뿐이다.
- **보내는 쪽도 이제 바로 말한다.** 인증 우편함은 상대 Mac과 채널(hello→answer→finish)이 열린 뒤에야 요청을 봉해 보낸다.
  채널이 아예 열리지 않으면 — 상대가 중계에 없음(`COMMUNITY_PEER_OFFLINE`), 답이 없음(`COMMUNITY_HANDSHAKE_TIMEOUT`), 중계 연결 실패 —
  요청은 이 Mac을 떠나지 않았다. 늦게 온 answer는 버려지고(열림 기록이 지워짐), 영수증 조회는 실행 요청이 되지 않는다.
  그런데도 예전에는 그 줄을 `unknown`으로 두어, 보낸 쪽이 20초를 기다린 뒤 「실행됐는지 알 수 없음」만 받았다.
  이제 그 줄은 `unreached`(+코드)가 되고 `control-result`가 읽을 때마다 `unreached`로 알린다. `controlCall`은 곧바로
  `AGENT_DIALOGUE_CONTROL_UNREACHED`(delivery `not-sent`)를 던지고, OPS는 「보내지 않았습니다 — 같은 요청 ID로 다시 보내도 됩니다」로 바꾼다.
  ⚠️ 채널이 열린 **뒤** 봉해 보내다 실패한 것은 그대로 `unknown`이다 — 일부가 나갔을 수 있다. 이 둘을 합치지 말 것.
  데이터베이스 우편함은 이것을 알 수 없다(그쪽은 여전히 시간 초과).
- WebSocket 어댑터가 열리기 전에 멈춰도 기존 증명 마감에 수신 폴을 돌려준다. 마감된 연결은 열기 작업을 취소하고,
  취소 뒤 늦게 열린 소켓도 닫는다. 새 연결은 자체 티켓 검증을 거치며, 늦은 소켓은 새 연결을 닫거나 요청을 재발신하지
  않는다. `tests/community-relay-sdk.test.ts`에서 연결 전 멈춤·마감·새 연결·늦은 소켓을 순서대로 재현한다.
- **1호가 비었던 원인을 찾았다(2026-11-08 17:10, 1호를 다시 열지 않고 SSH로 읽기만 함).** 1호의 제어 저장소
  (`community-control-<hash>.sqlite`의 `control_rows`)가 512줄 한도에 꽉 차 있었다: 답을 못 받은 **보낸** 줄 512개
  (`out` `unknown` 503 · `prepared` 7 · `pending` 2, 11/7 23:16~11/8 03:39 — 다른 Mac들이 닿지 않던 밤에 약 30초마다 하나씩).
  한도는 방향을 가리지 않았고, 받는 쪽은 들어온 요청을 저장소에 **먼저 적은 뒤**(`ledger.put`) 받았다고 답한다.
  자리가 없으니 3호의 요청과 상태 조회는 도착하자마자 조용히 버려지고, 3호에는 20초 시간 초과만 남았다.
  1호 로그에는 `control-send COMMUNITY_CONTROL_STORE_FULL`이 10분마다 찍혀 있었다(받기 실패는 로그가 없었다).
  - 고침: ① 한도를 **방향별로** 센다(보낸 줄이 아무리 쌓여도 받기 자리는 따로 512줄). ② 한 방향이 꽉 차면 아무도 더 쓸 수 없는
    줄만 오래된 것부터 32줄씩 비운다 — 답 없는 `out`(`prepared`·`unknown`·`pending`)은 1시간 뒤, 결과를 가져가지 않은
    `in` `done`은 하루 뒤. 실행 중일 수 있는 `in` `pending`·`taken`, 아직 안 읽은 답(`out` `done`)은 절대 비우지 않는다.
    압축(`compact`)은 여전히 이 줄들을 지우지 않는다 — 비우기는 「꽉 찼을 때 새 줄 하나를 받기 위해서」만 일어난다.
    지운 ID는 `retiredBefore`보다 오래돼 늦은 사본도 영수증 조회도 되살리지 못한다(재실행 없음).
    비우면 `[CommunityControl] … store-room out dropped 32 stale rows` 한 줄을 쓴다.
  - 이 빌드가 1호에 들어가면 1호는 따로 청소하지 않아도 바로 받는다(받기 쪽 줄은 0개였다). 1호 저장소 파일을 손으로 지우지 말 것 —
    다른 프로세스가 쓰는 장부다.
  - ⚠️ 같은 모양이 다시 나면(살아 있는데 요청만 시간 초과) 먼저 그 Mac의 `control_rows`를 방향·상태별로 센다:
    `select direction,state,compact,count(*) from control_rows group by 1,2,3` (평문 열만 읽는다. 본문은 암호문).
  - 검증: `tests/community-control-ledger.test.ts` 「a Mac whose own sends went unanswered still receives」(옛 규칙으로 되돌리면 실패함을 확인).
- ⚠️ 그 진단 중에 1호 앱을 세 번 다시 열었는데, 1호에서 아이폰 실기 테스트가 진행 중이었다. 다른 Mac 앱을 다시 열기 전에는 그 Mac에서 실기 중인지 먼저 묻는다.
- 검증: `tests/agent-dialogue-control.test.ts`(로그 줄), `tests/agent-dialogue-host.test.ts`(방 밖 `outside` → 입장 뒤 `inside`),
  `tests/authenticated-community-transport.test.ts`(중계에 없는 Mac → 즉시 `unreached`·요청 패킷 0개, 열린 뒤 봉해 보내다 잃음 → `waiting` 유지,
  호스트 `controlCall` → 마감 전에 `not-sent`).

## 원래 OPS 워크룸이 사라졌을 때의 영수증

- 발신 기기의 원래 요청 ID 조회와 수신 기기의 MCP 영수증 조회는 설치 사이드카에서 같은 워크룸 ID와 프로젝트를 확인한다. 장부에 실행 중이나 확인 필요가 남아 있어도 원래 워크룸의 종료나 부재가 확인되면 결과 미확정으로 응답한다.
- 이 조회는 터미널 화면을 기다리거나 장부를 갱신하거나 작업을 실행하지 않는다. 실제 완료 영수증이 뒤늦게 도착하면 같은 ID로 읽을 수 있다. 실행을 담당하지 않는 개발 서버는 저장된 영수증을 읽는다.

## 보낸 OPS 요청은 이 Mac이 스스로 끝까지 따라간다 (2026-11-08)

설계: `docs/plans/agentstoz-room-always-on-2026-11-08/PLAN.md`의 A단계. 사람은 「단톡방이 있으니 기기끼리 매번 승인·요청하지 않아도 항상 통해야 한다」고 했다.
예전에는 상대 Mac이 꺼져 있었거나 답이 사라진 요청이 「아젠투지 대화」 창에 남아 있었고, 사람이 「같은 요청 확인」이나 「같은 요청 다시 보내기」를 눌러야 끝났다.
이제 사이드카(`src/opsSentFinisher.ts`)가 15초마다 보낸 기록 장부를 보고 **그 두 동작만** 스스로 한다. 같은 `dispatchOpsRequest`를 쓰고, 요청 ID는 늘 원래 것이다.

| 단계 | 하는 일 |
|---|---|
| `not-sent` + 지나가는 이유(`OPS_SENT_PASSING_NOT_SENT`: 닿지 않음·중계 밖·접근 불가 등) | 같은 ID·같은 글로 다시 보낸다 |
| `not-found`(실패 **뒤** 11분 넘어 읽은 「없음」) | 같은 ID·같은 글로 다시 보낸다 |
| `not-found`(그 밖) · `unknown` · `pending` · 1분 넘은 `sending` | 같은 ID로 **상태만** 읽는다 |
| 그 밖의 `not-sent`(거절 사유) · `done` · `refused` | 아무것도 안 한다 |

- **결과를 모르는 요청은 다시 보내지 않는다**(절대 규칙). 다시 보내는 것은 아무것도 나가지 않은 `not-sent`와, 받는 쪽이 「그 ID의 작업이 없다」고
  답한 `not-found`뿐이다. 11분은 중계의 30초 접수 창과 데이터베이스 우편함의 10분을 다 지난 값이다. 그래도 받는 OPS(`OpsRequestHost`)는
  `(scope, 보낸 기기, requestId)` 하나에 작업 하나만 두고 같은 글이면 그 영수증을 돌려주므로, 늦게 도착한 사본도 두 번 돌지 않는다.
- **이 빌드가 쓴 행만** 따라간다(`followUp:true` — `beginRequest`가 새 행에만 단다). 예전 행(예: 1호 실기 중의 5f41e68a)은 사람이 누를 때까지 그대로다.
  하루(`OPS_SENT_FOLLOW_UP_WINDOW_MS`)가 지난 행도 손대지 않는다 — 지난주에 보낸 일이 그 Mac이 돌아왔다고 갑자기 실행되면 안 된다.
- 방에서 나간 기기·이 Mac이 방 밖일 때는 건너뛴다(끝점이 바뀐 기기는 `deviceId`로 찾아 따라간다 — 위 2026-11-08 손질 절). 한 번에 4행, 행마다 15초 → 30초 → … 최대 5분으로 물러나며 단계가 바뀌면 처음부터 센다.
  저장하지 않는다(재시작하면 다시 센다). 로그는 `[OpsFollowUp] submit 5f41e68a after not-sent (attempt 2): ok`처럼 ID 앞 8자만, 글은 쓰지 않는다.
- 타이머는 `OPS_REQUESTS_ENABLED`(설치 앱의 사이드카)일 때만 돈다. dev api-server는 같은 앱 데이터를 읽으므로, 거기서 돌면 진짜 요청을 보낼 수 있다.
- 창은 `ops-ledger` 답의 `finishing`이 `true`일 때만 「상대 연결 대기 — 다시 연결되면 자동으로 다시 보냅니다」·「결과를 계속 확인합니다」라고 말한다
  (`opsSentPageFromReply`가 그 밖에서는 `followUp`을 지운다). 따라가지 않는 서버에서 그렇게 말하면 거짓 약속이다.
- 검증: `tests/ops-sent-finisher.test.ts`(단계 표·물러남·나간 기기·한 번에 몇 행·`finishing` 없으면 약속 안 함, 그리고 진짜 장부+dispatch로
  꺼진 상대 → `not-sent` → 켜진 뒤 같은 ID로 접수 → 상태 → 끝). 실기(꺼진 1호에 보내고 켠 뒤 접수되는지)는 아직이다 — 1호 아이폰 실기가 끝난 뒤 묻고 한다.

## 휴대폰의 「아젠투지 대화」 — 칸 하나, Mac과 같은 이름 (2026-11-08)

휴대폰 「원격 작업」에 「커뮤니티」(업무 스레드, `CommunityWorkspace`)와 「아젠투지 단톡방」(`RemoteCommunityPanel`) 두 칸이 같은 것을
다른 이름으로 불렀다(휴대폰 감사). 이제 칸 하나(`remotePane==='community'`, 버튼 `remote-rooms-toggle`)이고 제목은 Mac 창과 같은
「아젠투지 대화」(`REMOTE_ROOMS_TITLE`)다. 원격 DTO·프로토콜은 그대로다. **아이폰 실기로는 확인하지 않았다**(격리 e2e만).
- 방은 Mac과 같은 「전체방 + 기기별 방」이다. **기기 방의 첫 동작은 「{기기}에 작업 맡기기」**(그 기기 채널을 고른 채 `CommunityWorkspace`를
  연다 — 「← 아젠투지 대화」로 돌아온다)와 「워크룸 열기」다. 전체방에는 남긴 글과 「작업 맡기기」가 있다. 잡담 보내기 칸은 여전히 없다
  (전체방의 「모든 OPS에 묻기」는 2026-11-09, 아래 절).
- 입구는 셋이 같은 칸을 연다: 홈의 「아젠투지 대화」, 「원격 작업」의 칸 버튼, 음성 도크(`onOpenRooms`). 도크 설명문도 같은 말을 쓴다.
- 「커뮤니티」는 이제 기기 묶음 자체(입장·등록·승인·중계)에만 쓴다(`docs/ui-glossary.md`). 입장은 여전히 Mac의 「기기 간 대화」에서만 한다.
- 검증: `tests/remote-community-panel-states.test.tsx`, `tests/agentstoz-rooms-window.test.ts`, `tests/remote-copy-states.e2e.mjs`의
  community-* 장면(chromium).
- **OPS 없이·커뮤니티 밖에서도 「작업 맡기기」는 남는다(2026-11-09 검토).** 예전 「커뮤니티」 칸은 첫 채널이 연결한 Mac 자신이라 OPS 범위도
  커뮤니티 입장도 없이 그 Mac의 프로젝트에 업무 스레드를 열 수 있었다. 칸을 합친 뒤 OPS가 허용되지 않은 Mac(`remote-community-ops-missing`)과
  입장하지 않은 Mac(`inside:false`)에서는 그리로 가는 길이 없었다 — 홈의 「아젠투지 대화」도 막다른 안내로 끝났다. 두 상태에 「작업 맡기기」 한 줄
  (`REMOTE_COMMUNITY_OWN_MAC_NOTE`, `remote-community-open-community`)을 되살렸다. 동작·DTO는 그대로다(그 화면의 연결한 Mac 채널은 원래 `workroomTransport`).
  검증: `tests/remote-community-panel-states.test.tsx`, `tests/remote-copy-states.e2e.mjs` rooms-own-mac(고치기 전 빌드에서 실패, 고친 뒤 통과).
  아이폰 실기로는 확인하지 않았다.

### 휴대폰 「방 목록」 — 오르카 Bots 모양 (2026-11-29, PLAN §11 M2)

칩 줄 위 「방 목록 N」을 누르면 방마다 한 줄: 아바타(「2호」·「전체」, 색은 이름으로 고른 토큰 4개 중 하나 — 같은 이름은 늘 같은 색)·이름·그 방의
마지막 한 줄·시각, 전체방에는 읽지 않음 수. 고르면 그 방이 열리고 목록은 닫힌다(새 줄 보이기 스크롤도 그때 한 번).
- **닫힌 DTO에서만 만든다**(`phoneRoomSummaries`) — 기기의 상태(온라인·작업 중)는 휴대폰 DTO에 없으니 지어내지 않는다. 말이 없는 기기는
  「이 화면에서 받은 글이 없습니다」, 목록에서 빠진 기기는 「지금 기기 목록에 없습니다 · 돌아오면 다시 보입니다」(오르카의 「Can't reach」 자리).
- 기본은 그대로 전체방의 최신 줄 — 「아젠투지 대화」를 열면 목록이 아니라 전체방이다(2026-11-09 「새 줄이 도크 아래」 결정 유지).
- 대화 화면이 조회에 `messageDeviceRefs: true`를 보낼 때, 호스트는 이미 확인한 현재 참여자와 화면에 제공한 기기 목록에서 해당 글의 `senderRef`를 구한다. 같은 기기의 프로젝트가 보내도 그 기기의 방에 표시한다. 표시 이름이 다른 기기에 넘어가도 이 참조를 우선한다. 발신 기기를 확인할 수 없거나 이 Mac이 전체방에 남긴 글은 전체방에 보존한다. 출처가 확인된 적이 있는 기기는 잠시 목록을 떠나도 화면이 보관 중인 해당 기기의 글을 확인할 수 있다.
- `senderRef`에는 목록의 동일한 불투명 참조 또는 `null`만 들어간다. 예전 호스트가 조회 키를 모르면 기존 조회로 한 번 낮추고, 현 화면에서 확인한 이름 재사용에는 기존 읽기 제한을 적용한다. 양쪽 경로에서 전체방의 글은 유지된다. [격리 호스트 왕복](../../tests/community-mobile.test.ts) · [기기방 분류 검사](../../tests/remote-community-rooms.test.ts)
- 검증: `tests/remote-community-rooms.test.ts`(마지막 줄·아바타·색), e2e `remote-copy-states` `community-rooms`(목록 줄·읽지 않음·고르면 닫힘·가로 넘침 없음).

## 휴대폰 전체방의 「모든 OPS에 묻기」 — Mac과 같은 칸 (2026-11-09)

- 휴대폰 전체방의 기록과 질문 카드는 페이지 스크롤에 둔다. 긴 기기별 실패 사유와 재시도 버튼까지 같은 스크롤로 읽는다. 방을 열면 첫 질문 기록을 받은 뒤 최신 항목의 위치를 확인하고, 새 질문을 보낸 뒤에는 영수증의 카드로 이동한다. 같은 화면을 읽는 중 도착한 폴링 응답은 새로 보낸 질문의 결과를 되돌릴 수 없다.

「전체방 대화창은 없는거같은데 모바일에서」 → 사용자 선택 「Mac과 똑같이」. 휴대폰 전체방의 칸은 Mac 전체방과 같은 하나, 「모든 OPS에
묻기」다. 잡담 칸(`community.send`)은 되살리지 않았다. 정본은 `src/remoteCommunityAsks.ts`(휴대폰·프로토콜, 브라우저 안전)와
`src/remoteCommunityAsksHost.ts`(Mac).
- **새 동작 두 개, 기능 플래그 없음**(확장 목록 16개가 꽉 찼다): `community.ask {fanoutId, question}`은 연결한 Mac이 **자기 창과 같은 길**
  (`dispatchOpsRequest({operation:'ask'})` → 장부 write-ahead → 기기마다 보통의 OPS 요청)로 묻고, `community.asks`는 그 Mac 장부의 최근 질문
  3개(`REMOTE_COMMUNITY_ASKS_LIMIT`)를 카드로 준다. 옛 Mac은 엄격한 요청 검사로 `community.asks`를 거절하고 — `usage.weekly`처럼
  `workroomEffortUnsupported`로 알아본다 — 휴대폰은 칸을 숨기고 예전 읽기 전용 안내를 그대로 둔다(오류 없음). 카드·요약 DTO는 그대로다.
- 휴대폰은 처음 정한 질문 번호의 상태를 조회한다. 다시 보내기를 선택하면 원래 번호로 묻고, 각 기기의 요청 번호도 처음과 같다. 원래 응답이 도착하면 그 사이에 편집하지 않은 초안을 비운다. Mac은 해당 번호의 장부를 읽고 접수 상태를 판정한다.
- **카드는 Mac 창의 말 그대로**(`fanoutView`·`fanoutDeviceView`: 「답 1/2 · 기다리는 중」, 기기별 「처리 중」·결과·근거). 기기 답은 합치지 않는다.
  한 답(8,500바이트) 안에 들게 단계별로 자른다(`REMOTE_COMMUNITY_ASKS_BUDGET_BYTES`=7600, 4단계 — 마지막은 오래된 질문부터 빼고, 그래도 크면
  기기 줄의 이름·상태만). 잘리면 「일부만 보입니다 · 전체는 Mac의 「아젠투지 대화」 전체방에서」. 질문이 잘린 카드는 다시 보내기를 주지 않는다
  (잘린 글은 같은 ID의 다른 질문으로 거절된다).
- **휴대폰이 보는 동안 Mac이 기다리는 기기를 다시 읽는다**(`createPhoneHallFollower` — Mac 창의 `fanoutPollTargets`와 같은 간격·같은 ID의
  `ask-wait` timeout 0, 아무것도 다시 보내지 않는다). Mac의 질문 묶음에는 백그라운드 마무리기가 없어서, 이것이 없으면 창을 닫은 Mac에서 답이
  「처리 중」에 멈춘다. 휴대폰은 전체방이 보일 때와 앱 복귀 때 읽는다. 미완료 질문이 있으면 12초마다, 모두 끝났으면 다른 단말에서
  추가한 질문을 표시하기 위해 30초마다 읽는다. 숨긴 화면과 펼친 방 목록에서는 질문을 조회하지 않는다.
- **휴대폰 단일 작업 결과**는 「이 휴대폰에서 맡긴 작업」에 표시한다. 휴대폰은 직접 연결한 Mac과 QR 페어링별로 최근 요청 ID 세 개를
  보관한다. `room.tasks`는 직접 연결의 OPS 권한으로 그 ID를 조회하고, Mac은 암호화된 송신 장부에서 현재 페어링으로 보낸 행만 읽는다.
  로컬 선임의 결과는 같은 ID로 수신 장부에서 확인한다. 읽기에는 원격 실행이나 재전송이 없고, 상대 단말의 결과는 기존 OPS 후속 조회가 갱신한다.
  상태와 짧은 답을 표시하며 긴 답의 전체는 Mac의 대화에서 확인한다. 구형 Mac은 작업 접수와 기존 Mac 확인 안내를 유지한다.
- **지킴**: OPS 대상만(`boundOpsProjectId`, 방과 같은 관문), 다른 커뮤니티 Mac으로의 전달은 거절(`REMOTE_COMMUNITY_ASK_COMMUNITY_REFUSAL` — 받은
  Mac이 자기 이름으로 모두에게 묻게 된다), 휴대폰마다 분당 6회(`REMOTE_COMMUNITY_ASK_RATE_PER_MINUTE` — 한 번이 모든 Mac에 작업을 연다),
  질문 3,000바이트(약 1,000자 — 요청이 8,500바이트 봉투에 든다), `community.asks`는 배경 조회·읽기 전용 탐침(`community.ask`는 사람이 누른 것).
- 화면: 카드는 방 글과 시간순으로 한 상자에 놓인다(새 카드도 「최신 줄」 스크롤을 따른다). 칸은 Mac과 같은 자리표시자·비용 안내, 휴대폰에서
  16px, 쓰는 동안 쉬는 「아젠투지 호출」 도크는 숨는다.
- 검증: `tests/remote-community-asks.test.ts`(정규화·예산·Mac 말·재전송 불가 조건·따라 읽기 간격·프로토콜 왕복·탐침 분류·전달 거절·분당 한도·
  처리부/화면 소스 관문), `tests/remote-community-panel-states.test.tsx`·`remote-community-rooms.test.ts`(갱신), 브라우저
  `bun tests/remote-copy-states.e2e.mjs <포털 빌드> [webkit|chromium] rooms-ask-all`(질문 → 카드, 모르는 결과 → 같은 ID 재전송, 16px, 도크,
  옛 Mac은 칸·오류 없음). **실제 Mac 두 대·아이폰 실기로는 아직 확인하지 않았다.**

## 같은 tailnet의 Mac끼리는 직접 간다 — 경로일 뿐 신원이 아니다 (2026-11-15)

정본 계약: `docs/design/tailscale-dialogue-2026-11-15/CONTRACT.md`. 코드: `src/communityDirectRoute.ts`, `authenticatedCommunityTransport.ts`.
- 받는 Mac이 수신 채널이 준비된 뒤 그 채널 안에 `direct-offer`(tailnet 주소·포트·boot·10분 토큰)를 **봉인해** 보낸다. 보내는 Mac은 다음 새 채널을 직접 경로로 먼저 연다.
  - 순서: WS 1.5초 → challenge/admit HMAC 2.5초 → 핸드셰이크 4초.
  - 준비 전에 실패하면 같은 제어 행 그대로 중계(8초)로 연다.
  - 백오프는 30초에서 시작해 두 배씩 늘고, 최대 10분이다.
- **준비 뒤 실패는 `unknown`이다** — 경로를 바꿔 다시 보내지 않는다. 같은 `controlId`·`requestId`로 영수증만 조회한다. 들어오는 채널은 경로가 달라도 상대 하나당 큐 하나다.
- 입장(admit) 전에는 서명·채널·장부 행을 하나도 쓰지 않는다. 그래서 tailnet의 낯선 기기가 서명 창구나 장부 채우기로 쓰지 못한다.
- 토큰 하나는 소켓 하나만 입장시킨다. 입장 대기 소켓은 따로 세고(전체 16·출발지당 4), 입장한 연결은 32개까지다.
- 양쪽이 10초마다 `beat`를 보내고, 25초 동안 조용하면 소켓을 닫는다. 직접 경로에는 레코드별 ACK가 없다 — 이 신호가 없으면 끊긴 소켓이 이후 요청을 삼킨다.
- 연결하는 쪽은 permessage-deflate를 제안하지 않는다. 제안에 적힌 주소는 회원이 정하므로, 압축된 64 KB가 64 MiB로 풀릴 수 있기 때문이다.
- 리스너 조건:
  - tailnet IPv4 하나에만 bind한다. 둘이면 고르지 않는다.
  - tailnet 출발지만 받는다. 최대 32연결.
  - `AGENTSTOZ_COMMUNITY_DIRECT=off`로 끈다.
- 옛 Mac은 `direct-offer`를 무시한다(모르는 디스패치 종류). 그래서 섞인 커뮤니티도 중계로 그대로 돈다.
- 상태는 `POST /api/agent-dialogue/control {operation:'transport-status'}`로 본다. 리스너 상태와 상대별 `lastOut`/`lastIn` 경로·직접 대기/백오프·실패 코드가 나온다. ⚠️ IP·포트·토큰·Tailscale 이름은 응답·문구·프롬프트·기억에 넣지 않는다.
- ⚠️ 시험할 때 `f.advance()`로 채널을 만료시키지 말 것. `CommunityRelayClient`의 lease 타이머는 실제 시간이고 `sendRecord`는 `leaseExpiresAt<=clock()`을 보므로, 가짜 시계를 90초 넘기면 가짜 중계 링크가 죽어 「fixture deadline」으로 실패한다. 테스트의 `expire()`처럼 양쪽 `channels`를 비운다.

### 휴대폰 전체방 `room.post` (2026-11-29, P3 1단계)

휴대폰은 글을 쓴 그대로 보내고 연결한 Mac이 `src/agentstozRoomRouter.ts`로 나눈다(`api-server.ts`의 `REMOTE_ROOM_POST_ACTION`). 기능 목록에 광고하지
않는다 — 옛 Mac의 형식 오류 거절(`workroomEffortUnsupported`)이 신호다. ⚠️ 새 동작을 `isBackgroundTerminalRequest`의 읽기 목록에 넣지 말 것(보내기다).
첫 질문을 보내기 전에 실제 수신 대상의 끝점과 기기 ID를 암호화 장부에 저장한다. 전체방 질문도 동일하게 저장하며, 재전송과 결과 확인에서 이 쌍을 확인한다. 새 기기가 들어오거나 같은 끝점의 기기 ID가 달라지면 그 기기에 같은 번호를 보내지 않는다. 처음 수신 대상이 없던 질문은 재전송해도 대상이 비어 있다. 이전 장부는 기기별 발송 기록에서 원래 대상을 확인할 수 있는 경우에만 재전송한다. 인증된 커뮤니티 전송도 같은 기기 ID를 발송 직전에 검사한다.

휴대폰 전체방의 `room.tasks`는 원래 `postId`의 작업 결과를 읽는다. 질문의 `community.asks`에 `fanoutId`를 넣으면 처음 질문을 보낸 휴대폰 연결의 원래 질문 한 건을 읽는다. 호스트는 발송 전에 연결 범위를 발송 장부에 암호화 저장하며, 이전 버전의 연결 범위 없는 기록은 최근 목록에서 확인한다. 최근 질문 세 건이 바뀌어도 원래 질문을 읽은 화면에는 그 결과가 남는다. 새 작업의 요청 기록은 원래 ID의 결과가 도착할 때까지 보여 준다.
같은 목록에 있는 이전 작업의 결과는 새 작업의 기록을 가리지 않는다. `room.tasks`를 지원하지 않는 Mac은 해당 기기 방에서 결과를 확인한다. 전체방의 「전송 상태 확인」은 질문 기록 또는 원래 작업 번호만 읽는다. 별도 재전송은 첫 요청의 글·종류·번호를 다시 사용한다. `@`로 지정한 기기의 참조가 바뀌면 휴대폰에서 재전송하지 않으며, 확인하는 동안 작성한 글과 보낼 방식은 유지한다.
보낸 기록은 수신 기기의 영수증 시각을 비교하며, 늦게 도착한 진행 상태가 확정된 답을 덮어쓰지 않는다. 접수가 미확정이었던 요청에도 원래 ID로 확정된 답이 오면 기록한다.
OPS MCP의 상태 조회나 대기가 수신 연결의 단절·시간 초과를 만나면, 같은 요청 ID와 기기에 대해 이미 저장한 완료·실패 영수증을 돌려준다. 음성 조회에는 원래 음성 범위가 일치해야 한다. 진행 중이거나 결과가 미확정인 요청의 조회 실패는 그대로 알려 준다.
전체방의 휴대폰 조회는 이 페어링이 보냈고 상대가 접수한 요청 한 건의 상태를 먼저 확인할 수 있다. 현재 기기 ID가 일치할 때 원래 요청 ID의 상태만 읽으며, 호스트 백그라운드 조회의 동시 처리 한도와 주기 예산을 공유한다.

2026-12-03부터 휴대폰 기기 방의 작성란은 `room.post`에 목록에서 받은 불투명 `deviceRef`와 `task`를 보낸다. Mac은 해당 참조가 가리키는 현재 OPS가
작업을 받을 수 있을 때 요청을 보낸다. 본문의 `@`는 그대로 전달된다. 같은 이름의 기기가 여러 대로 보이면 기기 방의 전송 동작을 숨긴다.
휴대폰은 기기별 초안과 원래 요청 번호로 결과를 확인한다. 연결이 잠시 끊기거나 다른 방을 둘러봐도 같은 페어링의 초안이 유지된다. 접수 응답이 끊겼을 때 「전송 상태 확인」은 `room.tasks`로 원래 번호만 조회한다. 「같은 요청 다시 보내기」를 누르면 그 번호와 처음 보낸 내용을 사용한다. 확인 중 작성한 다음 초안은 원래 작업의 응답이 도착해도 보존한다.
지원하지 않는 Mac은 이 입력을 거절한다. 작성란에는 업데이트 안내가 표시된다. [모바일 기기 방 회귀](../../tests/remote-copy-states.e2e.mjs)

데스크톱과 모바일의 단일 OPS 작업은 선택한 기기 ID가 호스트의 현재 목록과 일치해야 발송한다. 인증된 전송도 보내기 직전에 같은 ID를 확인한다. 상태·업무 스레드 조회는 발송 장부에 저장된 기기로 제한한다. 같은 기기가 새 끝점으로 연결되면 새 연결에서 원래 요청 번호를 읽고, 교체 기기의 답은 장부에 들어갈 수 없다. [장부 회귀](../../tests/ops-sent-ledger.test.ts)

### 기기 방 「앞 대화 이어서」 (2026-11-29, P4 1단계 — 보내는 쪽만)

`roomContinuation`(`src/agentstozRoomsTimeline.ts`)이 작업 글 뒤에 이 방의 끝난 턴을 인용 울타리로 붙인다. ⚠️ 받는 Mac의 요청 검사는 모르는 키를
거절하므로 `thread` 같은 필드를 더하지 말 것. ⚠️ 전체 글은 첫 누름에 고정(`frozen`)한다 — 다시 누를 때 새로 만들면 그 사이 도착한 답 때문에 바이트가
달라지고, 장부가 같은 ID의 다른 글을 `OPS_SENT_LEDGER_REUSED`로 거절한다. 화면에 글을 그릴 때는 `roomMineText`를 거친다(「더 보기」 포함).

### 자리(호)와 선임 리스 (2026-11-29, P1.5·P2 6번 — 라이브 DB 적용)

- 정본 `src/communitySeatSql.ts`(마이그레이션 `20261129010000_community_seats.sql`과 바이트가 같다 — `tests/community-seats.test.ts`). 표 4개는 RLS 켬·`service_role` 전용이라
  advisors에 INFO `rls_enabled_no_policy`로만 뜬다(의도). 함수 `portmgr_community_seat_call`은 security invoker + `current_user='service_role'` 검사, 인증은 `portmgr_user_profile_call`과 같다.
- ⚠️ **함수 본문은 ASCII만 쓴다.** Supabase MCP의 JSON 전송이 `\uXXXX`를 실제 글자로 풀어 라이브 `md5(prosrc)`가 PGlite와 달라졌다(실측). 본문 주석을 ASCII로 바꾸고 Management API로 다시 넣어
  라이브 md5 `822ed70037e1f87328b5e37f166f85c3` = 로컬. 판정은 이력이 아니라 이 md5로 한다.
- 사이드카(`src/communitySeniorLease.ts`): 설치 앱만 20초마다 `lease-renew`, 개발 서버는 `read`. 종료 때 `lease-release`(2초 한도). `COMMUNITY_SEAT_SCHEMA_UPGRADE_REQUIRED`는 10분 뒤 재시도,
  커뮤니티 밖·거절은 조용히 비운다. 75초 넘은 답은 쓰지 않는다. 창은 `/api/agent-dialogue/control`의 `seats`(읽기)와 `senior-self-post`(이 Mac이 선임일 때)를 쓴다.
- 라우터: `@` 없는 글 → 선임 한 대(머리말 `seniorPostHeader` + 글, 같은 장부·같은 ID). 후보가 있는데 모두 꺼짐 → 멈춤. 후보 없음 → 예전 「모두」. 휴대폰은 선임을 모른다(DTO 불변) — 연결된 Mac이 정한다.
- **자리 쓰기(`seat-*`·`senior-candidates`)는 앱 화면 + Touch ID 전용이다.** 화면 「자리·선임」 → Tauri `community_seat_write`(`src-tauri/src/community_seat_write.rs`,
  `native/owner-auth/OwnerAuthBridge.m`, 묶음당 소유자 확인 1번) → 앱 프로세스에만 있는 키(물려준 디스크립터의 `seat-owner`, Windows만 환경 변수 `PORTMGR_SEAT_OWNER_KEY`)로 HMAC → 사이드카
  `seat-write`가 `SeatProofVerifier`로 서명·1분·nonce를 확인. 서명 형식을 바꾸면 Rust·TS와 `tests/fixtures/community-seat-proof.txt`를 함께 바꾼다.
  ⚠️ 원격 제어 capability(파일에 있음)만으로는 쓰지 못하게 일부러 별도 키를 둔다 — 이 키를 파일에 저장하거나 MCP·AI 경로에 열지 말 것.

## 전체방 정기 업무보고 (2026-11-29)

기본은 06·12·18·24시이며, 선임 리스를 쥔 Mac만 묻는다(`src/hallReport.ts`, 사이드카 `hallReportTick`). 요청 ID는 시각에서만 만든다 — 같은 시각에 다른 ID로 다시 묻지 않는다.
다른 Mac에 보낸 뒤 앱 데이터 `hall-report.v1.json`에 시각과 선임 자신의 접수 대기를 적는다. 선임의 OPS 접수가 일시적으로 실패하면 재시작 뒤에도 유예 안에서 같은 요청 번호로 로컬 접수만 다시 시도한다. 90분 지난 시각은 건너뛴다. 선임 후보가 없으면 보고도 없다. 상세는 봇 방 계획 10절.
요청을 보낸 회차는 전체방이 닫혀도 선임이 같은 질문 번호의 결과를 읽는다. 처음 전송 전에 일시적인 연결 장애로 실패한 기존 대상은
90분 안에 5분 간격으로 같은 번호로 다시 요청한다. 접수 이후 응답이 끊긴 대상은 원래 번호로 결과를 조회한다.
자동화의 업무보고 행은 예정 시각과 함께 선임 Mac의 최근 수집 상태, 실제 답한 다른 Mac 수, 보고서를 여는 위치를 표시한다.
다른 Mac을 보고 있으면 선임 Mac의 전체방을 안내한다. 선임 자신의 답은 「이 Mac」에 따로 있다. 모든 대상이 답하지 않아도
수집이 종료될 수 있다. 새 회차는 업무 상태, 미완료·결정할 일, 다음 6시간, 이후 계획·예상 종료를 묻는다.
기존 회차는 원래 질문 그대로 조회·재시도한다. APNs 전달은 별도 기능이다.

「아젠투지 대화 → 자리·선임 → 정기 업무보고 시각」에서 날짜별로 반복하는 시각과 기준 시간대를 등록한다.
저장은 Mac 소유자 확인과 커뮤니티의 일정 revision 비교를 거친다. 설정은 커뮤니티에 저장되며 저장 이후의 회차부터 적용된다.
DB가 계산한 UTC 시각을 선임 Mac과 데스크톱·모바일 목록이 공유한다. 일광절약시간 전환에서 존재하지 않는 시각은 건너뛰고
두 번 나타나는 시각은 뒤에 오는 한 번을 쓴다. 첫 지정 일정은 이전 선임의 리스가 끝난 뒤부터 적용된다. 그 뒤 지정 일정을 읽을 수 있는 Mac만 선임을 맡는다.
아직 일정을 지정하지 않은 커뮤니티는 기본 네 시각을 사용하며 이전 앱도 선임을 맡을 수 있다.
지정 회차는 DB가 선임 리스와 현재 일정에 맞는 발송권을 준다. 다른 Mac이 발송을 시작하기 전의 예약은 새 선임이 넘겨받는다.
발송을 시작한 뒤에는 기존 Mac의 원래 요청 경로를 유지하며 새 선임은 다시 발송하지 않는다.
직전 Mac을 끈 경우 뒤따르는 응답 확인은 직전 Mac이 돌아올 때까지 제한될 수 있다.


## 「아젠투지 대화」 진단 뒤 고친 것 (2026-12-06, F1–F5)

로그 진단(휴대폰 「커뮤니티 작업」이 하루 280–680번 끊김, 살아 보이는 기기에 같은 후속 요청 약 210번, 앱 업데이트 뒤 85분 귀먹은 선임)에서 나온 수정이다.
코드·단위 테스트로 확인했고 실기(휴대폰·두 Mac)는 확인하지 않았다.

- **F1 휴대폰 호스트의 신원 갱신.** Control은 같은 revision의 더 새 갱신이 먼저 들어간 뒤 도착한 옛 갱신에 `installed:false`(superseded)로 답한다
  (`CommunityControlState.install(allowSuperseded:)`). 데스크톱 신원은 이것을 이미 무시했고, `communityMobileNativeIdentity.authorization()`만 `installed===true`를 요구해
  `NATIVE_REFRESH_MISMATCH` → 그 목적의 중계 링크를 끊었다. 이제 **boolean이면** 받고 revision·expiresAt 일치는 그대로 요구한다.
  ⚠️ 이 규칙의 Swift·TS 공용 골든 표는 아직 없다 — Control의 답 모양을 바꾸면 `tests/community-mobile-native-identity.test.ts`를 함께 고친다.
- **연결된 휴대폰 링크는 지나가는 실패에만 유지한다**(`mobileHostKeepsLink`): Main 링크의 `busy`·`queue-timeout`·`outcome-unknown`,
  발급 서버의 `outcome:'unknown'`. 신원이 바뀌는 코드·모르는 오류·Native 계보가 끝난 뒤(`identity.ended`)에는 끊는다(fail-closed).
  `NATIVE_REFRESH_MISMATCH`도 끊는다(리뷰 D3) — superseded는 위에서 받으므로 이제 이 코드는 Control이 할 수 없는 답(boolean이 아닌 `installed`, 다른 리스의 revision·expiresAt)이다. 매 동작이 다시 확인하고
  중계 리스 갱신이 마지막 그물이다. 중계 종료 이유는 `MOBILE_RELAY_ENDED <코드>`로 남긴다 — 코드 모양(`[A-Z][A-Z0-9_]{1,47}`)이 아니면 `UNSPECIFIED`.
- **F3 받을 수 없는 Mac은 선임을 맡지 않는다.** `canLead`가 `seniorEligibility`도 본다 — `available`/`closeCode`만 읽고 Main에 묻지 않는다. 세 값이다:
  `deaf`(Main 링크가 `ready`가 아님·종료 중·데이터베이스 우편함 — 앱을 다시 열어야 풀린다)면 리스를 쥔 Mac이 다음 틱에 `lease-release` 뒤 `read`만 하고,
  해제가 실패하면 다음 틱에 다시 한다. `unsteady`(우편함을 아직 못 읽음·방 밖·마지막 `agent` 우편함 읽기 거절)는 **쥔 리스만 `SENIOR_UNSTEADY_GRACE_MS`(45초)
  동안 갱신하고**, 그동안 본 것이 모두 `unsteady`일 때만 내려놓는다 — `ready`를 한 번 보면 다시 센다. 쥐지 않은 Mac은 `unsteady`면 묻지 않는다.
  ⚠️ **`teams`만 거절된 것은 선임 자격에 들어가지 않는다**(OPS 일은 `agent` 우편함으로 온다; `/api/device-health`의 `receive`는 여전히 준비 안 됨이라 한다).
  예전(D1 리뷰 전)에는 3초 폴 한 번의 거절에도 다음 틱에 리스를 내려놓아, 방이 최대 20초 선임 없이 `@` 없는 글을 거절했고, 돌던 정기 보고의
  대상은 `OUTCOME_UNKNOWN`이 됐다. `hallReportTick`과 그 `active()`도 같은 유예를 보는 `leadsNow()`를 본다. 시작 직후의 첫 틱은 첫 우편함 읽기 전이라 `read`만 하므로,
  제어 폴 루프가 첫 읽기를 마치면 리스를 한 번 더 묻는다(`communitySeniorLeaseAwaitsInbox`). ⚠️ **데이터베이스 우편함만 쓰는 Mac(Control 없이 시작)은 선임이 되지 못한다** —
  선임 후보가 모두 그렇다면 리스가 비어(`asleep`) `@` 없는 글은 `senior-asleep`으로 멈춘다 — 「모두」로 가지 않는다(후보가 없을 때만 예전 「모두」). 「아젠투지 대화」 창은 `devices` 답의 `mainLink`로 「다시 열어야 합니다」 배너를 띄운다
  (`roomRestartBanner`). 음성 도크도 같은 문장을 띄운다(2026-12-06, `useMainLinkRestart` → `/api/device-health`, 보일 때 30초마다, 휴대폰·브라우저에서는 읽지 않음).
  문장은 `src/mainLinkRestartNotice.ts` 하나이고 「앱 다시 열기」(⌘Q로 완전히 종료한 뒤 다시 열기)를 안내한다 — 저절로 다시 연결하지 않는다. 재연결(C21)은 보안 경계라 따로 설계한다.
- **F2 경로는 창에만 보인다.** `controlDevicesWithRoutes()`가 이 Mac의 최근 2분 OPS 경로(`recentOpsRoute`)를 기기 행에 붙이고, `/api/agent-dialogue/control`의
  `devices`만 그것을 부른다. ⚠️ `controlDevices()`에 넣지 말 것 — 휴대폰·라우터·후속 요청·팬아웃이 같은 목록을 쓴다(휴대폰 DTO 불변). 보내기는 막지 않는다:
  Windows 승인 조회의 사유 코드(`opsReceiveBlocked`)는 데스크톱 방과 OPS MCP 기기 목록에만 붙인다. OPS 전송은 기존 거절 코드와
  `not-sent` 결과를 유지하며, 승인 목록에서 빠진 PC에는 Viewer 등록 순서를, 확인 실패에는 확인 경로를 안내한다.
  닿지 않는 전송은 아무것도 나가기 전에 `not-sent`로 거절되고, 경로 증거는 **보내야** 생기므로 보내기를 경로에 걸면 Windows가 영영 열리지 않는다.
  승인된 Windows는 최근 응답이 있을 때만 배지 없이 「준비」, 아니면 「Windows · 연결 확인 전」, 최근 실패면 「대화 연결 없음」.
- **로그의 자리 번호.** `[CommunityControl]`·`[OpsFollowUp]` 줄 끝에 `target=3호`·`seat=3호`(선임 리스 스냅숏의 번호만, `^[1-9][0-9]?호$`). 이름·별칭·ID는 쓰지 않는다.
  자리를 모르면 예전 줄 그대로다(정확한 줄을 비교하는 테스트가 있다). 실패 줄의 10분 묶음은 코드+자리별이다. `communitySeatNumber`는 모듈 초기화 중에
  불리면 TDZ로 던지므로 부르는 쪽이 모두 try/catch로 감싼다.
- **F4 줄 선 작업의 이유.** 앞 작업이 `needs-attention`(승인·신뢰 화면, 또는 10분 조용함)이면 줄 선 영수증의 `message`가
  「앞 작업이 그 Mac의 OPS 확인을 기다립니다. …」(`OPS_REQUEST_QUEUED_BEHIND_ATTENTION`). 앞 작업이 움직이거나 그 작업이 시작되면 지운다. 다를 때만 쓴다.
  **다음 회차의 정기 보고가 오면 줄 선 옛 회차를 정리한다(2026-12-06).** 새 보고 행이 `queued`로 **기록된 뒤에만**(`receiveOrigin`, `exclusive` 안),
  같은 scope의 커뮤니티 출처 `queued` 행 가운데 정기 보고이고 보고 구간이 더 이른 것을 `failed` + `OPS_REQUEST_HALL_REPORT_SUPERSEDED`로 끝낸다.
  시작한 행은 건드리지 않는다. 정기 보고 판정은 `hallReportPeriodEnd` — 팬아웃 머리말 또는 선임 머리말 + 질문 **전체**가 정확히 같을 때만이고(사람이
  첫 줄을 인용한 글은 아니다), 질문에는 연도가 없어 접수 시각에 가장 가까운 연도로 끝 시각을 정한다. 출처가 다른 선임의 옛 보고도 정리한다.
  보낸 쪽은 원래 요청 ID로 그 문장을 읽는다. 정리 실패는 새 접수를 되돌리지 않는다.
  **리뷰 F6(2026-12-06): 경계를 두고, 늦게 온 옛 회차도 정리한다.** `settleHallReports`(옛 `retireOlderHallReports`)는 보고 끝 시각이
  **자기 접수 시각 기준 −12시간 ~ +30분** 안인 보고만 셈한다(`supersedingHallReportEnd`). 선임은 회차 시각 뒤 90분 유예 안에 묻고
  다시 시도하므로 진짜 보고의 끝은 접수 시각 + 시계 차이를 넘지 않는다. 커뮤니티 회원은 누구나 보고와 같은 글자의 작업을 보낼 수 있어서,
  예전에는 12/31 18:00 보고 하나로 줄 선 진짜 보고를 모두 `failed`로 만들 수 있었다 — 이제 그런 글은 평범한 작업이고 아무것도 정리하지 않으며,
  다른 보고를 정리하는 「새 회차」로도 셈하지 않는다. 그리고 더 새 회차의 보고가 이미 와 있으면(줄 섬이든 시작했든) 늦게 온 옛 회차는
  **스스로** 같은 문장으로 `failed`가 된다(예전에는 둘 다 실행됐다). 같은 ID로 다시 보내면 같은 답이다. 끝 시각이 지금쯤인 위조 보고는 여전히
  옛 회차를 정리할 수 있다 — 진짜 새 회차와 같은 효과이고, 회원은 원래 아무 작업이나 보낼 수 있다.
- **F5 Windows 문구.** 휴대폰 배지 「OPS 수신 가능」 → 「Windows · 작업 받기 승인됨」(승인 ≠ 켜짐), 그 방에 「보낼 때 확인」 한 줄. Windows로 보고한 대상의
  `COMMUNITY_COMPONENT_PEER_UNAVAILABLE`은 `windows-peer` 변형 문장(`COMMUNITY_CONTROL_WINDOWS_PEER_TEXT`)이다 — 영수증 조회에는 쓰지 않고, `agent` 경로에서만 쓴다
  (Teams 보내기는 기기 목록이 「Teams 작업」 승인으로 걸러지므로 그 승인 안내 그대로다).
  ⚠️ 이 문장은 `communityControlSentences()`에 넣지 않았다: 거기 든 모든 문장은 `remoteControlScreenText.communityFailureOnPhone`이 다시 써야 한다는 테스트가 있고,
  그 파일은 다른 작업 묶음이 맡았다. 그래서 휴대폰은 이 문장을 그대로 보여 주고(「이 기기」가 없다), 「정해진 거절」 목록에도 없어 한 번 더 물을 수 있다.

## 다른 기기에 닿는 길 — 질문 방식·대기 이유·결재 대상 (2026-12-11)

계기: 1호가 `submit_ops_request`로 3호에 읽기 전용 질문을 보냈더니 3호에서 **전체 권한의 Codex OPS 작업자**가 열렸고, 32초 뒤 사람만 답할 수 있는
화면에서 멈춰(`needs-attention`, 메시지 없음) 3호의 OPS 대기열 전체를 붙잡았다. 보낸 쪽은 이유를 볼 수 없었다. 설계 근거는 duet-connector 워크트리의
`docs/plans/cross-device-governance-2026-12-11.md`(2·4절, 5절 1–2단계). 코드·단위 테스트로 확인했고 실기(1호→3호)는 확인하지 않았다.

- **질문 방식(`mode:'question'`).** `submit_ops_request`·`ask_community_ops`가 `mode`(`task` 기본 | `question`)를 받는다. `question`이면 보낸 쪽이
  기존 `external-question-v1` 접근(`access`)과 질문 머리말(`opsFanoutText` — 외부 MCP 질문 경로가 한 대에 보낼 때도 같은 머리말을 쓴다)을 실어 보낸다.
  **강제는 받는 쪽이 한다**: `OpsRequestHost.receiveOrigin`이 OPS AI가 Claude·Codex가 아니면 거절하고, 시작은 `opsWorker:'question'` 제한 실행
  (읽기 도구 9개만, 훅·셸·플러그인 끔, `aiTerminalLaunchArgs`)이다. 같은 요청 ID를 일반 작업으로 다시 보내면 `access`가 달라 거절된다.
  ⚠️ **옛 수신기는 조용히 전체 작업자를 열지 않는다** — `ops-request-v1` 첫 버전부터 `parseOpsRequest`가 모르는 키를 통째로 거절했고
  (`OPS_REQUEST_UNSUPPORTED_MESSAGE`), `access`를 받아들인 커밋(c818b5536)이 강제도 함께 넣었다. 보낸 쪽은 그 답을 `OPS_HOST_OUTDATED`
  (`OPS_QUESTION_RECEIVER_OUTDATED`, outcome `answered`, 아무것도 실행 안 됨)로 바꾸고 `access` 없이 다시 보내지 않는다. 기기 목록에 「질문 방식 지원」을
  광고하는 칸은 없다 — 넣으려면 커뮤니티 디렉터리 계약을 바꿔야 해서, 이 엄격한 키 검사를 지원 신호로 쓴다. `mode`를 빼면 예전 그대로다
  (Hermes·agy OPS와 옛 수신기도 팬아웃에 계속 답한다). 정기 업무보고(`retryScheduledHall`)는 바꾸지 않았다.
- **대기 이유(`attention`).** 받는 쪽 `inspect`가 화면의 **종류만** 판정한다(`src/opsAttention.ts` `opsAttentionKind`: `trust`·`approval`·`question`·`unreadable`).
  영수증의 **기존 `message`** 에 종류별 고정 문장(`OPS_ATTENTION_MESSAGES`)을 넣는다 — 화면 글자(경로·명령·다른 기기의 글)는 절대 옮기지 않는다.
  영수증 키를 더하지 않은 이유: 옛 Mac의 `normalizeOpsReceipt`가 모르는 키를 거절한다(`threads`를 따로 둔 것과 같은 이유). 새 보낸 쪽은 로컬 MCP 답
  (`handleOpsRequestMcpHttp` → `withOpsAttention`)에만 `attention`(종류 · `quiet` · 문장이 없는 옛 수신기면 `unspecified`)을 영수증 **옆에** 붙인다.
  휴대폰 DTO·보낸 기록·영수증 자체는 그대로다. 사람이 답하고 화면이 움직이면 문장을 지운다.
- **결재 대상은 위임으로 열리지 않는다.** `src/deviceReachPolicy.ts`가 설계 표(A–J)를 `direct`·`ops`·`owner-approval` 셋으로 고정하고,
  `tests/device-reach-policy.test.ts`가 정답표와 **모든 위임 조합(16)×동결×비공개**에서 결재 대상이 결재 대상으로 남는지 본다. 모르는 종류는 결재 대상(fail-closed).
  같은 파일의 `OWNER_APPROVAL_MCP_TOOLS`가 어느 작업자 사전 허용 목록(OPS·CEO·질문·팀원)에도 없음을 테스트가 확인한다.
  그래서 **다른 기기가 시작한 OPS 작업자에게서 `agentstoz_use_create_project` 사전 허용을 뺐다**(2026-11-08 결정을 뒤집음). 작업자 지시문은 새 프로젝트를
  만들지 말고 result에 이름·위치·이유를 제안하라고 한다. 그래도 부르면 CLI가 이 Mac 사람에게 승인을 묻는다(목록 밖 도구와 같다).
  ⚠️ 이 모듈은 판정만 한다 — 위임장 저장소·동결 스위치·직통 조회(설계 1·3단계)는 아직 없다.

### 리뷰 뒤 고친 것 — 질문 방식이 다시 보내기에서 풀리던 구멍, 승인 없이 도는 워크룸 (2026-12-11)

리뷰가 찾은 두 구멍을 코드·단위 테스트로 확인하고 막았다(실기 미확인).

- **질문의 `access`는 보낸 기록 행이 지킨다.** 처음에는 `mode`를 그 한 번의 호출에만 실었다. 그런데 같은 ID를 다시 보내는 길 셋 — 사이드카 후속
  (`OpsSentFinisher`, 「보내지 않음」·11분 뒤 「없음」), 방의 「같은 요청 다시 보내기」, 전체방의 「같은 질문 다시 보내기」·「이 기기에도 묻기」 — 은 저장된
  글(머리말 포함)만 `mode` 없이 다시 보낸다. 처음 시도를 받지 못한 수신기(오프라인·옛 버전)는 충돌 검사 없이 그것을 **일반 작업으로 받아 전체 작업자**를 연다.
  그래서 `OpsSentLedger.beginRequest`·`beginFanout`이 처음 보낸 `access`를 행에 넣고(내부 칸 — `list`·`phoneRoomRequests`·`phoneRoomFanout`·
  `scheduledHallFanout`은 지운다: 창·휴대폰 DTO 키는 그대로), **같은 ID의 다음 보내기는 호출이 무엇을 말하든 그 `access`로 보낸다**(`opsRequestDispatch`).
  거꾸로 일반 작업·팬아웃의 ID를 질문으로 바꾸는 것은 `OPS_SENT_MODE_CHANGED`로 거절하고 아무것도 보내지 않는다. 옛 수신기에 다시 보내면 또
  `OPS_HOST_OUTDATED`로 거절될 뿐이다 — 그래서 다시 보내기 버튼은 그대로 둔다(수신기를 업데이트한 뒤 같은 ID로 닿는 길이다).
  `ask_community_ops` 설명에도 「재시도에 같은 mode」를 넣었다(MCP 계약 번호는 그대로 — 문구만).
- **OPS 작업자는 승인 없이 도는 워크룸에 지시·키를 보내지 못한다.** `create_project`를 사전 허용에서 빼도, 사전 허용된
  `send_workroom_instruction`·`start_workroom_session(reuse)`로 사람의 「승인 없이 실행」 세션에 「프로젝트 만들어·push 해」를 입력하면 결재 대상이
  아무도 묻지 않은 채 돈다. `aiStartRunsWithoutApproval`의 원칙(승인 없음은 그것이 없던 세션에서 자라지 않는다)을 입력에도 적용했다:
  `workroomInputAllowedFrom` — 호출자가 OPS 작업자면 대상 세션이 **승인을 묻는 것으로 확인된(`false`)** 경우만 허용하고, 승인 없음(`true`)·모름(`null`)은
  `AGENTSTOZ_USE_WORKROOM_OPS_WORKER_BYPASS_TARGET`(403)으로 거절한다. `reuse=true` 시작은 그런 세션을 후보에서 빼서 묻는 세션을 새로 연다.
  다른 호출자(사람의 CLI·자기 워크룸 AI)는 바뀌지 않는다. ⚠️ 승인을 묻는 사람의 세션에 입력하는 것은 여전히 된다 — 그 세션의 CLI가 결재 대상 도구마다
  사람에게 묻기 때문이다. 「위임으로 결재 대상이 열리지 않는다」는 이 두 겹(사전 허용 목록 + 승인 없는 세션 입력 거절)을 합한 말이다.

### OPS 작업자가 받는 기기의 줄을 막지 않는다 — 휴대폰 없는 P0 (2026-12-11)

같은 밤의 3호 정체를 휴대폰 없이 막았다(설계: duet-connector 워크트리 `docs/plans/cross-device-mobile-approval-2026-12-11.md` B-4 P0 ①②③⑤).
코드·단위 테스트(`tests/ops-request-host-no-stall.test.ts`, `tests/ai-terminal-launch-args.test.ts`, `tests/ops-request.test.ts`)로 확인했고
**실기(1호→3호)·실제 Codex 바이너리로는 확인하지 않았다.** 세 경계 모두 **키를 누르지 않는다** — 호스트에는 키 경로가 없고, 화면을 읽고 영수증을 쓰고 닫기만 한다.

- **① 시작 업데이트 확인을 끈다.** `startupUpdateCheckOff`(`src/aiTerminalLaunchArgs.ts`): 에포트 도우미에 더해 **모든 OPS 작업자**
  (`opsWorker` `true`·`'ceo'`·`'question'`)의 Codex 실행에 `-c check_for_update_on_startup=false`. 아무도 그 화면에 답하지 않는다(11-23 도우미와 같은 이유).
  사람의 워크룸과 팀원(`'team-member'`)은 사람의 설정 그대로, 우회 실행은 바이트까지 그대로다(OPS 작업자는 우회로 뜨지 않는다). Claude·Hermes·agy에는
  해당 인자가 없다 — Claude Code에 시작 시 멈추는 업데이트 메뉴가 있는지는 확인하지 않았다.
- **③ 화면 없음은 「답을 기다림」이 아니다.** `opsWorkerScreenVerdict`(`src/opsAttention.ts`)가 읽지 못한 화면을 `{awaitingAnswer:false, attention:'unreadable'}`로
  돌린다(api-server `inspect`). 예전에는 `awaitingAnswer:true`라 **시간 제한 없이** 줄을 잡았다. 이제 출력 기준 경계(10분 조용 → `needs-attention`,
  60분 → abandoned)를 그대로 따르고, 조용할 때의 문장은 `OPS_ATTENTION_MESSAGES.unreadable`(보낸 쪽 이유 `unreadable`)이다.
- **② 질문 작업자는 기다리지 않는다.** `access === external-question-v1`인 작업자가 기다림 화면에 `OPS_QUESTION_STALL_MS`(2분) 서 있거나, 읽을 수 없는 화면에서
  2분 동안 출력이 없으면 `failed` + 종류별 고정 문장(`OPS_QUESTION_STALL_MESSAGES`)이다. 사람이 입력하지 않은 세션(`revision === initialInputRevision`)이면
  `released`로 적고 **바로 닫는다**(`memoryPolicy:'skip'`, 잠금 밖). 사람이 입력한 세션은 닫지 않는다(완료 행 정리와 같은 규칙). 다시 묻지 않는다.
  영수증 문장은 실제로 한 일을 말한다: 닫았으면 `OPS_QUESTION_STALL_MESSAGES`, 열어 두었으면 `OPS_QUESTION_STALL_OPEN_MESSAGES`(둘 다 같은 종류로 되읽힌다).
  닫기 직전에 `revision`을 **다시 읽어** 잠금 뒤에 사람이 입력했으면 닫지 않고 영수증을 「열어 둠」 문장으로 고친다.
- **⑤ 기다림 화면에도 상한(30분).** 예전 결정 「사람의 답을 기다리는 작업자는 버리지 않는다」를 뒤집었다 — 그 화면 하나가 밤새 줄 전체를 잡았다.
  기다림이 시작된 때(또는 사람이 마지막으로 입력해 `revision`이 바뀐 때)를 레코드의 `waiting:{since,revision}`에 두고, `OPS_REQUEST_ATTENTION_ABANDONED_MS`(30분)가
  지나면 **기존 abandoned 길**: `unknown` + `abandoned` + 종류별 고정 문장(`OPS_ATTENTION_ABANDONED_MESSAGES`), 키 0회, 워크룸은 열어 두고 늦은 결과도 받는다.
  열린 abandoned 2개 상한(`OPS_REQUEST_MAX_OPEN_ABANDONED`)은 그대로라 무인 밤에도 작업마다 CLI가 쌓이지 않는다. 화면이 기다림을 벗어나면 `waiting`을 지운다.
  조용함(10분)으로 생긴 `needs-attention`은 이 상한이 아니라 기존 60분 길을 따른다.
- **기다림 문장은 줄을 무기한 잡는다고 말하지 않는다.** `OPS_ATTENTION_MESSAGES`의 꼬리는 「30분 안에 답이 없으면 다음 작업에 차례를 넘기고」
  (읽을 수 없는 화면은 「늦어도 60분 뒤」)다. 받은 쪽 방(`receivedView`)도 30분 abandoned(영수증이 `OPS_ATTENTION_ABANDONED_MESSAGES`)와
  60분 무출력 abandoned를 다른 문장으로 보여 준다. 문장 표는 브라우저용 `src/opsAttentionMessages.ts`에 있고 `opsAttention.ts`가 다시 내보낸다.
- **보낸 쪽 이유.** 영수증 키는 그대로다(옛 Mac의 `normalizeOpsReceipt`). `opsAttentionReason`이 `failed`의 정지 문장과 `unknown`의 abandoned 문장도
  정확히 일치할 때만 종류로 되읽어 로컬 MCP 답의 `attention`에 싣는다. 다른 실패·미확정은 그대로 `attention` 없음.
- **④(알려진 시작 화면을 안전 키로 닫기)는 하지 않았다.** 저장소 픽스처에 멈추는 화면의 **정확한 원문**이 없다 — Codex 「Update available … 1. Update now」
  메뉴는 이 문서의 요약뿐이고, `tests/external-cli-notice-line.test.ts`의 Codex 상자·agy 「esc to dismiss」는 입력을 막지 않는 알림이다. golden 없이 키를
  누르지 않는다는 규칙대로 남겼다. ①이 Codex 업데이트 메뉴 자체를 띄우지 않는다. ⑥(`create_project` 제거)은 위 절에서 이미 했다.

## 기기 간 결재 핵심 — 장부·위험 등급·횟수 제한·휴대폰 결재함 op (2026-12-11, P1 + P3 서버)

설계는 duet-connector 워크트리의 `docs/plans/cross-device-mobile-approval-2026-12-11.md`(B-3·B-4 P1/P3·B-5). 코드·단위 테스트로만 확인했고
**아직 어떤 실행 경로에도 연결하지 않았다**(→ 같은 날 아래 절에서 착수에 연결) — 착수 관문(P2)·실행 함수(P5)·휴대폰 화면(P3 iOS)·알림(P4)은 다음 단계다.

- **프로토콜(`src/crossDeviceApprovalProtocol.ts`).** 서명 도메인 `AgentsToZ cross-device approval challenge v1`(받는 Mac이 서명)과
  `… decision v1`(결재자 휴대폰의 Face ID 키가 서명). 길이 접두 바이트, 필드 순서는 골든 픽스처 `tests/fixtures/cross-device-approval-v1.json`이 고정한다.
  **결정 단어(`approve`|`deny`)가 서명 안에 있다** — 승인 서명은 거절이 되지 못하고, 워크룸 피어 승인·에이전트 모바일 확인
  (`src/agentMobileConfirmation.ts`)·챌린지 자체에 대한 서명은 결정으로 검증되지 않는다(테스트). 라벨은 F14 규칙(제어·서식·사설·서로게이트·줄 구분 문자 거절,
  NFC, 앞뒤 공백 없음, 240바이트)이고, 기기가 계산한 사실을 라벨로 만들 때는 `crossDeviceApprovalDisplayText`가 숨은 문자를 **지우지 않고 U+FFFD로 보이게**
  바꾼다. 만료는 착수(T1) 10분·되돌릴 수 없는 일(T2) 30분으로 고정. **T2인데 루트가 AI면 챌린지 자체가 성립하지 않는다**(원칙 5).
- **위험 등급(`src/approvalRiskTier.ts`).** 허용 목록 방식: 표에 있는 평범한 명령(`git status`·`npm test`·`bun run typecheck`·따옴표로 감싼 `-m` 인자 등)만
  T0/T1이고, 셸 문법·경로·래퍼·모르는 낱말은 모두 T2(`g\it push`, `$(printf git) push`, `./ship.sh`, `npx vercel`, `npm test; id`). 화면 폭(96)에서
  잘렸거나 `[redacted]`·`****`·숨은 문자가 있으면 T3 — 휴대폰 승인 불가, 「그 기기에서」 카드만.
  **2026-12-11 리뷰 반영**: ① 옵션인지 인자인지는 따옴표가 아니라 **따옴표를 벗긴 값**으로 정한다 — 셸이 따옴표를 벗기므로
  `git diff '--output=/tmp/x'`·`git fetch "--upload-pack=…"`·`bun test '--preload=…'`도 프로그램에는 옵션이다. `-`로 시작하는 낱말은 따옴표 없는,
  표에 있는 플래그여야만 통과하고 아니면 T2. ② 화면 폭 잘림은 글자 수가 아니라 **열 수의 상한**으로 잰다 — ASCII 1, 탭 8, 그 밖의 모든 글자 2
  (한글·한자·이모지는 2열, 결합 문자를 2로 세는 것은 과대 추정이라 T3 쪽으로만 기운다). 한글 경로가 96열을 채운 명령이 79글자라 T2로 보이던 것을 막는다.
- **장부(`src/crossDeviceApprovalStore.ts`).** OPS 요청 파일(`ops-requests.v1.sqlite`)에 **새 테이블** `cross_device_approvals`·`cross_device_task_stops`를
  두고 같은 키로 AES-GCM 암호화한다(AAD 도메인 분리). 진입점은 `OpsRequestStore.sideTable`(멱등 DDL + immediate 트랜잭션) — 옛 빌드는 이 테이블을 무시한다.
  결재 하나 = 결재자 휴대폰마다 한 행(자기 nonce), 하나가 결정되면 형제는 `cancelled`. **재시작**: 이전 bootId의 `pending`→`expired`, `approved`→`unknown`
  (`recover`, 호스트 첫 호출 전에 한 번). 만료는 승인이 아니다(`pending`·`approved`가 시간이 지나면 `expired`). `consume`만이 승인을 **한 번** 쓰고,
  그 순간 사실 요약값(`factsDigest`)이나 결재자의 `grantRevision`이 다르면 `superseded`. 같은 `approvalId`에 다른 내용이면 `APPROVAL_ID_CONFLICT`.
- **횟수 제한(`src/approvalRateLimit.ts`, 장부 트랜잭션 안에서).** 출처 기기×업무당 열린 결재 1건, 출처 기기당 시간당 6건, 사람이 거절한 사실 요약값은
  그 업무가 끝날 때까지 휴대폰을 울리지 않고 자동 거절, 사람의 거절 3번이면 업무 중지(`taskStopped`). 20건 동시 폭주에서 1건만 열리는 것을 테스트가 본다.
- **호스트(`src/crossDeviceApprovalHost.ts`).** `request`(착수·J 결재 요청 — 휴대폰 불가면 `device` 행 하나), `inbox`, `decide`, `consume`, `stop`,
  `taskStopped`, `supersedeFacts`, `receipt`. **실행기·워크룸·OPS 작업자를 import하지 않는다**(테스트가 import 목록을 고정). 결재자는 주입된 `approvers()` —
  이 Mac 화면에서 등록한 휴대폰의 생체 공개키·`grantRevision`·휴대폰 deviceId/enrollmentId. ⚠️ 등록 저장소와 등록 화면은 아직 없다(P3 등록 UI).
- **휴대폰 채널(`src/communityMobileAgent.ts`).** 새 목적이 아니라 `mobile-agent`에 op 셋: `approvals`(query)·`decide`(effect)·`stop`(effect).
  `deps.approvals`가 있을 때만 광고·수락한다(없는 Mac은 `MOBILE_AGENT_COMMAND_UNAVAILABLE`, 휴대폰 매니페스트 32개 한도 안). 결재자 판정은 채널 권한이
  아니라 **등록**이다: 부른 휴대폰의 deviceId·enrollmentId와 발급자가 서명한 `biometricPublicKey`가 등록 행과 모두 같아야 보이고 결정할 수 있다 — 다른 휴대폰의
  유효한 서명을 들고 와도 `APPROVAL_APPROVER_NOT_REGISTERED`. effect는 자기 operationId가 30초 안에 만든 것이어야 한다(`MOBILE_AGENT_OPERATION_EXPIRED`,
  제어 장부의 창과 같다). 영수증 범위는 `mobile-agent-approvals`이고 결과 조회는 장부에 남은 결정·중지만 돌려준다(없으면 `unknown` — 다시 실행하지 않는다).
- 검증: `tests/cross-device-approval-protocol.test.ts`, `tests/cross-device-approval-store.test.ts`, `tests/cross-device-approval-host.test.ts`,
  `tests/approval-risk-tier.test.ts`, `tests/approval-rate-limit.test.ts`, `tests/community-mobile-approval.test.ts`. 설계 B-5의
  「사람이 입력해 inputRevision이 바뀌면 superseded」·「키 입력 0회」는 화면 파싱 결재(최후 수단)의 몫이라 이 단계에는 없다 — 이 단계는 키를 보낼 길 자체가 없다.
- **휴대폰 모델(`mobile/ios/AgentsToZCore/Sources/AgentsToZCore/CrossDeviceApproval.swift`).** 같은 골든 파일로 Swift 바이트를 맞추고(`CrossDeviceApprovalChecks`,
  `swiftc -D CORE_CHECKS`로 실행 — 앱 빌드·서명·기기 없이), 챌린지 서명·「이 휴대폰에 온 결재인지」·만료를 Face ID 전에 확인한다. 기기 이름은 휴대폰의 자기
  목록에서만, 같은 이름이 둘이면 `duplicateName`. ⚠️ **어느 Mac 키로 챌린지에 서명할지(`signChallenge`)는 아직 정하지 않았다**(→ 아래 절: 받는 Mac의 `controlKey`로 정했다) — 휴대폰이 검증할 수 있어야 하므로
  발급자가 서명한 디렉터리의 받는 Mac `hostPublicKey`(또는 그것으로 증명된 키)가 후보다. 이것과 결재자 등록 저장소·등록 화면·결재함 화면은 P3 남은 일이다.

## 휴대폰 결재를 실제로 잇다 — 서명 키·결재자 등록·착수 관문(P2)·결재함 화면(P3 iOS) (2026-12-11)

위 절의 핵심을 실행 경로 하나(다른 Mac이 맡긴 OPS 작업의 **착수**)에 연결했다. 코드·단위 테스트·Swift 체크로 확인했고, **cargo·devid 빌드·TestFlight·실기기는
돌리지 않았다** — Rust(`src-tauri/src/cross_device_approver.rs`, `computer_use_bridge.rs`의 새 서명 종류)와 Control 앱의 `CommunityControlService.swift`
한 줄은 컴파일되지 않은 채다. 다음 빌드가 처음 컴파일한다.

- **챌린지 서명 키 = 받는 Mac의 커뮤니티 `controlKey`.** 발급자가 서명한 디렉터리(`CommunityAuthorization.body.controlKey`)에 있고, 휴대폰이 이미 그 Mac의
  `mobile-agent` 채널 호스트 증명을 이 키로 검증한다 — 휴대폰은 새 키를 고정할 필요가 없고, 보낸 Mac을 믿을 필요도 없다(보낸 Mac은 받는 Mac의 controlKey로
  서명하지 못한다). `hostPublicKey`는 Screen(Viewer) 앱의 키라 사이드카에서 서명할 길이 없고, 쓰면 결재가 Screen 설치에 묶인다 — 그래서 고르지 않았다.
  서명은 Control의 기존 `community-component-sign`에 새 종류 `approval-challenge`(목적 `mobile-agent`만)를 더해 받는다. **Control은 받은 바이트에 서명하지
  않는다**: 구조화된 챌린지를 받아 필드 집합·UUID·hex·`executorDeviceId == 자기`·`origin != 자기`·`issuedAt ±60초`·만료 규칙(착수=T1 10분, 되돌릴 수 없는
  일=T2·루트 사람·30분)·라벨 규칙을 다시 확인하고 도메인 분리된 바이트를 스스로 만든다(`CommunityComponentProof.approvalChallengeBytes`, 골든과 같음 —
  `CommunityControlChecks.testApprovalChallengeBytesMatchTheMacGoldenAndAreClosed`). 사이드카는 돌아온 서명을 controlKey로 다시 검증한다
  (`NativeCommunityMobileIdentity.signApprovalChallenge`). 휴대폰의 `CrossDeviceApprovalKnownDevice(controlKey:)`가 같은 키를 디렉터리 행에서 읽는다.
- **결재자 등록(옵트인, 이 Mac 화면에서만).** `src/crossDeviceApproverRegistry.ts` — 앱 데이터의 `cross-device-approvers.v1.json`(0600, 원자적 쓰기, 잠금),
  최대 8대. 후보는 **이 Mac의 발급자 서명 디렉터리에 있는 같은 프로필의 휴대폰**뿐이고 deviceId·enrollmentId·`biometricPublicKey`를 디렉터리에서 읽는다 —
  요청 본문·AI·보낸 Mac이 키를 넣을 길이 없다. 추가는 앱의 Tauri 명령 `cross_device_approver_add`만 한다: Touch ID/Apple Watch(`agentstoz_owner_authenticate_biometric`)
  → 프로세스 소유자 키로 `HMAC(cross-device-approver-v1\n<issuedAt>\n<nonce>\n<argsJson>)` → 관리 경로 `/api/remote-control/cross-device-approvers/add`.
  사이드카는 1분·nonce 한 번·상수 시간 비교로 증명을 확인하고(소유자 키가 없는 소스 서버는 추가 불가), **디렉터리를 다시 읽어** 같은 휴대폰·같은 키·
  보았던 목록 revision일 때만 넣는다. 추가마다 되돌아가지 않는 `grantRevision`을 새로 준다(같은 휴대폰 재등록은 교체 — 옛 결재는 `superseded`).
  해제는 일반 관리 요청이다 — ⚠️ 단 **마지막 휴대폰을 지우면 착수 관문이 꺼진다**(아래 「리뷰 반영」의 남은 일). 화면: 원격 제어 창 「승인된 모바일 기기」의 「다른 Mac의 작업을 휴대폰으로 결재」. 두 화면에 같은 코드
  (`ABCD-EF01`, 생체 키 지문 앞 8자리)가 보여 고른 휴대폰이 맞는지 확인한다. MCP 도구·휴대폰 op·커뮤니티 경로에는 등록 길이 없다(`tests/cross-device-approver-registry.test.ts`).
  ⚠️ 등록 파일을 **읽지 못하면 「등록 없음」이 아니다** — `approvers()`는 던지고, 착수 관문은 「등록 있음」으로 보고 작업을 붙잡는다.
- **P2 착수 관문(`src/opsRequestHost.ts` `startApproval`, 연결부 `src/opsStartApproval.ts`).** 대상: 다른 기기에서 온 OPS **작업**(질문 방식 아님, 사람 자신의
  휴대폰 제출 아님, 이 Mac이 스스로 보낸 것 아님)이고 이 Mac에 결재 휴대폰이 하나라도 등록됐을 때. **등록이 없으면 지금과 바이트까지 같다**(테스트).
  - 큐에서 그 작업 차례가 오면 잠금 밖에서 결재를 한 번 요청한다(작업 행 ID에서 만든 결정적 approvalId·taskId, 사실 요약값=행 ID+본문 해시 — 응답을 잃어도
    다시 물으면 같은 결재가 나온다). 기다리는 동안 영수증 `message`가 고정 문장(`OPS_START_APPROVAL_MESSAGES.waiting`)이라 보낸 쪽은 기존 영수증 그대로
    이유를 본다 — **새 영수증 키 없음**(옛 Mac도 읽는다). 기다리는 작업은 큐를 막지 않는다(뒤 작업은 평소대로 시작).
  - 허락을 읽는 순간 그 자리에서 `consume`하고 작업에 `startApproval.approved`를 같은 단계에 적는다 — 앞 작업이 오래 돌아도 허락이 만료되지 않고, 시작은
    `queued→starting` 주장 한 번뿐이라 **정확히 한 번**. 시작 직전(주장 전) 휴대폰의 「작업 멈추기」를 다시 읽는다.
  - 거절·10분 만료·멈춤·취소/대체/알 수 없음·휴대폰에 물을 수 없음(서명 실패 등)은 각자 고정 문장으로 `failed`. **다시 보내거나 다시 묻지 않는다.**
  - **재시작**: 결재를 기다리던(허락을 이미 받았어도 시작 전인) 작업은 `failed`(`restarted`) — 결재 장부도 그 결재를 `expired`로 만든다. 저절로 시작하지 않는다.
  - 카드: 종류 `start`·T1·루트 `agent`(다른 Mac의 OPS가 사람에게서 받았는지 AI에게서 받았는지 이 Mac은 알 수 없다), 프로젝트 라벨 `OPS`, 출처는 보낸 Mac의
    커뮤니티 deviceId(디렉터리에서 `agentDeviceId`로 찾고, 못 찾으면 휴대폰이 「등록되지 않은 기기」로 보인다). **작업 본문은 서명된 `summary`로 가지만
    휴대폰은 착수 카드의 summary를 「AI가 쓴 설명 — 확인되지 않음」 아래 접어서만 보인다** — 받는 Mac은 「이 글을 받았다」만 증명할 뿐 내용이 참이라고 하지 않는다.
    그래서 새 `note` 필드를 만들지 않았다(휴대폰·Mac 양쪽 정확한 키 디코더를 건드리지 않음).
  - ⚠️ **정기 업무보고도 붙잡힌다.** 본문으로 정기 보고를 가려 면제하면 누구나 보고처럼 쓴 글로 결재를 건너뛸 수 있다(위 「전체방 정기 업무보고」의 F6과 같은 이유).
    결재 휴대폰을 등록한 Mac은 정기 보고마다 허락해야 하고, 10분 안에 허락이 없으면 그 보고는 실행되지 않는다.
- **P3 휴대폰 화면(`mobile/ios/App/CommunityActions*.swift`).** 「OPS 요청」 기능에 연결했을 때, 그 Mac이 `approvals` op을 광고하면 「결재」 칸에 결재함 행과
  기다리는 결재 수 배지가 보인다(옛 Mac은 칸 자체가 없다). 카드 셋 — 「허락할까요?」·「그 기기에서 직접 하셔야 합니다」·「처리 결과」 — 의 문구·판정은
  `CrossDeviceApprovalPresentation`(AgentsToZCore, `swiftc -D CORE_CHECKS`로 검사): 연결한 Mac이 아닌 Mac의 카드, controlKey가 아닌 키의 서명, 이 휴대폰 것이
  아닌 결재, 만료된 결재에는 버튼이 없다. 이름은 휴대폰 자기 목록에서만. 결정은 Face ID로 이 휴대폰의 커뮤니티 생체 키(발급자가 인증한 그 키인지 다시 확인)가
  서명하고(`MobileUnifiedEnrollment.signApprovalDecision`), 보내기 전에 기존 작업 기록(journal)에 남기며 결과를 모르면 「unknown」으로 표시할 뿐 **다시
  보내지 않는다** — 기록의 원래 영수증만 조회한다. 등록되지 않은 휴대폰은 결재함에서 Mac 화면에 입력할 코드를 본다. 앱 파일은 시뮬레이터 SDK로 타입 검사만 했다.
- 검증: `tests/ops-start-approval.test.ts`(등록 없음=그대로·기다림이 큐를 막지 않음·허락 한 번·거절·만료·재시작 둘·멈춤·물을 수 없음·등록 파일 못 읽음·질문 방식),
  `tests/cross-device-approver-registry.test.ts`(저장소·증명 벡터·원격 등록 길 없음), `tests/community-mobile-native-identity.test.ts`(controlKey 서명),
  `bun scripts/check-computer-use-control.ts`, Swift `CrossDeviceApprovalChecks`. Rust 벡터 `tests/fixtures/cross-device-approver-proof.txt`는 TS와 Rust가 함께 본다.

### 리뷰 반영 — 잘린 본문·멈춤 읽기 실패·읽을 수 없는 결재·남은 카드·다운그레이드 (2026-12-11)

코드·단위 테스트·Swift 체크(코어 `CORE_CHECKS`, 앱 파일은 시뮬레이터 SDK 타입 검사)로 확인했다. 실기기는 확인하지 않았다.

- **잘린 작업 본문은 받는 Mac이 그렇다고 말한다.** 카드의 `summary`는 240바이트(한글 약 80자)까지라, 보낸 Mac(또는 그 AI)이 앞에 무해한 글을 두고 진짜 지시를
  뒤에 둘 수 있었다. 끝의 「…」은 보낸 쪽도 쓸 수 있어 증거가 못 된다. 착수는 T1이라 T2처럼 「그 기기에서만」으로 올리면 긴 OPS 작업(대부분)이 결재 휴대폰을
  등록한 Mac에서 아예 못 돈다 — 그래서 올리지 않고, 본문이 잘리면 **이 Mac이 계산하는 프로젝트 라벨**에 사실을 적는다:
  `OPS(요청 원문 1234자 중 앞부분만 보임)`(`opsStartApprovalProjectLabel`). 라벨은 서명된 헤드라인과 Face ID 문구에 나오고 접힌 AI 글 밖이며, 보낸 쪽이 쓸 수 없다.
  라벨은 호스트의 120바이트 안에 들어가도록 이름 쪽을 줄인다. 휴대폰·Mac 디코더 변경 없음(새 키 없음).
- **멈춤 읽기 실패는 멈춤이 아니다.** 예전에는 `starting`을 주장한 뒤 멈춤을 읽고, 읽기가 실패하면(Control 바쁨·문맥 변경) 「주인이 휴대폰에서 멈춰…」로
  실패시켜 허락을 쓴 작업을 주인 탓으로 버렸다. 이제 **주장 전에** 읽고, 실패하면 아무것도 바꾸지 않고 다음 틱에 다시 읽는다(허락은 이미 소비돼 작업에
  `approved`로 남아 있다 — 24시간 한도가 묶는다). 진짜 멈춤만 `stopped` 문장이다.
- **읽을 수 없는 결재는 그 결재의 수명까지만 기다린다.** 커뮤니티 신원이 없어 게이트가 계속 던지면 작업이 「기다립니다」 문장으로 무기한 `queued`에 남아
  대기 슬롯(기기당 8·전체 32)을 막았다. 이제 물은 시각(`startApproval.askedAt`, 없으면 접수 시각)에서 `OPS_START_APPROVAL_GIVE_UP_MS`(10분+1분)가 지나면
  `closed` 문장으로 실패시킨다. 그 뒤엔 어차피 결재를 쓸 수 없어 아무것도 시작하지 않는다 — 슬롯을 비우고 보낸 쪽에 마지막 영수증을 줄 뿐이다.
  읽히는 결재는 예전처럼 장부의 만료(`expired`)를 따른다.
- **큐를 다른 길로 떠난 작업은 휴대폰 카드를 닫는다.** 정기 보고 대체·OPS 연결(scope) 변경·보낸 기기 이탈·재시작으로 기다리던 작업이 실패해도 카드가 10분간
  「허락할까요?」로 남아, 허락하면 「허락됨」이 보이지만 아무것도 돌지 않았다. 이제 `OpsRequestHost.change`가 「허락 전 대기」→「queued 아님」 전환을 잡아
  다음 틱에 잠금 밖에서 `gate.cancel`(→ `CrossDeviceApprovalHost.cancel`)로 닫는다(최선 시도, 64개 상한). 모든 실패 경로가 `change`를 지나므로 새 경로도 덮는다.
- **다운그레이드는 닫힌 쪽으로 실패한다.** 대기 상태는 `queued` 행의 새 필드 `startApproval`뿐이라, 관문 이전 빌드(옛 DMG·2호 빌드·롤백)가 같은 암호화
  파일을 열면 그 필드를 무시하고 평범한 작업으로 시작했을 것이다. 이제 **허락 전 대기 작업이 하나라도 있는 동안** OPS 장부 메타데이터 버전을
  `OPS_REQUEST_SCHEMA_HOLDING`(2)으로 둔다 — 옛 빌드는 1이 아니면 `OPS_REQUEST_SCHEMA_UNSUPPORTED`로 파일 전체를 거절한다. 마지막 대기 작업이 큐를 떠나면
  (시작·실패·만료) 같은 트랜잭션에서 1로 돌아가므로 평소의 다운그레이드는 예전과 같다. ⚠️ 대기 중에 다운그레이드하면 그 Mac의 OPS 수신·결재 장부가 통째로
  멈춘다(같은 파일) — 다시 올리면 재시작 복구가 대기 작업을 `restarted`로 실패시키고 버전이 1로 돌아간다.
- **한 정산 패스에 호스트를 한 번만 푼다.** `crossDeviceApprovalHost()`는 매번 Control IPC(`identity.context()`)라, 대기 작업 N개마다 2N번이 OPS 잠금 안에서
  돌았다. 게이트가 푼 호스트를 1초 재사용한다(`hostReuseMs`). 호스트의 읽기·소비는 로컬 장부라 1초 묵은 객체도 안전하고, 서명(요청)은 매번 새로 푼다.
- **휴대폰: Face ID 뒤 보내지 못한 결정은 그렇게 말한다.** `decideApproval`은 Face ID 전에 `!busy`를 보지만 서명하는 사이 다른 요청이 시작될 수 있고,
  그러면 `effect`가 조용히 돌아가 결정이 기록도 안내도 없이 버려졌다. 이제 `effect`가 「맡았는지」를 돌려주고, 맡지 않았으면 「다른 요청을 처리하는 중이라
  보내지 않았어요…」(또는 연결이 바뀜)를 보인다. 아무것도 보내지 않았고 자동으로 다시 보내지 않는다. 「작업 멈추기」도 같다.
- **남은 일 — 결재자 해제에 소유자 확인이 없다(거절이 아니라 미룸).** 추가는 Touch ID 증명이 필요하지만 해제는 관리 권한 요청 하나로 되고, 마지막 휴대폰을
  지우면 `hasApprovers()`가 false가 되어 이후 다른 Mac의 작업이 결재 없이 시작된다 — 앱 웹뷰의 스크립트 하나가 보호를 끌 수 있다. 고치려면 별도 라벨
  (`cross-device-approver-remove-v1`)의 Tauri 명령(Touch ID)과 사이드카 검증이 필요하고(적어도 「마지막 한 대」 해제에), Rust를 이번 단계에서 컴파일·검증할 수
  없어 미뤘다. 기존 추가 명령을 재사용하면 Touch ID 문구가 「등록합니다」라 오해를 부르므로 쓰지 않는다.
- 검증: `tests/ops-start-approval.test.ts`에 잘린 본문 라벨·라벨 길이·멈춤 읽기 실패 뒤 시작·진짜 멈춤·읽을 수 없는 결재의 수명·연결 변경 시 카드 닫힘·
  대기 중 스키마 버전 2→1·호스트 재사용을 더했다.

## 기기 이름은 신원이 아니다 — 비교 키 하나, 겹치면 경고, 오래된 읽기는 나이로 (2026-12-12, S3, 코드·단위 테스트·격리 포털로 확인, 실기 미확인)

소유자가 휴대폰에서 본 것: 한 기기가 「아젠투지2호」와 「아젠투지 2호」 두 줄로 보였고, 「12:26 확인」이 몇 시간 동안 지금인 것처럼 남아 있었다
(다기기 감사 2026-12-12의 A-3·A-4, A-9의 이름 부분). **와이어는 바꾸지 않았다** — DTO 키·프로토콜 버전·스키마·새 읽기·새 타이머 모두 없다.

- **비교 키는 `src/deviceNameKey.ts`의 `deviceNameKey` 하나다**: NFKC → 공백(전각·폭 없는 공백 포함) 전부 제거 → `toLowerCase()`.
  커뮤니티 표시 이름(「이름 / 아젠투지(OPS)」)은 `communityDeviceNameKey`(`workroomDeviceLabel.ts`)로 이름 부분만 키로 만든다.
  **저장된 이름은 적힌 그대로다** — 키는 비교에만 쓴다. 기기 이름을 비교하는 곳에 정규화기를 따로 두지 않는다
  (`tests/device-name-key.test.ts`가 파일 목록으로 지킨다). `@` 입력의 느슨한 매칭(`workroomCommunityMention.ts`)은 이 키 위에 구분 기호만 더 뺀다.
  ⚠️ `remoteTeamProjectSearch.ts`의 `nameKey`와 `conversationTargetDirectory.ts`의 키는 **프로젝트 이름**이라 대상이 아니다(감사 문서의 목록과 다름).
- **이름으로 합치는 것은 한 경우뿐이다**: 휴대폰 「연결한 Mac」에서 **직접 연결한 Mac 한 대**와 **커뮤니티 줄 하나**의 키가 같을 때
  (`RemoteFleetCard.tsx` `fleetRoster`). 휴대폰에는 그 둘을 잇는 식별자가 없어서(페어링의 hostId와 커뮤니티 `ref`는 다른 것이다) 이름 키가 유일한 연결이다.
  적힌 이름이 다르면 「커뮤니티 목록의 「X」와 같은 이름으로 보고 한 줄로 표시합니다.」를 「자세히」에 남긴다.
  같은 키의 연결한 Mac이 둘이거나 커뮤니티 줄이 둘이면 **아무것도 숨기지 않고** 경고만 한다.
- **커뮤니티 기기 둘의 키가 같으면 합치지 않는다.** 둘 다 보이고, 각각 경고와 가릴 것을 붙인다.
  - 휴대폰(`remoteCommunityTwins.ts`): 「연결한 Mac」의 커뮤니티 줄·방 목록·방 머리·워크룸 「기기」 탭에 「이름 겹침 · Windows · 구분 a1b2」.
    구분은 DTO에 이미 있는 `ref` 앞 네 자리다(비밀 아님 — endpointId의 해시). 휴대폰 DTO에는 하트비트 시각이 없다.
  - Mac: 「아젠투지 대화」 방(`agentstozRooms.ts`의 `twin`·`roomTell`, 방은 여전히 deviceId마다 하나), 워크룸 「기기」 탭(`communityDeviceTwins.ts`),
    포털 기기 카드(`portalDeviceInventory.ts` `portalDeviceNameTwins` — 재설치 ID는 별칭으로만 접고 이름으로는 접지 않는다).
    가릴 것은 OS · 마지막 신호 · 기기 ID 앞 여덟 자리다. 이 기기 자신의 이름도 한 대로 센다.
  - ⚠️ 휴대폰 방은 **적힌 이름**이 방 키다(`remoteCommunityRooms.ts`). 글자까지 똑같은 이름의 기기 둘은 여전히 한 방이고 그 방은 보내지 않는다
    (어느 기기인지 가릴 수 없다 — 문구만 그렇게 말하도록 고쳤다). `ref`로 방을 나누는 것은 이 조각에서 하지 않았다.
- **이름을 정하거나 바꿀 때**(`deviceName.ts` `deviceNameClash`): 다른 알려진 기기와 키가 같으면 경고를 보이고 확인을 받는다. **막지 않고,
  다른 기기의 이름을 바꾸지 않는다** — 이름이 유일해야 하는지는 소유자 결정(D-9)이 열려 있다. 닿는 곳: `DeviceNameEditor`(커뮤니티 패널·기억 화면,
  `otherDeviceNames`), 포털 설정 저장(`PortalManager.saveSettings`, 기기 목록을 이미 받았을 때만 — 이 확인을 위해 읽지 않는다), 새 PC 초대의 이름
  (`SetupWizard`), 배포 포털의 기기 이름 바꾸기·새 기기 이름(`portal-main.tsx`, `window.confirm`). Enter는 확인을 대신하지 않는다.
- **「마지막 신호 N분 전」**(D-13, 비용 0 — `communityDeviceLiveness.ts` `communityDeviceLastSignal`): 하트비트는 10분 간격이고 「응답 없음」은 30분 뒤라,
  점 하나로는 반 시간 묵은 상태가 지금처럼 보였다. 목록이 이미 싣고 있는 `lastSeenAt`으로 방 머리(`rooms-device-meta`), 워크룸 「기기」 탭의 툴팁과
  고른 기기 줄(`workroom-device-signal`), 대화 세션의 기기 머리(`session-directory-device-signal`)에 항상 보인다. 응답 없음일 때는 기존 「마지막 N분 전」이 그 자리다.
  읽을 수 없는 하트비트는 추측하지 않는다(표시 없음). 휴대폰 커뮤니티 줄에는 없다 — DTO에 시각이 없고, 넣으려면 와이어 변경이다.
- **읽은 시각은 나이로**(`src/readingFreshness.ts`): 다른 기기를 읽은 시각이 **5분**(`READING_STALE_MS` — 휴대폰이 직접 연결한 Mac에 이미 쓰는
  「5분 넘게 조용합니다」와 같은 선)을 넘으면 「42분 전 확인 · 12:26」처럼 나이를 먼저, 경고 톤(`var(--warn)`)으로 쓴다. 그 전에는 예전 글자 그대로다.
  대화 세션의 기기 머리 「확인 …」(`observedLine`)과 휴대폰의 네 목록([remote-control](remote-control.md))이 쓴다. 화면이 이미 가진 시각과 이미 도는 시계로만
  다시 그린다(대화 세션은 자기 15초 시계, 휴대폰은 `useLinkClock`).
- 검증: `tests/device-name-key.test.ts`, `tests/device-name.test.ts`, `tests/remote-fleet-card.test.tsx`, `tests/remote-community-rooms.test.ts`,
  `tests/agentstoz-rooms.test.ts`, `tests/community-device-liveness.test.ts`, `tests/portal-device-inventory.test.ts`, 격리 포털 `tests/remote-fleet-roster.e2e.mjs`.

## 「아젠투지 대화」 페르소나 감사 뒤 손질 (2026-12-16)

사용자: 「아젠투지 대화, 아젠투지 봇 기능이 맥락이 맞는지 제대로 작동하는지 감이 안온다」 → 페르소나 7명 여정 감사 + 15개 제품 벤치마크 뒤 고친 것.
- **전체방 안내는 라우터를 따른다**: 선임이 있으면 안 부른 글은 선임이 받는다고 말한다. 질문(읽기만)의 선임 미리보기는 「읽기만 하며 답합니다」 —
  「나눠 맡깁니다」는 작업에만(`routePreview`). 예전 고정 문구 「안 부르면 물을 수 있는 Mac 모두」는 선임이 있을 때 틀렸다.
- **AI가 보낸 요청은 사람 말풍선으로 그리지 않는다**: OPS MCP(`callerOpsRequestDispatch`)로 들어온 submit은 장부 행에 `sentBy:'ai'`를 남기고,
  기기 방은 「AI가 보낸 요청」 줄과 점선 테두리로 그린다. 창·음성·휴대폰 경로는 그대로(옛 행은 사람으로 본다). 휴대폰 DTO에는 싣지 않는다.
- Windows 안내의 「전체방 대화는 지금도 됩니다」는 틀린 말이었다(Mac 전체방에는 대화 칸이 없고 @2호는 거절된다) → 「커뮤니티 입장은 그대로 유지됩니다」.
- 행 「끝냈어요」 옆 사이드바 「일하는 중」(감사 03 스크린샷)의 원인: 사이드바는 장부 요약을 5초마다 따로 읽어, 방이 먼저 읽은 완료가 최대 5초 늦게
  반영됐다. 방이 자기 읽기에서 행이 끝난 것을 보면 바로 요약을 다시 읽게 했다(2026-12-17, e2e는 고치기 전 2/2 실패·뒤 2/2 통과).
  스레드 카드의 「답변 필요」는 이어진 업무 스레드 자체의 질문이라 맞는 표시다. 하나의 상태 사다리(기록됨→접수→작업 중→사람 필요→끝/결과 모름, 각 단계 시각)는 벤치마크 제안으로 남긴다.

## 「확인 필요」 — 사람이 볼 것을 한곳에 (2026-12-17, Mac 창만)

「아젠투지 대화」 사이드바 맨 위의 「확인 필요」(`rooms-open-needs`, 건수 칩 `rooms-needs-count`)는 사람을 기다리는 것을 모은 목록이다.
고르는 규칙은 `src/agentstozNeedsMe.ts`의 `needsMeItems` 하나다(검사 `tests/agentstoz-rooms-needs-me.test.ts`).
- **모으는 것**: 기기 방의 요청 중 결과를 모르는 것(`opsSentPhase` `unknown`·`not-found`, 60초 지나도 돌아오지 않은 `sending`)과
  받는 쪽이 `needs-attention`·`unknown`으로 답한 것 — 24시간(`ROOM_POLL_WINDOW_MS`) 안만. 전체방 질문은 그런 기기가 하나라도 있으면 한 줄이다.
  봇 대화는 `needs-answer`·`unknown`(7일 안), 봇 루틴은 `needs-human`(기간 제한 없음 — 사람이 다시 켤 때까지 멈춰 있다).
- **읽기만 한다**: 기기·전체방 줄은 창이 이미 5초마다 읽는 장부 요약(`ops-ledger` `summary`)에서 오고, 봇 대화·루틴은 봇 창과 같은 로컬
  경로(`/api/control-profile/bots`의 목록 → 봇마다 `conversations`·`routines`, 최대 8개 봇)를 30초(`ROOM_POLL_MID_MS`)마다, 창이 보일 때만 읽는다.
  새 네트워크 표면·휴대폰 DTO·`AiTerminalSummary` 키는 없다.
- **항목은 열기만 한다**: 「기기 방에서 보기」는 그 기기 방을 열고 해당 줄을 가운데로 가져와 테두리로 표시한다(`data-focused`). 「전체방에서 보기」는
  질문 카드를, 「대화 열기」는 봇의 그 대화를, 「루틴 열기」는 봇의 루틴 패널을 연다(`AgentsToZBotChatApp`의 `rooms.focus`). 목록 자체에는 확인·다시
  보내기·다시 켜기 버튼이 없다 — 결과를 모르는 요청은 자동으로 다시 보내지 않는다는 규칙을 목록이 우회하지 않게 했다. 행동은 그 자리의 같은 ID 버튼과
  루틴 패널의 확인 창이 한다. 사이드바로 다른 방을 열면 표시 위치를 잊는다(나중에 다시 와도 튀지 않게).
- 검증: e2e `tests/agentstoz-rooms.e2e.mjs`의 「확인 필요」 단계(5호 접수 미확정 + 멈춘 루틴, 목록을 띄우고 누르는 동안 `ops-action` submit·ask와 봇 변경 요청 0건).

## 진행 단계 사다리 — 휴대폰과 Mac이 같은 말로 (2026-12-17)

휴대폰의 「아젠투지 대화」 전체방·기기별 방 작업, 아젠투지봇 대화, Mac 「아젠투지 대화」 창의 요청 행이 **한 모듈**
(`src/requestLadder.ts`)의 단계를 그린다: 기록됨 → `<받는 기기>이/가 받음` → 작업 중 → (사람 필요) → 끝남 / 결과 모름.
그리는 요소도 하나다(`src/RequestLadderView.tsx`의 `RequestLadderView`, `ol.request-ladder` · `li[data-step][data-state]`).
- **Mac 창**: `deviceChatTurn(...).ladder = ladderFromOpsRequest(row)` — 장부의 시각 그대로(기록됨=row.createdAt,
  받음=receipt.createdAt, 현재 단계=receipt.updatedAt). 사이 단계의 시각은 장부에 없어 비워 둔다(지어내지 않는다).
- **휴대폰**: 원격 DTO에 키를 더하지 않았다 — 방 작업은 Mac이 이미 보내는 `label`(=`requestView().label`, OPS_STATE_LABELS)에서
  단계를 되읽고(`ladderStepFromRoomTaskLabel`), 봇은 `conversation.state`에서 읽는다(`ladderStepFromBot`). 각 단계의 시각은
  **이 휴대폰이 그 단계를 처음 본 시각**이며 브라우저 저장소에 요청별로 남는다(`observeLadder`, 48건 상한). 그래서
  **프로토콜 버전은 그대로**(`agentstoz-local-v9`).
- ⚠️ 봇 사다리 키는 `agentstoz.mobile-bot-ladder.v1.*`다 — `agentstoz.mobile-bot-send.v1.<scope>.` 아래에 두면 전송 영수증
  읽기가 모르는 키로 보고 「보관한 봇 전송 기록을 읽지 못했습니다」가 뜬다(실제로 그랬다).
- 「사람 필요」는 실제로 거쳤을 때만 나타나고, 「결과 모름」은 「끝남」 자리를 대신한다. 결과 모름은 다시 보내라는 뜻이 아니다.

## 진행 알림 — 휴대폰에서 맡긴 요청이 「사람 필요」·「끝남」에 닿으면 (2026-12-17)

휴대폰마다 켜는 스위치(`RequestAlertsSwitch`, 기본 꺼짐, 동의 문장 `REQUEST_ALERTS_COPY.consent`). 켠 뒤 Mac이 접수를
확인한 요청만 Mac에 「지켜볼 것」으로 등록한다 — 새 작업 동작 `request.alerts`(`src/requestAlerts.ts`, 기능 목록에 광고하지
않는다. 예전 Mac은 「형식이 올바르지 않습니다」로 거절 → 휴대폰은 「Mac 업데이트 필요」로 말한다). 끄면 `{device, off:true}`로
그 휴대폰의 등록만 지운다. 등록은 Mac이 직접 연결한 휴대폰에서만(커뮤니티 전달 거절), 방 작업은 그 소유자의 장부 행이 있어야,
봇은 「봇 대화」 권한과 봇 프로젝트 권한이 있어야 한다.
Mac(`src/requestAlertsHost.ts`)은 5초마다 등록된 요청만 읽고 `stepRequestLadderAlerts`로 판정한다 — 사람 필요는 다시 들어설
때마다(최대 3번), 끝남은 한 번, 결과 모름은 조용히 끝낸다. 2시간 넘게 지난 단계는 알리지 않고, 등록은 24시간 뒤 사라진다(32건
상한). **기억을 먼저 저장한 뒤** 넘기고, 넘기기 실패는 다시 하지 않는다. 전송은 기존 워크룸 푸시 길(`workroomPushHost.handOff`
→ Screen → screen-push → APNs, kind `needs-answer`/`turn-finished`)을 그대로 쓴다. 세션 해시는 별도 도메인이라 알림을 눌러도
어느 워크룸에도 맞지 않는다(안내만 뜬다). 상세: `docs/claude/remote-control.md` 「진행 알림」.

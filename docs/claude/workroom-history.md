# 휴대폰 워크룸 대화 기록 · 업데이트 뒤 이어 열기

> CLAUDE.md에서 옮긴 상세 노트다(2026-10-24, 원문 그대로 · 제목 수준만 한 단계 올림). 이 영역의 코드를 고치기 전에 읽는다.
> 새 결정·함정은 이 파일에 적고, CLAUDE.md에는 색인 한 줄(필요하면 절대 규칙 한 줄)만 더한다. 「위/아래 절」이라는 말은 옮기기 전 CLAUDE.md 안의 위치를 가리킬 수 있다 — 색인에서 찾을 것.

## 데스크톱 프로젝트별 저장된 대화

- 「프로젝트 세션」과 저장된 대화의 프로젝트 필터는 등록된 기본 폴더와 현재 Git에서 확인한 워크트리의 기록을 시간순으로 보여 준다. 대화 행에는 원래 작업 폴더가 남는다. 이름이 같아도 등록 ID가 다르면 별개 프로젝트다.
- 로컬 Agent Runtime 관리 API의 `list`는 `targetId`와 함께 `includeWorktrees: true`를 받을 수 있다. 이때 `targetId`는 등록된 기본 폴더 ID다. 호스트는 해당 프로젝트의 Git 작업 폴더만 다시 확인하고, 해당 범위에서 50개씩 읽는다. 다른 프로젝트나 보관 상태의 커서는 다시 첫 페이지부터 확인해야 한다.
- 현재 연결 관계를 확인할 수 없는 과거 작업 폴더의 기록은 전체 저장된 대화에서 확인할 수 있다. 모바일 원격 기록 목록, 이어 열기와 제목 변경은 각각 기존의 정확한 작업 폴더 및 대화 ID를 사용한다.

## 휴대폰 워크룸 대화 기록 — 목록·이어 열기는 별도 권한이다 (`workroom-history-v1`, 2026-10-15)

워크룸 대화 기록(`WorkroomConversationService`)은 로컬 전용이었다. 이제 휴대폰 포털의 워크룸 아래 접힌 「대화 기록」에서
허용된 프로젝트의 지난 대화를 보고, 저장된 대화를 **이 Mac에서** 다시 연다. 정본: `src/workroomHistoryRemoteProtocol.ts`(와이어·
권한 이름·휴대폰 보관)·`src/workroomHistoryRemoteHost.ts`(Mac)·`src/remoteWorkroomHistoryClient.ts`·`src/RemoteWorkroomHistoryPanel.tsx`.

- **권한은 새 grant 필드 `historyScopes`**(`history.read`·`history.resume`)다. ⚠️ `MOBILE_WORKSPACE_SCOPES`에 넣지 말 것 — 옛
  reader가 모르는 workspace scope를 거절해 grant 파일 전체를 못 읽는다. 옛 검증기는 모르는 **키**는 무시하므로 롤백해도 파일이
  읽히고 아무 권한도 주지 않는다. 기본 꺼짐이고 Mac 대화상자의 체크박스로만 켠다(기존 페어링은 아무것도 받지 않는다).
  체크하지 않은 대화상자는 요청 본문에 그 키를 싣지 않는다(`historyGrantFields`). 이어 열기는 보기를 포함한다.
  ⚠️ grant 저장은 통째 교체다. 기록 권한을 고치지 않는 프로젝트 패널(`AiTerminalPanel`)의 접근 허용 저장은 **저장 직전에 `/access`를 새로 읽어**
  그 연결의 `historyScopes`를 싣는다(`src/workroomAccessSave.ts` — 5초 폴링 상태를 쓰면 다른 창이 방금 끈 권한을 되살린다).
  ⚠️ **기록 권한은 허용한 범위 안에서만 따라간다.** QR 대화상자는 범위마다 기록을 허용하고, 패널 저장은 범위를 패널의 프로젝트·폴더로 바꾼다 —
  그대로 실으면 아무도 허용하지 않은 프로젝트로 기록 권한이 옮겨 갔다(리뷰 2026-10-16). 그래서 관리 목록이 그 권한을 허용한 범위
  (`historyGrantScope`, 로컬 관리 목록에만 — 와이어 아님, 폴더는 정체가 그대로일 때만)를 함께 싣고, 저장 범위가 같은 종류이면서 그 안일 때만
  싣는다(좁히기는 허용). 범위가 바뀌면 끈 채로 저장하고 그렇게 말한다. 못 읽으면(옛 사이드카·읽기 실패·형식 오류·범위 없음) 싣지 않는다 —
  fail-closed(기록 꺼짐)이고, 패널이 마지막으로 본 상태에 기록이 있었으면 그렇게 말한다.
- **기능 광고는 확장 답에만**(`protocol.capabilities.extended`). 레거시 8개 답에서 거른다 — 안 거르면 `conversations-v1`이 밀려난다.
  LAN 서버는 광고하지 않는다(LAN 페이지에 기록 화면이 없다). 광고하지 않는 옛 Mac이면 휴대폰은 화면 자체를 그리지 않는다.
- **동작 이름은 `workroom.` 밖**(`history.list`·`history.resume.review/execute/status`)이고, 커뮤니티 제어 실행기와 휴대폰 전달
  분기(`device`)가 **명시적으로 거절**한다(`REMOTE_HISTORY_COMMUNITY_REFUSAL`) — 커뮤니티 입장은 기록 권한이 아니다.
- **행은 불투명 id·제목·AI·상태·갱신 시각·revision·`resumable`뿐**이다(w14부터 `detail`을 물은 휴대폰에만 이유 `why` — 아래 「업데이트 뒤 작업 세션 이어 열기」). 프로바이더 대화 id·경로·세션/대상 id·계정 이름을 싣지 않는다.
  한 쪽 최대 20행이고 응답 7,000바이트에 맞게 자른 뒤 마지막 행부터 이어 읽는다(한글 제목은 글자당 3바이트).
  요청이 고른 프로젝트 밖의 대화는 어떤 id를 보내든 「찾지 못함」이다(`json_extract` 필터 + 커서의 대상 확인).
- **이어 열기는 로컬 review → execute → status를 그대로 쓴다** — 권한 우회 없음(`historyResume`이 bypass를 거절), 새 실행 경로 없음.
  요청 id는 연결(owner `device:<host>:<controller>`)별로 해시해 네임스페이스를 나눈다(`rh_` + sha256(owner, id)) — 다른 기기는 같은 id로
  아무것도 알 수 없다. ⚠️ owner는 **페어링 하나**다: 새 QR로 다시 페어링한 같은 휴대폰은 새 relay controller id라 다른 owner로 묻는다.
  review는 그 기기·그 프로젝트·그 대화에만 쓰인다. **grant는 실행 경계에서 다시 본다**: `perform(…, {allowed})`가 launch 직전
  `validate` 안에서 확인하고, 거기서 끊기면 영수증은 `rejected`다. 다른 CLI 계정으로 연 대화는 `account.select` 권한이 있어야 연다.
- ⚠️ **결과를 모르면 다시 실행하지 않는다.** 휴대폰은 execute를 보내기 **전에** `{host, conversationId, resumeRequestId, controlId, pairing, requestedAt}`을
  localStorage(`…pending-resumes.v2`, 첫 릴리스의 3-키 행은 `.v1`에서 읽고 지우기만 한다 — 옛 페이지가 새 행을 버리거나 덮지 않게 키를 나눴다)에 적고
  (못 적으면 실행하지 않는다), 응답 유실·새로고침·`unknown`은 모두 「결과 확인」(status)만 남긴다. status는 **그 요청을 보낸 프로젝트**에 먼저 묻는다 —
  휴대폰이 불러온 프로젝트 쪽에 그 id가 있든 없든(목록은 20개씩 나눠 받으므로 「안 보임」은 「없음」이 아니다). Mac이 그 프로젝트를 거절할 때만
  현재 프로젝트에 한 번 더 묻고(status는 아무것도 실행하지 않는다), 둘 다 거절되면 첫 거절을 보인다. 같은 연결의 같은 id 재전송은 영속 영수증으로 답해 두 번 띄우지 않는다.
  `pairing`은 relay controller id의 지문(`remoteHistoryPairing`, 휴대폰 밖으로 나가지 않는다)이다. `.v2`는 이 릴리스에서 `controlId`·`pairing`과 함께 나와 옛 페이지가 읽지 않는다.
- **「이어 열기」는 일부러 확인한다**(감사 2026-10-16). 확인 버튼이 「이어 열기」와 같은 자리·크기로 바뀌어서 두 번 탭 한 번에 review·execute가 나갔고,
  켜진 확인에는 취소가 없고 「새로 고침」 뒤에도 남았다. 지금은 제목 아래 따로 떨어진 블록(무엇이 열리는지 한 문장 + 「이 Mac에서 열기」·「취소」)이고,
  켠 지 500ms 안의 확인은 버튼 위에 떨어져도 무시하며(`REMOTE_HISTORY_CONFIRM_GUARD_MS`), 새로 고침·패널 닫기·Mac 전환이 끈다. 와이어는 그대로다.
  켜면 초점이 그 문장으로 가고(키보드·VoiceOver — 초점을 잃으면 WebKit의 다음 Tab이 프로젝트 선택으로 돌아갔다) 「취소」는 그 행의 「이어 열기」로 돌려준다.
  검증: `bun tests/remote-workroom-history-confirm.e2e.mjs`(Chromium 모바일·WebKit, 수정 전 코드에서 두 번 탭이 execute까지 보냈다).
  패널은 포털에서 `key={selectedHostId}`인 워크룸 블록 안에 있어 Mac을 바꾸면 다시 마운트된다 — 진행 중이던 요청의 결과는 새 Mac 패널에 쓰이지 않는다.
- ⚠️ **`not-recorded`는 증명될 때만**: Mac은 **묻는 연결(owner)**·id의 영수증이 없고 이 프로세스에서 그 id의 execute가 돌고 있지 않을 때 그렇게 답한다(영수증은 지우지 않는다).
  Mac은 같은 휴대폰의 이전 페어링을 볼 수 없으므로, **휴대폰은 그 요청을 보낸 페어링·프로젝트로 물었을 때만** 그 답을 믿는다(`settle`). 다른 페어링(새 QR),
  페어링을 모르는 행(첫 릴리스·당시 이름을 못 얻음), 다른 프로젝트로 물은 답(옛 Mac은 물은 프로젝트만 본다)의 `not-recorded`는 `unproven`이고 행을 남긴다
  — 「이전 연결로 보냈습니다」 또는 「단정할 수 없습니다」라고 말하고 지우기만 권한다. 이전 페어링의 행에는 「결과 확인」 대신 그 사실을 보인다(어차피 닿지 않는다).
  영수증이 다른 프로젝트에 있는데 그 프로젝트가 이 기기의 grant 밖이거나(게이트웨이가 호스트 전용 `targets`로 기기의 허용 대상을 넘긴다 — 와이어 아님),
  `record()`가 저널 오류를 삼켜 null이면 `unknown`이다. 예전엔 셋 다 `not-recorded`라 휴대폰이 유일한 손잡이를 지우고 「열리지 않았다」고 거짓말했다.
- **오래 `unknown`인 요청은 휴대폰이 정리한다**: 패널이 그 Mac의 미확정 요청을 **목록에 없는 대화까지** 모두 보이고(첫 렌더부터, 요약에 건수),
  「결과 확인」과 「목록에서 지우기」를 준다. 지우기는 「이 Mac이 이미 열었을 수 있다」는 확인을 거치고 Mac에는 아무것도 하지 않는다.
  상한은 Mac마다 32건(전체 64)이고 **보내기 전에** 거절하며 그 목록을 가리킨다. 같은 대화의 두 번째 미확정 요청은 덮지 않고 거절한다.
  전체 64건에는 **이 휴대폰이 더는 들고 있지 않은 Mac**(연결 해제·새 호스트 신원)의 행도 세므로, 어느 Mac의 「대화 기록」에서나 그 행들을
  「이 휴대폰에 연결되어 있지 않은 Mac에 보낸 요청」으로 보이고 같은 확인을 거쳐 지운다(`orphanedRemoteHistoryResumes` — 결과 확인은 없다).
  들고 있는 Mac은 저장된 연결(`sources`)과 연결 중인 Mac의 합집합이라, 아직 연결 중인 Mac을 「연결되어 있지 않음」으로 보이지 않는다.
- **오류는 경로 없이 나간다**: `prepareHistoryContext`의 Node `ENOENT … '<절대 경로>'`가 릴레이를 거쳐 휴대폰에 그대로 갔다. 원격 기록 호스트는
  안전한 한국어 문구만 통과시키고 나머지는 고정 문구로 바꾼다(`publicHistoryError`).
- 이어 열기가 끝나면(또는 결과 확인이 완료를 찾으면) 휴대폰이 **자기 세션 목록에 그 세션이 있을 때** 워크룸에서 고른다 — 기존 entry 경로에
  `keepDraft`를 실어 새 작업 작성칸의 초안·대상·AI는 그대로 둔다(`src/aiTerminalEntry.ts`). 와이어 키는 늘리지 않았다.
  ⚠️ **keepDraft entry는 진행 중인 「작업 시작」의 성공 뒤 정리를 막지 않는다**(통합 리뷰 w4, finding 1). `start()`는 「더 새 초안이 왔는가」를
  entry nonce(`applied`)가 아니라 작성칸 내용을 바꾸는 것만 올리는 `draftGeneration`으로 본다 — nonce로 보던 동안 시작 중에 도착한 keepDraft
  entry가 성공 뒤 비우기를 건너뛰게 해, 이미 시작한 요청이 켜진 시작 버튼 아래 남았다(두 번째 누름 = 같은 첫 요청의 두 번째 CLI).
  ⚠️ **자동 선택은 그 요청을 보낸 Mac이 아직 보일 때만 한다**(`selectResumedSessionOn`, 통합 리뷰 w4, finding 2). 포털의 워크룸 entry는 Mac별이
  아니라서, Mac A에서 시작한 이어 열기·결과 확인이 Mac B로 바꾼 뒤 끝나면 A의 세션이 B의 워크룸에 적용돼 B의 프로젝트·AI·선택을 덮었다.
  콜백이 만들어진 때의 Mac과 `selectedHostIdRef`를 목록 요청 앞뒤로 비교하고, 다르면 고르지 않는다(그 요청의 기록은 A 밑에 그대로 남는다).
- ⚠️ **화면은 `.ai-terminal-panel` 밖이다** — 포털이 `AiTerminalPanel`의 형제로 붙인다. 그래서 `.ai-terminal-panel …` 규칙이 하나도 닿지 않아
  실기(아이폰 13 Pro Max, 2026-10-16)에서 프로젝트 select가 가장 긴 이름 폭(~462px)으로 열 밖까지 늘어 페이지가 옆으로 스크롤됐고
  「불러오기」가 45×19pt였다. 지금은 토큰·공용 컨트롤 규칙이 `:is(.ai-terminal-panel, .ai-terminal-history)`를 함께 쓰고 배치는
  `AiTerminalPanel.css`의 history 절(select는 `minmax(0,1fr)` 칸·`overflow:hidden`, ≤640px·`pointer:coarse`에서 44px)이다.
  새 클래스를 쓸 때 `.ai-terminal-panel` 아래에만 정의하지 말 것. 검증: `tests/remote-workroom-history-layout.e2e.mjs`(Chromium·WebKit,
  390/428/가로 926 — 문서 폭·select 끝·44px·거절 문구) + `tests/remote-workroom-history-layout.test.ts`(규칙 계약).
- 검증: `tests/workroom-history-remote.test.ts`(와이어 엄격성·행 키 허용 목록·게이트웨이 권한 경계·전달 거절·대상 필터·응답 유실 뒤
  status·`unknown` 재실행 없음·실행 경계 재확인·계정), `tests/remote-workroom-history-client.test.ts`(휴대폰 쪽 정확히 한 번·옛 Mac),
  `tests/remote-terminal-grant.test.ts`(옛 검증기 사본이 새 파일을 읽음), `tests/remote-control-core.test.ts`(레거시 8개),
  `tests/agent-dialogue-control.test.ts`(커뮤니티 거절), `tests/workroom-access-save.test.ts`(패널 저장이 기록 권한을 새로 읽어 허용 범위 안에서만 싣고,
  범위가 바뀌거나 못 읽으면 싣지 않음), `tests/workroom-history-remote.test.ts`의 「phone ↔ real Mac host」(실제 호스트: 다시 페어링한 뒤의 `not-recorded`를
  믿지 않음), `tests/remote-workroom-history-client.test.ts`의 리뷰 묶음(페어링·프로젝트 규칙, 불러오지 않은 쪽의 프로젝트, 거절 뒤 한 번만 대체, 연결되지 않은 Mac의 행).
  `tests/workroom-usability.e2e.mjs`의 `keep-draft-entry-during-a-{plain-start,launch}-still-clears-the-started-request`(시작 중 도착한 keepDraft entry —
  고치기 전 코드에서 실패), `tests/remote-workroom-history-client.test.ts`의 「selecting the resumed session only on the Mac it was resumed on」
  (목록 요청 중·전에 Mac을 바꾸면 적용 안 함, 포털이 그 경로를 씀 — 새 export라 수정 전에는 실패).
  ⚠️ 실제 휴대폰·실제 CLI 재개는 아직 확인하지 않았다(정리 목록·자동 선택 흐름 자체는 브라우저 e2e 없음 — 서버 렌더·순수 함수로만 검사).

### 날짜 묶음 · 불러온 대화에서 찾기 (2026-12-07, 코드·격리 e2e로 확인, 실기 미확인)

- 최근 목록(모든 프로젝트)과 프로젝트 목록 모두 행을 「오늘」·「지난 7일」·「그 전」 아래에 둔다(빈 묶음은 그리지 않는다). 정본은
  `src/remoteHistoryGroups.ts`(순수): `remoteHistoryDayGroup(updatedAt, now)` — 「오늘」은 휴대폰의 같은 달력 날(Mac 시계가 앞서 미래인 값도 오늘),
  「지난 7일」은 지난 7일 안, 나머지와 읽을 수 없는 시각은 「그 전」. 묶음 안의 순서는 받은 순서 그대로다.
- **「불러온 대화에서 찾기」**(`remote-workroom-history-filter`, `type="search"`, 안내 「이미 불러온 목록에서만 찾습니다.」): `filterRemoteHistory`가
  제목·프로젝트 이름·AI 이름을 앱의 다른 검색과 같은 규칙(`matchesSearchText` — 초성·자판 전환, `matchesPhoneticName` — 영어 이름의 한글 발음)으로
  맞춘다. 맞는 것이 없으면 「불러온 목록에 맞는 대화가 없습니다.」. ⚠️ **읽기를 일으키지 않는다** — 입력 처리기는 검색어만 바꾸고, 「더 불러오기」를
  자동으로 누르거나 미리 쪽을 읽지 않는다(목록은 20개씩이라 「안 보임」은 「없음」이 아니다 — 그래서 문구가 「불러온 목록」이다).
- ⚠️ 행 라벨(`remoteHistoryRowLabels` — 같은 분의 같은 제목에 초·「대화 N」을 붙인다)은 **전체 목록으로 먼저** 만들고, 그 뒤 행과 라벨을 짝지어
  거른다. 걸러진 목록으로 만들면 같은 대화의 라벨이 검색어에 따라 바뀐다.
- 테스트 id(`remote-workroom-history-recent-row`·`-row`·`-view`)·이어 열기 500ms 확인 가드·미확정 목록·「결과 확인」·권한 안내는 그대로다.
  한 번에 지우는 버튼은 넣지 않았다. 스타일은 `AiTerminalPanel.css`의 history 절, `:is(.ai-terminal-panel, .ai-terminal-history)` 선택자
  (패널 밖에 붙으므로), 휴대폰(≤640px·`pointer:coarse`)에서 입력칸 16px·44px.
- 검증: `tests/remote-history-groups.test.ts`(날짜 경계·묶음 순서·검색 규칙·전체 목록 라벨 유지·문구·읽기 없음), `tests/remote-workroom-history-layout.e2e.mjs`
  (Chromium·WebKit, 390/428/가로 926: 묶음 순서와 행의 자리, 검색어로 좁히기·빈 결과 문구·지우면 4행 복원, 그동안 Mac 읽기 0, 입력칸 16px·44px,
  문서 폭). 기존 `tests/remote-workroom-history-confirm.e2e.mjs`·`tests/remote-workroom-restart.e2e.mjs`·`tests/remote-fleet-waiting.e2e.mjs`(chromium)도
  다시 통과했다.

## 업데이트 뒤 작업 세션 이어 열기 (w14, 2026-10-16)

앱을 설치하면 사이드카가 끝나고 실행 중이던 워크룸 CLI도 모두 끝난다. 예전에는 그 세션들이 「종료됨」과 「재시작 전」으로
무작위로 갈리고 일부는 「이어 열 수 없음」이었다. 이제 다음 부팅이 **사람이 누를 때 한 번** 다시 연다. 정본: 저장 `src/workroomConversationJournal.ts`
(부팅·안내·확인 기록)·판정 `src/workroomConversationService.ts`(`availability`·`restart.list`)·Codex 근거 `src/workroomRestartBinding.ts`·
일괄 실행 `src/workroomRestartBatch.ts`·화면 `src/WorkroomRestartBanner.tsx`+`src/workroomRestartText.ts`.

- ⚠️ **우리 종료가 일으킨 종료는 대화의 끝이 아니다**(R1). `shutdown()`이 SIGTERM 뒤 200ms를 기다리는 동안 먼저 끝난 CLI는 종료 처리기에서
  `history.ended`를 불러 「종료됨」이 됐고, SIGKILL이 필요했던 CLI만 「재시작 전」이 됐다. 이제 `exitCause==='shutdown'`이면 종료 처리기가
  기록하지 않는다(그 세션의 대화는 shutdown이 실행 중에 이미 확인했다). 행은 `running`으로 남고 다음 부팅이 `detached`로 바꾼다.
- **종료 기록에 기대지 않는다.** 사이드카는 종료 코드 없이 끝나는 길이 많다(24초 한도의 `process.exit`, 27초 네이티브 SIGKILL, Windows의 모든 종료,
  크래시·전원). `started()`가 이미 `running` 행을 남기므로 다음 부팅이 그것에서 목록을 만든다. 부팅마다 `workroom_boots` 한 행(pid·build·열린 때·
  마지막 신호·닫힌 때)을 남기고, 닫히지 않았고 pid가 답하고 마지막 신호가 150초 안인 부팅은 **살아 있는 것**으로 본다 — 같은 데이터 폴더의 두 번째
  사이드카(`bun api-server.ts`)의 실행 중 세션을 떼어 내지 않는다(R7). 신호는 `started()`와 세션이 도는 동안 60초 틱이 남긴다. 판정은 열 때와
  `restart.list`마다 다시 한다. 「다른 부팅 실행 행 24개 초과면 저장소 전체를 못 연다」던 throw는 없어졌다(한 번에 512행씩).
- **곁 표만 더했다** — `workroom_boots`·`workroom_restart_offers`·`workroom_session_facts`(권한 우회 여부)·`workroom_binding_checks`(부정 결과 캐시)·
  `workroom_session_inputs`(세션이 입력을 받은 적이 있는가), 모두 `CREATE TABLE IF NOT EXISTS`. `workroom_meta` 버전도 대화 본문 키도 바꾸지 않았다(`#decode`가 모르는 키를 거절한다 — 옛 앱이 롤백 뒤 그대로 연다).
- **안내 = 재시작 한 번**: 죽은 부팅에서 떼어 낸 행 중 보관·제한(CS 대직)이 아니고 마지막 신호가 72시간 안인 것으로 `open` 안내 하나를 만든다(최대 64행).
  더 새 재시작은 열린 안내를 `superseded`로 바꾸며 아직 `detached`인 행을 넘겨받는다(연달아 두 번 설치해도 잃지 않는다), 72시간 지나면 `expired`.
  「닫기」(`restart.dismiss`, 요청 ID로 멱등, 모든 창·휴대폰이 공유)와, 할 일이 남지 않았고 그중 하나라도 다시 열린 첫 `restart.list`(`done`) 뒤에는
  **다시 나오지 않는다.** 처음부터 아무것도 열 수 없는 안내(Hermes·agy·저장된 대화 없음)는 이유와 함께 한 번 남아 사람이 닫을 때까지 보인다 — 조용히 끝나면
  사용자는 그 세션들이 왜 사라졌는지 몰랐다(리뷰 18). 대체된(`superseded`) 안내를 닫으면 그 안내의 행을 새 안내에서도 뺀다(리뷰 9 — 예전엔 닫은 행이 돌아왔다).
  행은 무슨 일이 있어도 「저장된 대화」에 남는다. 제목은 이전 부팅의 build가 다를 때만 「업데이트 전…」이고 아니면 「앱을 다시 열기 전…」(크래시는 업데이트가 아니다).
- **판정은 한 함수다**(`availability`, 닫힌 목록 `WORKROOM_RESTART_AVAILABILITY`): ready · check · in-flight · pending · running · open-elsewhere ·
  unsupported(Hermes·agy) · unsaved(첫 요청 전에 끝남) · ambiguous · legacy · project-changed · account-changed · unprepared(프로젝트·CLI 계정을 준비하지
  못함 — 리뷰 12). 버튼의 N은 ready+check다. ⚠️ **`ready`는 이 Mac이 지금 확인했을 때만이다**(리뷰 4): 저장된 대화 + 프로젝트·계정 지문을 확인한 답을
  프로세스 메모리에 120초 두고(`#probed`), 그 밖의 행은 verified여도 `check`다 — 토큰 갱신으로 `auth.json`이 바뀐 행이 「이어 열 수 있음」으로 세어졌다.
  휴대폰 기록의 `resumable`도 이 답을 쓴다(R3 — 예전엔 `binding==='verified'`만 봐서, Mac은 여는 Claude 대화를 휴대폰은 「이어 열 수 없음」이라 했다).
  `restart.list`는 확인 안 된 행을 한 번에 8개까지 실제로 확인한다(계정 준비 + 전사/rollout 읽기) — 확인되면 그 자리에서 `verified`로 묶고,
  아니면 그 revision에 대해 부정 결과를 캐시한다. 휴대폰 「대화 기록」 한 쪽도 8개까지 확인하고(리뷰 5 — 행만 보고 「이어 열기」를 말하지 않는다), 리뷰가
  저장된 대화를 못 찾으면 `unsaved`를 남겨 다음 목록이 이유를 말한다. 살아 있는 리뷰가 있는 행은 확인이 묶지 않는다(리뷰 10 — 그 revision을 execute가 쓴다).
  리뷰 문구도 둘로 나눴다: 「프로젝트 폴더가 바뀜」과 「CLI 로그인 상태가 바뀜」(R6 — 지문은 그대로; D1은 사용자 결정으로 남았다). 계정 쪽 이유는
  「다시 로그인」을 권하지 않는다 — 로그인도 그 파일을 다시 써서 지문이 돌아오지 않는다(리뷰 6). Mac 저장 목록은 `list`에 `detail`을 붙여 이유 한 구절을
  받고 열 수 없는 행에는 「이어 열기」를 그리지 않는다(옛 사이드카가 거절하면 한 번 묻고 그 뒤로는 그냥 묻는다).
- **Codex 스레드 id가 없는 행**(R2): 그 폴더·그 수명(시작−10초 ~ 종료 또는 부팅 마지막 신호+60초, +10초, 그 부팅 뒤 처음 열린 부팅을 넘지 않음)의 대화형
  CLI rollout이 **정확히 하나**이고 다른 행이 이미 쓰지 않고 사용자 턴이 있을 때만 묶는다(`bindDerived`, revision CAS). ⚠️ **판정은 함께 한다**(리뷰 3):
  스레드를 모르는 같은 프로젝트·계정의 다른 Codex 행이 그 rollout이 시작될 때 살아 있었으면 둘 다 `ambiguous`다 — 한 행씩 세던 동안 새 행(아무 말도 안 함)이
  먼저 확인돼 옛 행의 rollout을 가져가고 진짜 주인은 「첫 요청 전에 끝남」이 됐다. 입력을 받은 적이 없는 세션(`workroom_session_inputs`, 시작 때 + 첫 입력 때
  기록)은 rollout을 쓸 수 없으므로 `unsaved`이고 경쟁하지 않는다; 기록이 없는 옛 행은 경쟁한다. 0개는 unsaved, 2개 이상은 ambiguous, 상한을 모르는 옛 부팅은
  legacy — 추측하지 않는다. rollout 첫 줄만 16KiB씩, 한 번에 8MiB까지 읽는다. 리뷰도 같은 판정을 하고 바뀐 revision을 돌려준다(Mac 저장 목록은 실행 때
  **리뷰의 revision**을 쓴다). ⚠️ **실행 중인 Codex는 스레드 잠금만이 근거다**(리뷰 2): `resolveCodex`는 lsof가 있는 플랫폼에서 잠금을 못 찾으면 null이다
  (아직 말하지 않았다 — 폴더·시간 창 일치는 옆 워크룸의 rollout을 가져갔다; Windows만 그 일치를 쓴다). 그래서 60초 틱(입력이 있었던 세션 최대 4개)·shutdown
  확인은 말한 세션만 묶고, 끝난 Codex 세션의 종료 확인은 창 일치로 묶지 않는다 — 위의 함께 하는 판정이 나중에 맡는다.
- **결과를 모르는 이어 열기**(R4): 부팅이 바뀌면 `prepared`였던 이어 열기는 `unknown`이 되고 그 대화를 영영 잠갔다. 이제 사람이 작업 세션 목록에서
  열려 있지 않음을 확인하고 「확인했음」을 누르면(`resume.settle` — 경고문, 500ms 이중 클릭 방지, `unknown`일 때만, 이 부팅의 `prepared`면 거절, 요청 ID로 멱등)
  잠금이 풀린다. 영수증은 중복 방지 기록으로 남는다. 리뷰가 그 상태에 `WORKROOM_RESUME_UNSETTLED_REASON`을 돌려주면 Mac 저장 목록도 같은 버튼을 보인다.
- **정확히 한 번은 기존 길 그대로다.** 「N개 이어 열기」 → 확인(「권한 우회 없음」, 500ms 안의 누름 무시) → 행마다 review → (기기 웹뷰에 영수증 보관) → execute.
  앱 창을 닫았다 다시 열거나 팝아웃을 바꿔도 대화 목록에서 원래 요청을 조회한다. 저장소·대화·요청 ID만 요청별 키에 남겨 두 창의 쓰기가
  서로 덮어쓰지 않게 한다. 업그레이드 뒤 아직 열려 있는 구버전 창에 남은 영수증은 검증해 옮긴다. 같은 앱의 웹뷰 데이터와 원래 대화 저장소가 필요하다.
  두 창이 동시에 눌러도 두 번째 예약이 CAS로 실패한다. 응답을 잃으면 그 행에서 멈추고 다시 보내지 않는다(「결과 확인」). 일괄(행 둘 이상)은 창을 저절로 열지 않는다.
  **한 행만 골라 열리면 그 세션으로 간다**(데스크 리뷰 3921 ⑥b, 2026-12-07 — 예전에는 「작업 세션 목록에서 여세요」라 행을 손으로 한 번 더 눌러야 했다).
  「1개 이어 열기」나 행의 「이어 열기」로 고른 한 행이 세션 id와 함께 열렸을 때만(`onResumed(opened, one)`): 메인 창의 대화 세션은 팔레트 요청과 같은
  `requestWorkroomSessionOpen` → `openSession`(그 기기 다시 읽기·소유자 확인·쓰던 초안 보존·워크룸 창 하나를 앞으로 가져와 선택), 팝아웃은 다른 곳에서 연
  세션처럼 `select`(이 Mac 탭, `keepDraft`). 요약은 「「이름」 대화를 다시 열었습니다 — 그 세션으로 이동합니다」. 결과를 모르는 행은 그대로 「결과 확인」이고
  아무것도 다시 보내지 않는다. 휴대폰 배너는 원래 행의 「이어 열기」에서만 골랐다(`RemoteWorkroomRestartBanner`, 바꾸지 않음).
  ⚠️ **한 번은 행이 아니라 프로바이더 대화마다다**(리뷰 1): 두 행이 한 대화를 가리킬 수 있다(세션 안의 Codex `/resume`). `prepareResume`이 같은 트랜잭션에서
  같은 대화를 가진 다른 행이 실행 중이거나 이어 열기가 `prepared`/`unknown`이면 거절하고(`WORKROOM_PROVIDER_BUSY`), 그 행은 `open-elsewhere`다.
  행의 「이어 열기」도 일괄처럼 확인을 거친다(리뷰 16). 확인 블록과 그것이 대신한 버튼은 다른 요소라(key) 「취소」 위의 Enter·Enter가 「닫기」를 누르지 않고,
  초점은 확인 문장으로 갔다가 무장한 버튼으로 돌아온다(리뷰 11·15). 제목은 모든 세션 수, 버튼은 열 수 있는 수다(리뷰 17). 같은 프로젝트·AI 행은 이름 아래
  「10월 16일 14:04 시작」으로 갈리고 확인·요약은 이름에 시각을 붙인다(`restartRowLabeler`, 리뷰 14).
- **할 일이 없으면 한 줄이다**(데스크 리뷰 3921 ⑥b, 2026-12-07). 목록이 저절로 펼쳐지는 것은 지금 열 수 있는 행이 없고 **사람이 아직 할 일이 남은 행**
  (`in-flight` 기다림, `pending`의 「결과 확인」·「확인했음」)이 있을 때뿐이다(`restartOfferNeedsList`) — 그것도 안내(`offerId`)마다 한 번이라, 접은 목록을
  창 복귀(포커스)가 다시 펼치지 않는다. 예전에는 열 수 있는 행이 없으면 늘 펼쳐서, `unsupported`·`unsaved`뿐인 안내가 터미널 위에 목록을 통째로 그렸다.
  접힌 배너의 문장은 그대로 「…목록에서 이유를 확인하세요」(리뷰 18 — 이유는 「목록」 한 번 뒤에 있다).
- **권한 우회로 다시 열지 않는다** — 기록 재개 경로가 원래 거절한다. 그렇게 열었던 세션은 「승인 없이 실행 (권한 우회)이었음 · 우회 없이 열림」.
- 와이어: 같은 경로(`workroom-history-v1`)에 새 동작만(`restart.list`·`restart.dismiss`·`resume.settle`), 기존 결과에 새 키 없음. 옛 사이드카는 400 →
  배너가 아무것도 그리지 않는다. Rust는 바뀌지 않았다. macOS 밖에서는 `restart.list`가 null이다(리뷰가 거절하는 버튼을 보이지 않는다).
- 자리: 메인 창은 「대화 세션」의 이 기기 칸, 실행 목록 바로 위 — 「시간순」 보기에서는 그 보기 맨 위(기기 칸 밖, 이 기기 행이 보이는 필터일 때만;
  2026-12-06 리뷰 B-1: 예전에는 「시간순」에서 배너가 아예 없었다). 팝아웃은 `AiTerminalPanel`의 `restartBanner` 칸 — Mac에서는 세션을 보지 않을 때
  맨 위(첫 화면), **세션을 볼 때는 레일 맨 아래**(레일 폭 880px 미만 창에서는 터미널 **뒤**) — 터미널 위에는 두지 않는다(데스크 리뷰 3921 ⑥b: 1120×780 창에서
  배너가 높이의 1/4~1/3을 먹어 터미널이 6~7줄이었다). 휴대폰 목록(`sessionFullscreen`)에서는 세션 행 **뒤**(첫 행 위치를 지킨다; 세션이 없으면 빈 목록 안내 자리).
  ⚠️ **React 트리에서 자리는 하나다** — 실행 세션 수로 자리를 바꾸면, 일괄 이어 열기 도중 첫 세션이 뜨는 순간 배너가 다시 마운트되며 진행 상태를 잃었다.
  Mac은 그래서 배너를 포털 노드(`restartHost`) 하나에 그리고, 그 DOM 노드만 세 앵커(`data-restart-slot` inline·rail·after, `display:contents`) 사이로
  옮긴다(레이아웃 이펙트). 창 폭이 레일 경계를 넘어도 같은 요소·같은 상태다(e2e가 펼친 목록·표식으로 확인).
  다른 기기 패널에는 넘기지 않는다. 저장 목록의 상태 글자는 「앱 재시작으로 끊김」(휴대폰 「대화 기록」도 같다).
- 검증: `tests/workroom-restart-offer.test.ts`(안내 생성·한 번·닫기·넘겨받기·만료·보관·30행·살아 있는 부팅·150초·Codex 정확히 하나/여럿/다른 행 것/
  +70초 밖/사용자 턴 없음/legacy·settle·동시 두 일괄=행마다 한 번·응답 유실 뒤 실행 없음·휴대폰 R3·macOS 밖), `tests/workroom-restart-shutdown.test.ts`
  (실제 터미널 서비스: shutdown이 끝낸 세션이 `detached`+verified로 돌아옴 — 수정 전 「ended」, 틱이 입력 뒤 확인, 권한 우회 세션이 우회 없이 열림),
  `tests/workroom-restart-text.test.ts`, `bun tests/workroom-restart-banner.e2e.mjs`(격리 Vite + 합성 호스트: 제목·N·500ms·행마다 review→execute 한 번·
  창 없음·닫기 한 번·「확인했음」·옛 사이드카 무표시·팝아웃 자리·저장 목록 settle). ⚠️ 실제 앱 설치·실제 CLI로는 아직 확인하지 않았다.

### 휴대폰 — `workroom-restart-v1` (Build B)

휴대폰 포털 워크룸(이 Mac의 패널만, 커뮤니티 기기 패널에는 없다)도 같은 안내를 보인다. 정본: 와이어 `src/workroomHistoryRemoteProtocol.ts`·Mac
`src/workroomHistoryRemoteHost.ts`·클라이언트 `src/remoteWorkroomRestartClient.ts`·화면 `src/RemoteWorkroomRestartBanner.tsx`.

- **기존 기록 채널에 동작 둘**: `history.restart`(`history.read`, 요청 `{}`)·`history.restart.dismiss`(`history.resume`, `{offerId, expectedRevision,
  dismissRequestId}` — 호스트 id는 이어 열기처럼 `rh_`+sha256(owner, id)라 연결(페어링)마다 네임스페이스가 갈리고 멱등). `history.list`는 `detail:true`를
  받으면 행마다 `why`(닫힌 코드, 열 수 있으면 null)를 싣는다 — 옛 휴대폰은 묻지 않으므로 7키 그대로다. 커뮤니티 제어·기기 전달은 둘 다 거절한다.
- ⚠️ **기능 이름은 확장 답에만**(`protocol.capabilities.extended`, `workroom-history-v1` 바로 뒤, 16칸 중 12칸 — w13의 `workroom-attach-v1`이 맨 끝에 붙어 합친 트리는 13칸(`remoteControlHostSupportedFeatures`), tasks-v1이 켜지면 14칸). 레거시 8개 답에서 둘 다 거른다(합친 트리의 레거시 8개는 origin/main과 같음 — `tests/remote-control-core.test.ts`의 「merge w13+w14」). **옛 Mac의 요청
  정규화기는 두 동작과 `detail`을 거절한다** — 그래서 휴대폰은 그 기능을 광고한 Mac에만 보내고, 릴레이 컨트롤러도 기능이 없으면 보내기 전에 「Mac 앱 업데이트
  필요」로 막는다(`tests/fixtures/workroom-history-remote-request-v1.ts`가 옛 정규화기 사본이다). LAN 서버는 광고하지 않는다.
- **행은 휴대폰의 control id로만 나간다**(`project`) — 게이트웨이가 호스트 전용 `controlIds`(runtime → control, 그 기기가 쓸 수 있는 것만)를 넘기고, 거기 없는
  프로젝트의 행은 빠진다(`complete:false`). runtime id·세션 id·경로·프로바이더 id·계정 이름은 싣지 않는다. 응답은 7,000바이트에서 끝에서부터 잘린다(`more`).
  가용성 목록은 Mac 것에 둘을 더한 닫힌 목록이다: 열 수 있었을 행이 이어 열기 권한이 없으면 `grant`, 다른 CLI 계정이고 계정 선택 권한이 없으면 `account`.
  휴대폰 목록은 Mac 목록을 import하지 않고 적어 둔다 — Mac이 값을 더하면 Mac이 대응시켜야지 옛 휴대폰이 답 전체를 거절하게 두면 안 된다(타입 검사가 포함을 지킨다).
- **묻는 프로젝트는 통로일 뿐이다** — 두 동작에 한해 게이트웨이는 요청의 control id가 그 연결이 받은 것인지만 보고, 그 프로젝트의 이용 허락은 요구하지 않는다
  (안내는 그 기기가 쓸 수 있는 **모든** 프로젝트에 관한 것이다). 그렇지 않으면 첫 프로젝트를 허락받지 않은 휴대폰은 배너를 영영 못 봤다. 행은 여전히 Mac이 grant로 자른다.
- **닫기는 모든 행을 보는 휴대폰만** — 안내는 Mac과 모든 창·휴대폰이 공유하므로, 일부 행을 못 보는 휴대폰의 닫기는 Mac이 거절한다(`REMOTE_RESTART_PARTIAL_DISMISS`).
  그 휴대폰은 「이 휴대폰에서 숨기기」(localStorage `agentstoz.remote.workroom-restart.hidden.v1`, Mac·안내별, try/catch)만 준다. 이어 열기 권한이 없어도 그렇다.
  ⚠️ **닫을 수 있는지는 Mac이 말한다**(`closable` = 이어 열기 권한 && 모든 행을 봄, 리뷰 7) — 휴대폰이 `grant` 행으로 추측하던 동안 `pending`뿐인 안내에서
  읽기 전용 휴대폰에 「닫기」가 보였다. 대체된 안내의 닫기는 그 행들을 새 안내에서 빼고(모든 행을 볼 때만), 이미 닫힌·끝난 안내는 아무것도 닫지 않고 지금 안내로 답한다.
- **읽기 권한이 없는 휴대폰도 조용하지 않다**(리뷰 13): 게이트웨이는 `history.restart`만 `history.read` 없이 받아 호스트에 `canRead:false`로 묻고, 호스트는
  그 기기 프로젝트의 세션 **수만**(`unlisted`, 행·제목 없음) 답한다. 배너는 「업데이트 전 작업 세션 N개 · 보기」 + 어떤 권한이 필요한지 한 문장 + 숨기기다.
  다른 기록 동작은 여전히 읽기 권한이 있어야 한다. `RemoteRestartOffer`의 키는 `closable`·`unlisted`, 행은 `createdAt`이 더해졌다(이 기능은 아직 배포 전이다).
- **「N개 이어 열기」 = 행마다 `resumeRemoteHistory`** — 보내기 전에 휴대폰에 요청을 기록하고, 한 번에 하나씩, 그 행의 프로젝트(`project`)로 보낸다. 결과를 모르면
  (응답 유실·unknown·unproven) 거기서 멈추고 다시 보내지 않는다(그 행은 「결과 확인」). 휴대폰이 아직 정리하지 않은 요청이 있는 행은 「이어 열기」 대신 「결과 확인」이고
  일괄에서 빠진다. 오프라인이 되면 다음 행을 보내지 않는다. 세션 화면을 저절로 열지 않는다. 배너와 접힌 「대화 기록」은 서로의 요청 기록이 바뀌면 다시 읽는다
  (`REMOTE_HISTORY_PENDING_EVENT` — 같은 페이지의 localStorage 쓰기에는 `storage` 이벤트가 없다).
- 화면: 접히면 44px 버튼 하나·16px 글자(「업데이트 전 작업 세션 3개 · 이어 열기 ›」 — N은 목록의 모든 세션, 열 것이 없으면 「… · 보기」). 펼치면 행마다 한 구절(44px 행), 「N개 이어 열기」와
  행의 「이어 열기」는 따로 떨어진 확인 블록(「이 Mac에서 N개 대화를 다시 엽니다 · 권한 우회 없음」, 500ms 안의 누름 무시, 초점이 들어가고 「취소」가 돌려준다).
  권한이 없으면 「이어 열기 권한이 없습니다 · …허용하세요」 한 문장과 여는 버튼 없음. 묻는 때: 워크룸이 보이고 Mac이 연결됐을 때·`online`·동작 뒤 — 타이머 없음.
  「대화 기록」은 그 기능이 있는 Mac에 `detail`을 묻고 「이어 열 수 없음」 대신 이유 한 구절을 보인다. 행 하나의 「이어 열기」로 연 세션은 「대화 기록」처럼
  그 세션 화면을 열고(`selectResumedSession`, 리뷰 19), 「N개 이어 열기」 뒤에는 세션 목록만 바로 다시 읽는다(`AiTerminalPanel`의 `listRefresh`) — 저절로 열지 않는다.
  Mac에 기록이 없는 요청은 「이 요청으로는 대화가 열리지 않았습니다」라고 요청에 대해서만 말한다 — 같은 대화를 Mac이 직접 열었을 수 있다(리뷰 8).
- 검증: `tests/workroom-restart-remote.test.ts`(와이어 엄격성·행 키 허용 목록·grant 밖 행 제외·control id·7,000바이트·grant/account·닫기 권한·일부만 보는 휴대폰
  거절·멱등·소유자 네임스페이스·`detail`·옛 정규화기 거절·게이트웨이 통로·실제 호스트로 행마다 한 번), `tests/remote-workroom-restart-client.test.ts`(일괄:
  보내기 전 기록·첫 unknown에서 멈춤·응답 유실·오프라인·화면 상태·실제 E2EE 릴레이로 확장 답에만 광고·기능 없는 Mac에는 안 보냄), `tests/remote-control-core.test.ts`
  (레거시 8개 그대로), 포털 빌드 + `bun tests/remote-workroom-restart.e2e.mjs <dir> [shots]`(WebKit·Chromium, 390×844·375×667·926×428·844×390: 첫 실행 행 상자가
  배너 유무로 같음·44px·16px·가로 스크롤 없음·두 번 탭 무전송·확인 버튼이 손가락 아래 아님·행마다 review→execute 한 번·Hermes 행 안 보냄·권한 없음 문장·숨기기가
  새로고침 뒤에도 유지·닫기 한 번·기록의 이유 구절 — 변경 전 포털 빌드에서 실패). ⚠️ 실기 iPhone·실제 Mac 앱으로는 아직 확인하지 않았다.
- 리뷰(2026-10-16) 회귀: `tests/workroom-restart-review.test.ts`(16건 — 한 대화 두 행·잠금 없는 실행 중 Codex·끝난 Codex·함께 하는 판정·입력 기록 없음·바뀐 계정
  지문·휴대폰 목록 확인·unprepared·Hermes만의 안내·대체된 안내 닫기·리뷰 뒤 목록·closable·읽기 권한 없는 수·시작 시각·기록 없는 요청 문구; 모두 수정 전 코드에서
  실패), `tests/ai-terminal-resume.test.ts`(잠금 없는 실행 중 Codex — POSIX null, Windows rollout), `tests/remote-workroom-restart-client.test.ts`(화면: closable·
  읽기 권한 없음·이름과 시작 시각), Mac e2e 6–8단계(키보드·행 확인·쌍둥이 행·저장 목록 이유·옛 사이드카·닫기 뒤 지금 안내), 휴대폰 e2e(읽기 권한 없음·행 하나 열기·
  일괄 뒤 바로 목록). ⚠️ 리뷰 6의 「같은 계정으로 다시 로그인하면 열린다」는 이루지 않았다 — 계정 지문을 느슨하게 할지(D1)는 사용자 결정이다.

## 데스크톱 워크룸 턴 기록 (mission 6, 2026-12-01)

지난 대화가 터미널 출력뿐이라 「무엇을 언제 시켰고, 얼마나 걸렸고, 어떻게 끝났는지」를 한눈에 볼 수 없었다(Paseo는 턴별 타임라인을 보인다).
이제 **데스크톱 워크룸**의 세션과 저장된 대화가 턴 목록을 보인다. 정본: 모델 `src/workroomTurnModel.ts`(순수 — 턴 만들기·시간 표기·화면 찾기),
기록 `src/workroomTurnLog.ts`, 화면 `src/WorkroomTurnTimeline.tsx`(+`.css`), 저장된 대화에서 건너뛰기 `src/workroomTurnJump.ts`.
⚠️ 파일 이름이 대소문자만 다르면(`workroomTurnTimeline.ts` ↔ `WorkroomTurnTimeline.tsx`) macOS에서 tsc가 같은 파일로 본다 — 그래서 모델은 `…Model.ts`다.

- **새로 재는 것은 없다 — 이미 받는 것을 버리지 않을 뿐이다.** ① 활동 상태 전환(working·needs-answer·turn-finished·exited, `turn`·`since`·종료 코드·원인)은
  창마다 하나뿐인 기존 활동 long-poll(`useWorkroomActivity`)의 `onPage`가 그대로 적는다 — 새 요청·새 폴링 없음. ② 요청 첫 줄은 작성칸이 요청을 넘길 때
  `noteWorkroomRequest`와 같은 자리에서 `recordWorkroomTurnRequest`가 적는다. 둘 다 **이 기기의 localStorage**(`agentstoz-workroom-turn-log`, 세션 48개·
  전환 160개·요청 60개 상한)이고 어디로도 보내지 않으며 휴대폰 DTO·세션 요약에 싣지 않는다. `onPage`는 이제 `publish` **전에** 불린다(읽는 쪽이 방금 적은 것을 본다).
- **턴 = 정확한(`exact`) working 전환 하나.** 화면만 본 working(조용한 뒤 출력·답한 질문)은 열린 턴을 이어 갈 뿐 새 턴이 아니다. 결과: turn-finished → 완료
  (화면이 조용해진 추정 끝이면 걸린 시간 앞에 「약」), needs-answer → 답 필요(열린 채), exited → 종료 코드가 0이 아닌 `exit`면 오류, 그 밖(닫기·다시 시작·앱 종료·0)은 중단됨.
  ⚠️ **추정 끝은 닫힌 끝이 아니다**(수정 단계 리뷰): 호스트는 화면이 3초 조용하면 완료로 보고(`WORKROOM_TURN_FINISHED_QUIET_MS`) 출력이 다시 나오면 working(화면)으로,
  나중에 CLI 기록의 정확한 끝을 보낸다. 그래서 추정 끝 뒤에 새 요청(정확한 working)이 오기 전까지는 화면 working·needs-answer가 **그 턴을 다시 연다**, 정확한
  turn-finished는 **끝을 그 시각으로 옮기고** `endExact`로 만든다. 예전에는 첫 추정 끝에서 닫아 5분 걸린 턴이 「약 20초 · 완료」로 보였다.
- **추측하지 않는다.** 끝을 못 본 턴(창이 숨어 폴링이 멈춘 사이, 새 요청이 먼저 옴)은 걸린 시간·결과가 비어 있다. 전환 없이 요청만 있으면 결과 없는 턴으로 홀로 선다.
  요청은 「앞 턴이 시작된 뒤 · 그 턴 시작 60초 전~5초 뒤」 창에서 가장 늦은 것을 그 턴이 가진다. 직접 터미널에 친 요청은 「요청 문구 기록 없음」이다.
  **바뀐 파일은 보이지 않는다** — 턴 경계의 diff를 지금 아무도 적지 않고, 새 git 폴링은 만들지 않았다. 비용·토큰도 재지 않으므로 보이지 않는다.
- **화면 위치로 건너뛰기**: 요청 첫 줄(최대 40자, 미리보기의 「…」 제외)을 xterm 스크롤백(2,000줄)에서 소프트 랩을 이어 붙여 찾고, 같은 문구가 여러 번이면
  **끝에서부터** 센다(스크롤백은 오래된 줄부터 잃는다). 찾으면 `scrollToLine`+`select`, 못 찾으면 그렇다고 말한다(가까운 곳으로 대신 가지 않는다). 전체 화면(alternate
  buffer) CLI는 되짚을 출력이 없다고 말한다.
  ⚠️ **위치는 문자가 아니라 셀이다**(수정 단계 리뷰): 한글 같은 전각 문자는 문자 1개·셀 2개라 `translateToString`의 문자 위치를 열·길이로 쓰면 한국어 요청이
  앞부분만 선택됐다. 줄은 `workroomTurnScreenRow`가 `getCell(x)`의 `getWidth()`/`getChars()`로 셀 단위로 읽고(폭 0 셀은 건너뜀), 길이는 셀로 세며 랩된 줄마다
  `terminal.cols`를 더한다. 검사: 단위 테스트가 `@xterm/headless` 30열에 한글 요청을 랩시켜 선택 범위의 글자가 요청 전체와 같은지 보고, e2e는 선택 상자의 셀 수가
  요청의 셀 수(한글 2)와 같은지 본다.
- **어디서 여는가**: 세션 도구(줄 레이아웃은 「턴 기록」 버튼, 레일은 「⋯」 메뉴), ⌘K 동작 「턴 기록 보기」. 터미널 위 오른쪽 서랍이고 Escape·「닫기」로 닫는다
  (`data-workroom-local-escape` — 세션 대화상자 안에서 Escape가 대화상자를 닫지 않는다). 저장된 대화의 행은 「턴 보기」로 그 대화의 **마지막 세션** 턴을 펼치고,
  그 세션의 출력이 이 Mac에 남아 있으면(실행 중·종료 출력 보기) 턴을 누르면 그 세션을 열고 읽기가 끝난 뒤 그 자리로 간다(대기 중인 건너뛰기는 하나, 20초). ⌘K의 지난 대화
  행 설명에는 「턴 N개 · 마지막 완료」가 붙는다.
- **키보드**: 목록에 Tab이 들어가면 현재 행 하나만 탭 정지(roving), ↑/↓·Home/End 이동, Enter/Space 건너뛰기, Escape 닫기. 열면 초점이 가장 최근 턴으로 간다.
- 데스크톱 전용이다 — `remote`·커뮤니티 세션(`community:`)에는 그리지 않는다. 휴대폰 기록 화면(`RemoteWorkroomHistoryPanel`)은 건드리지 않았다.
- 검증: `tests/workroom-turn-timeline.test.ts`(턴 만들기·추측 금지·끝에서 세기·기록 상한·건너뛰기 만료), `bun tests/workroom-turn-timeline.e2e.mjs`(vite 9500–9519,
  1280×800 레일 서랍·키보드·건너뛰기·⌘K·저장된 대화에서 열고 건너뛰기, 스크린샷은 `WORKROOM_TURNS_EVIDENCE_DIR`).
- **검토 뒤 바뀐 규칙(2026-12-01, 단위 테스트의 「turn timeline regressions」)** — 위 설명과 다르면 이쪽이 현행이다.
  - 요청 연결: 턴은 **시작 시각 이전에 적힌 가장 늦은 요청**을 가진다(앞 턴 시작 뒤·최대 60초 전). 그런 요청이 없을 때만 시작 뒤 5초 안의 기록을 갖되,
    다음 턴보다 이 턴에 더 가까운 것만이다. 예전의 「시작 5초 뒤까지 중 가장 늦은 것」은 2초 간격의 두 요청을 서로 바꿔 붙였다.
  - **질문에 대한 답은 요청이 아니다.** 세션이 needs-answer일 때 작성칸으로 보낸 줄(코드·토큰일 수 있다)은 **저장하지 않고**(`answering`), 모델도 행으로 세지 않는다.
  - **보관 기간 14일**(`WORKROOM_TURN_LOG_MAX_AGE_MS`·`WORKROOM_REQUEST_PREVIEW_MAX_AGE_MS`): 읽거나 쓸 때 그보다 오래된 것을 지운다. 지우기 버튼·동의 화면은 없다 — **소유자 결정(2026-12-05, M5 Q2·Q3)**: 기록은 기본으로 켜고 동의·지우기 화면은 두지 않으며, 이 평문 localStorage 기록도 그대로 둔다(옮기거나 지우지 않는다). Mac의 암호화 저장소(아래 M5 절)도 같은 14일이다.
  - 상한은 함께 자른다: 전환 160·요청 60 중 하나가 잘리면 그 시각보다 오래된 것은 양쪽에서 빠지고, 머리말·⌘K는 「최근 N개」라고 말한다. 시작 카드의 첫 요청도 턴 1로 적는다.
  - reset 페이지(커서가 호스트 로그 밖)는 **구멍**으로 적는다(`gaps`): 입력 개정(`turn`)이 달라진 스냅샷은 마지막으로 본 열린 턴을 끝내지 못한다(「6시간 · 완료」 방지).
  - 추정 끝이 다시 열리는 것은 그 끝에서 10분 안뿐이다(`WORKROOM_TURN_REOPEN_MS`).
  - 건너뛰기: 줄 머리(프롬프트 기호 뒤)에서 시작하는 일치가 있으면 그것만 센다(AI 답 속 되풀이 제외). 홀수 폭에서 전각 문자가 다음 줄로 밀릴 때 생기는 빈 끝 셀은 공백이 아니다(`padEnd`).
- **턴별 변경 파일 (mission 8, 2026-12-01)** — Paseo는 턴마다 바뀐 파일을 보이는데 우리 턴 행에는 없었다. 이제 끝난 턴 아래에 「파일 3개 · +12 −4」가 붙고, 누르면 파일 목록이 펼쳐진다.
  정본: 호스트 `src/workroomTurnChanges.ts`, 와이어·문구 `src/workroomTurnChangesProtocol.ts`, 기록·모델·화면은 위 세 파일.
  - **언제 재나**: 새 타이머·폴링·AI 호출이 없다. `WorkroomActivityBoard`가 전환을 로그에 적은 직후 부르는 `onTransition` 하나뿐이다 — 정확한(`exact`) working(요청이 CLI에 쓰인 뒤)에
    시작 사진, turn-finished·exited에 끝 사진. `observe`는 즉시 돌아오고 git은 그 뒤에 돈다(**보내기를 기다리게 하지 않는다**). 끝 비교는 세션 전체에서 한 번에 하나씩이다.
  - **무엇을 재나**: 세션 폴더에서 읽기 전용 git 네 번(+ 전역 무시 파일 경로 읽기 한 번 — 아래 「리뷰 보완」)(`rev-parse`·필터 확인·`diff --numstat <턴 시작 커밋>`·`ls-files --others`). `--no-optional-locks`·훅/fsmonitor/외부 diff/전역 설정 없음 —
    저장소의 index도 건드리지 않는다(테스트가 바이트·mtime으로 확인). macOS의 `/usr/bin/git` 껍데기는 부르지 않는다(CLT·Xcode·Homebrew의 실제 바이너리만).
  - **상한**: 명령 1.5초·사진 3초(넘으면 kill → `timeout`), index 32MB 초과 `huge`, 바뀐/추적 안 된 파일 500개 초과 `too-many`, 내용 필터가 설정된 저장소 `filter`, git 아님 `not-git`(행에 아무것도 안 보임),
    턴 도중 다른 브랜치로 바뀜 `switched`. 이유가 있으면 숫자 대신 「변경 파일 미확인」(툴팁에 이유). 목록 50개·세션당 턴 60개·세션 64개.
  - **숫자의 뜻(정직한 한계)**: 턴 시작 때 깨끗하던 파일은 정확하다(시작 커밋 대비 diff — 턴 안에서 커밋해도 센다, `committed`). **턴 전부터 수정 중이던 파일이 또 바뀌면** 그 턴의 줄만 가려낼 수 없어
    (내용을 저장하지 않는다) 「턴 전부터 수정 중 · 줄 수 미상」으로만 적고 합계에 「이상」을 붙인다. 시작 사진은 요청을 쓴 **직후**라 그 찰나의 변경은 「이전부터」로 읽힌다. AI가 쓴 것만이 아니라
    **폴더를 비교**하므로 턴 도중 사람이 고친 파일도 함께 센다(펼친 목록 아래에 그렇게 적는다). 추정 끝(조용한 화면)이 다시 열려 끝나면 같은 시작 사진으로 다시 세어 덮어쓰되, 모델과 같은 10분 규칙이다.
  - **어디에 남나**: 경로는 **호스트 메모리에만** 있다(디스크·세션 요약·휴대폰 DTO에 없음 — `turnChanges`는 `activity`처럼 이 Mac 화면 전용, 원격 authority·커뮤니티 owner는 거절).
    이 기기 localStorage(턴 기록)에는 **숫자만** `[시작, 파일, +, −, 플래그, 건너뜀]`으로 들어가고 14일 규칙·상한을 그대로 따른다. 그래서 앱을 다시 시작한 뒤에는 개수는 보이지만 목록은 「남아 있지 않습니다」라고 말한다.
  - **언제 묻나**: 창이 턴의 끝을 볼 때 `session:시작:끝` 키마다 한 번(`askedTurnChanges`) — 호스트가 세션을 가진 동안만. 응답은 진행 중인 비교를 최대 4초 기다린다. 목록은 칩을 누를 때 한 번 더 묻는다.
    ⚠️ 2026-12-05 전까지 이 문장은 사실과 달랐다 — 서랍만 `useWorkroomTurns(…, turnsAvailable&&turnsOpen)`로 물어서 **서랍이 닫힌 채 끝난 턴은 묻지 않았다.** 이제 「이번 턴 변경」 띠(아래)가
    서랍과 상관없이 같은 훅을 켜 두므로 문장 그대로 동작한다. 띠와 서랍이 같은 끝을 봐도 `askedTurnChanges` 하나를 함께 써서 호스트에는 **한 번**만 간다.
  - **창 메모리의 마지막 답 (M4, 2026-12-05)**: `loadWorkroomTurnChanges`가 받은 답을 세션별로 창 메모리에 둔다(`lastWorkroomTurnChanges`·`subscribeWorkroomTurnChanges`, 32세션, 오래 안 받은 것부터 버림).
    띠는 이것을 **읽기만** 한다 — 추가 요청 0. 실패한 묻기는 이전 답을 지우지 않는다. 경로는 여전히 메모리에만 있고 localStorage에는 숫자만 간다(테스트가 확인).
    고르는 규칙은 `src/workroomTurnEndStripModel.ts`(순수): **마지막 턴이 끝났을 때만**(진행 중·답 필요면 없음), **그 끝 이후에 잰 답만**(`at ≥ 끝`, 다시 열린 턴의 옛 집계는 아님),
    파일 0개·`not-git`은 없음, 다른 건너뜀은 `WORKROOM_TURN_CHANGE_SKIP_TEXT` 한 줄. 검증: `tests/workroom-turn-end-strip.test.ts`.
  - **「이번 턴 변경」 띠 (M4 ⑥, 2026-12-05, 코드·격리 빌드 e2e로 확인, 실기 미확인)** — `src/WorkroomTurnEndStrip.tsx`(+`.css`). 마지막 턴이 끝나면 그 턴의 파일(최대 6개, 나머지 「외 N개」 → 턴 기록 서랍)이
    **누르지 않아도 펼친 채** 나오고, 파일 하나를 누르면 바로 그 턴의 diff(`WorkroomGitDialog` turn 모드)다 — ⑥ 여정이 조작 **1**(Orca Chat UI와 같음).
    - **자리**: `part.surface` **안**의 덮개(`position:absolute`, 오른쪽 위, 서랍과 같은 폭). ⚠️ 설계 초안은 「`WorkroomBrowserFrame` 다음 `{part.exitedHint}` 앞」이었는데, 그 자리는 terminal 레이아웃에서
      `display:contents` 프레임 안이라 띠가 `.ai-terminal-surface`의 형제가 되어 **나타날 때마다 터미널 높이를 줄이고 PTY `resize`를 보낸다**(Codex는 resize마다 CPR을 묻고 키를 최대 2초 막는다, 다른 창도 다시 그린다).
      덮개라서 크기를 바꾸지 않는다 — e2e가 나타날 때·닫을 때 `resize` 0건과 페이지 스크롤 불변을 단언한다. **아래쪽이 아니라 오른쪽 위**인 이유: 턴이 끝난 직후 맨 아래 줄에는 AI의 마지막 답과 CLI의 입력칸이 있다.
    - **묻기**: 띠가 `useWorkroomTurns(sessionId, true)`를 켠다(서랍 상태와 무관). 파일은 창 메모리의 마지막 답에서 읽는다 — 서랍과 띠가 함께 있어도 끝 하나에 `turnChanges` 1건.
    - 서랍이 열리면 띠는 그리지 않는다(같은 모서리, 훅은 계속 돈다). 「닫기」·Escape는 **그 턴만**(창 메모리 `session:시작:끝`), 다음 턴이 끝나면 다시 나온다(소유자 질문 4 — 기본안으로 진행).
    - 없을 때: 원격·커뮤니티(`turnsAvailable`), 휴대폰 전체 화면(그 레이아웃은 원격 전용), 파일 0개, 진행 중·답 필요 턴, 배포 웹. 재시작 뒤(호스트 `[]`)에는 띠가 없고 서랍의 「남아 있지 않습니다」가 그대로다.
    - **높이 상한(리뷰 보완, 2026-12-06)**: 덮개라 터미널을 줄이지 않는 대신 **가린다** — 그래서 높이를 터미널 칸(`.ai-terminal-surface`)의 몫으로 묶었다:
      `max-height:min(calc(100% - 16px), max(50%, 128px))`, 760px 이하 창은 왼쪽까지 펴고 `max(45%, 72px)`. 「외 N개」는 꼬리말이 아니라 목록의 마지막 줄이라
      목록과 함께 스크롤된다. 실측 가림 비율: 700×560 43%·640×700 44%(이전 89%·86%). 닫기는 머리줄에 있다.
    - **키보드·화면 읽기(리뷰 보완)**: 띠가 나와도 초점은 작성칸에 그대로 두고, 늘 붙어 있는 알림 영역(`workroom-turn-end-strip-live`)이 「이번 턴에서 파일 N개가
      바뀌었습니다.」를 읽힌다. ⌘K 찾기의 「이번 턴 변경 파일로 이동」(`turn-end-files`, 띠가 보일 때만)이 첫 파일로 초점을 옮긴다 — 찾기 동작은 레일
      레이아웃(팝아웃 880px 이상)에만 있어서 그보다 좁으면 「턴 기록」 버튼이 길이다. 띠 안의 Escape·「닫기」는 작성칸(터미널 직접 입력 중이면 터미널)으로 돌려준다.
    - ⚠️ **재시작 뒤 목록·diff(⑥ 변형 b)는 M4로는 FAIL**이다 — 경로는 메모리에만 둔다는 계약 그대로이고, M5 설계(`changes`는 개수만, 새 정보 종류 없음)도 경로를 저장하지 않는다.
      재시작 뒤에도 보이게 하려면 「턴별 경로·시작 커밋·끝 서명을 암호화해 디스크에 남겨도 되는가」라는 **소유자 결정**이 먼저다. 그 저장소가 생기면 띠는 `WorkroomTurnChangeSummary` 모양만 받으면 그대로 그린다.
    - 검증: `tests/workroom-turn-end-strip.e2e.mjs <dist> [chromium|webkit|both]`(격리 빌드, `REPEAT=30`이면 30회·29회 통과선) — 1280×800 레일·800×814 줄 레이아웃에서 조작 0으로 보이고 1클릭으로 diff,
      서랍을 안 열어도 끝마다 1건·타이머 없음, `resize` 0건, 서랍이 열리면 숨음, 호스트 `[]`면 없음, `turn-gone` 문구. 테스터: `check-maintainer-web.ts workroom`의 `workroom-turn-end-strip`(체크 `web-workroom`).
  - 검증: `tests/workroom-turn-changes.test.ts`(실제 git 임시 저장소 — 정확/이전 수정/되돌림/커밋/브랜치 전환/비-git/필터/재개 덮어쓰기/저장소 무변경, 가짜 git으로 시간·크기 상한, 와이어 엄격성,
    서비스의 로컬 전용 거절, 저장소에 경로가 안 들어감), e2e에 칩·목록·「타이머로 묻지 않음」·「경로가 localStorage에 없음」 단계(`WORKROOM_TURNS_PORT_FROM`으로 포트 범위 변경).
  - **리뷰 보완 (2026-12-01, 코드·테스트로 확인, 실기 미확인)** — ① 다시 열림 규칙을 모델과 똑같이 맞췄다: 조용한 화면으로 끝난 턴에 10분 안에 출력(정확하지 않은 working)이나
    질문(needs-answer)이 다시 오면 호스트도 턴을 다시 연 것으로 보고, 그 뒤의 끝은 **얼마나 뒤든** 다시 센다(예전에는 첫 끝에서 10분을 재서, 12분 이어진 턴이 「변경 없음」으로 남았다).
    10분이 지나 처음 본 전환은 그 턴의 것이 아니다. ② 조용한 화면으로 이미 끝난 턴은 **워크룸을 닫아도(exited) 다시 세지 않는다** — 그 사이 사람이 고친 파일이 그 턴에 붙던 문제. 실행 중이던 턴만 종료 때 센다.
    ③ **사람의 전역 git 무시 파일을 적용한다**: `core.excludesFile`(없으면 `$XDG_CONFIG_HOME/git/ignore`·`~/.config/git/ignore`)의 **경로만** 따로 읽어(`git config --global --includes --path --get`, 사람의 HOME·cwd `/`)
    `ls-files`에만 `-c core.excludesFile=<절대경로>`로 넘긴다. 비교 자체는 여전히 전역 설정 없이 돈다(별칭·fsmonitor 등은 적용되지 않음 — 테스트가 확인). 예전에는 전역으로 무시한 `.DS_Store`가 「새 파일」로,
    `.venv/` 같은 폴더는 500개를 넘겨 영구 「변경 파일 미확인」이 됐다. 상대 경로·읽기 실패는 추측하지 않는다. 사진마다 프로세스 하나가 늘지만 첫 명령들과 나란히 돈다.
    ④ 창의 묻기(`src/workroomTurnChangesClient.ts`): 답에 그 끝의 집계가 없으면(4초 대기를 넘긴 비교·전송 실패·다시 열리기 전의 옛 집계 `at < 끝`) **6초 뒤 한 번만** 다시 묻는다. 세 번째는 없다 — 폴링이 아니다.
  - ⚠️ 휴대폰·커뮤니티 세션에는 없다(카드 DTO에 필드를 더하지 않았다). Windows는 Git for Windows 기본 경로만 찾는다 — 실기 미확인.
  - **「무시된 파일 N개」·가운데 접힘 (데스크 리뷰 3921 ⑥a, 2026-12-07, 코드·실제 git 테스트·격리 e2e로 확인, 실기 미확인)** — 턴 목록에
    플러그인 훅의 캐시(`graft/.cache/session/…json`)가 실제 수정 옆에 세어졌고, 오른쪽→왼쪽 말줄임이 「…on/91933b87-…」만 남겨 어느 폴더인지 가렸다.
    - **언제 가르나**: 끝 사진 때가 아니라 **창이 물을 때**(`read`) 호스트가 그 턴의 `new`·`removed` 경로만 `ls-files --others --ignored --exclude-standard -z -- <경로 100개씩>`(턴당 600개 상한,
      전역 무시 파일 `-c core.excludesFile=` 그대로)으로 확인한다. 그래서 **무시 규칙이 끝 사진 뒤에 생겨도**(graft 플러그인은 `.gitignore`에 `graft/`를 따로 쓴다) 다음 묻기에서 갈린다.
      `check-ignore`는 쓰지 않는다 — 리터럴 pathspec(`GIT_LITERAL_PATHSPECS=1`)에서 「pathspec magic not supported」로 실패한다. 명령이 실패·시간 초과·넘침이면 **아무것도 표시하지 않는다**(추측 없음). 추적 중인 파일은 무시로 보지 않는다.
    - **답을 잠시 둔다**(desk-fix 리뷰, 2026-12-07): `read`는 창의 한 번 묻기만이 아니라 휴대폰 「대화」(r11)·라이브 띠(`workroom.turns.v5` latestOnly — 출력이 바뀌는 동안 1.2초마다)·
      M5 기록에도 쓰인다. 매번 물으면 폴링마다·보는 사람마다 `git config --global` 하나와 `ls-files` 최대 6개(각 1.5초)가 떴다. 이제 세션마다 답을
      `WORKROOM_TURN_CHANGE_IGNORE_KEEP_MS`(30초) 동안 두고, 그 사이에는 **같은 경로 목록**이고 각 경로가 그대로 있거나 그대로 없고, 세션 폴더와 목록 경로의 각 폴더의
      `.gitignore`·`.git/info/exclude`·전역 무시 파일의 크기·시각이 같을 때만 다시 쓴다(`lstat`뿐, git 없음). 함께 도착한 읽기는 진행 중인 하나를 나눠 쓴다. 키가 바뀌어도 30초
      안이면 전역 무시 파일 **경로**는 다시 묻지 않는다. 실패한 답은 두지 않는다. 세션 폴더 **위**의 `.gitignore`나 링크된 워크트리의 exclude 파일 변경은 30초가 지나야 보인다.
    - **와이어**: 파일 `ignored:true`, 요약 `ignored:N`(1 이상) — `files`·`added`·`deleted`에서 빼고 목록 끝으로 옮긴다. 정규화기가 표시한 행 수 = `ignored`를 확인한다. `turnChanges`는 이 Mac 화면 전용이라 휴대폰 DTO가 아니다.
      창의 턴 기록(localStorage, 숫자만)은 다음 읽기의 숫자로 덮어써진다.
    - **화면**: 턴 기록의 목록 아래 접힌 `<details>` 「무시된 파일 N개」(흐린 `--text-dim`, 「파일 N개」에 넣지 않음, 설명 한 줄). 「이번 턴 변경」 띠는 무시된 파일을 보이지 않는다.
    - **가운데 접힘**(`src/WorkroomPathText.tsx`+`.css`): 첫 폴더·사이 폴더·파일 이름 셋으로 나눠, 사이가 먼저(flex-shrink 1000, 최소 2ch라 늘 「…」가 보인다) 줄고, 그다음 파일 이름의 끝이 줄며,
      첫 폴더는 행의 40%까지 그대로 둔다. 턴 기록·변경 사항(git 리뷰)·「이번 턴 변경」 띠의 `direction:rtl` 말줄임을 모두 이것으로 바꿨다. 보이는 조각은 `::before { content:attr(data-text) }`로 **그린다** —
      글자로 두면 flex 항목마다 `innerText`·복사에 줄바꿈이 들어가고 화면 읽기용 사본과 두 번 읽혔다(e2e가 잡았다). 전체 경로는 `title`과 숨긴 글자 하나로 한 번만 있다.
    - ⚠️ **한계**: 무시 규칙이 전혀 없는 캐시(규칙을 쓰지 않는 플러그인)는 여전히 「새 파일」로 센다 — 우리가 무시 규칙을 만들지 않는다. ⑥a 당시 m2-fixture 워크트리는 정리돼 그 파일들이 무시 대상이었는지는 확인하지 못했다.
    - 검증: `tests/workroom-turn-changes.test.ts`(끝 사진 뒤에 생긴 규칙·규칙에 덮인 `removed`·추적 파일 제외·실패/시간 초과/다른 경로는 표시 없음·인자 고정·와이어 엄격성,
      반복·동시 읽기는 git 없음·무시 파일·경로 존재·시간이 바뀌면 다시 묻기·실패는 두지 않음),
      `tests/workroom-turn-ignored-files.test.tsx`, e2e `workroom-turn-end-strip`·`workroom-turn-timeline`·`workroom-git-review`(경로 글자가 정확히 한 번).
- **diff 리뷰와 git 흐름 (mission 9, 2026-12-01)** — Paseo의 핵심(턴별 diff·git)이 우리 쪽에 없었다. 이제 턴의 파일 이름을 누르면 **그 턴의 diff**가 열리고,
  턴 기록 머리의 「변경 사항」은 **세션 폴더를 HEAD·기준 브랜치와 비교**하며 그 옆에서 사람이 스테이지·해제·커밋·풀·푸시를 한다.
  정본: 와이어·문구·diff 파서 `src/workroomGitReviewProtocol.ts`, 호스트 `src/workroomGitReviewHost.ts`, 창 `src/WorkroomGitReview.tsx`(+`.css`), 묻기 `src/workroomGitReviewClient.ts`.
  ⚠️ 파일 이름: 호스트를 `workroomGitReview.ts`로 두면 macOS(대소문자 무시)에서 `WorkroomGitReview.tsx`와 충돌해 tsc가 실패한다 — 그래서 `…Host.ts`다.
  - **길**: 새 HTTP 경로를 만들지 않고 `/api/agent-runtime/terminals`의 로컬 `gitReview` 작업으로 붙였다(Tauri·웹 허용 목록이 이미 있다). `activity`·`turnChanges`처럼 **이 Mac 화면 전용** —
    원격 경로는 이 분기에 오지 않는다. **창은 폴더를 말하지 않는다** — 세션 id만 보내고 호스트가 `aiTerminalService.localSessionFolder`로 cwd를 찾는다. 휴대폰 DTO·카드는 그대로다.
  - **읽기**(AI 호출 없음): 턴 변경 파일과 같은 격리 git(옵션 잠금·훅·fsmonitor·외부 diff·textconv·전역/시스템 설정 없음, 가져오기 없음), 명령 4초·읽기 10초, 내용 필터 저장소는 `filter`로 거절.
    `turnDiff`는 턴 집계(`WorkroomTurnChanges`)가 메모리에 둔 **턴 시작 커밋**과 그 턴에 **목록에 오른 경로만** 받는다 — 지금 작업 트리를 시작 커밋과 비교하고, 턴 끝의 크기·시각 서명과 지금이 다르면
    「턴이 끝난 뒤 다시 바뀜」(`drifted`), 턴 전부터 수정 중이면 「턴 전 변경도 보임」(`carried`)이라고 말한다(내용을 저장하지 않으므로 턴만의 diff는 아니다 — 정직한 한계). 새 파일은 통째로 «추가», 턴 전 새 파일이
    지워졌으면 내용 없음. 앱을 다시 시작하면 시작 커밋이 없어 `turn-gone`.
    `status`는 porcelain v2(`--no-renames`, 추적 안 된 파일 전부, 500개 상한) + HEAD 대비 numstat, 기준 브랜치 후보(`for-each-ref` 60개, 기본값 `origin/HEAD`→origin/main→origin/master→main→master),
    선택한 기준과의 merge-base 대비 numstat(작업 트리 포함) + 추적 안 된 파일. **기준은 저장소가 목록에 준 이름만** 받는다(정규식 + 목록 일치, `--end-of-options`).
    `diff`는 HEAD(스테이지+미스테이지)·staged·unstaged·base 넷. numstat로 바이너리(`-`)를 먼저 가르고, 작업 파일 4MB 초과나 diff 출력 1.2MB 초과는 `large`(숫자만), 행은 2만 개·행당 2천 자에서 자르고 말한다.
  - **창**: `<dialog>`(showModal), 왼쪽 파일 목록·오른쪽 diff. 긴 diff는 **가상화** — 행 높이 20px 고정, 보이는 행 ± 30만 DOM에 있다(6천 행 diff에서 150 미만, e2e 확인). 문법 강조는 행마다 독립인 가벼운 토큰
    (문자열·주석·숫자·키워드, .md/.json 등은 없음, 600자 넘는 행 없음). 색은 토큰(`--ok`·`--danger`·`--accent`, 배경은 `color-mix`). Escape는 대화상자만 닫는다(키 이벤트 전파 중지 —
    턴 기록 서랍은 남는다). 760px 이하에서 목록이 위로 쌓인다. 글자칸은 휴대폰·터치에서 16px.
  - **행동(사람의 클릭만)**: stage/unstage(목록에 있는 경로 하나), commit(스테이지된 것만, 사람의 메시지·훅·신원 그대로), pull(`--ff-only` — 병합 커밋을 만들지 않는다), push(`--set-upstream origin refs/heads/B:refs/heads/B` —
    **force 없음**, 브랜치 이름에 `+`가 들어갈 수 없다). push는 창의 확인 패널을 거쳐야 하고 **요청 본문에 `confirmed:true`가 없으면 정규화기가 거절**한다.
    병합·리베이스·체리픽·되돌리기 진행 중(git 폴더의 `MERGE_HEAD`·`rebase-merge`·`rebase-apply`·`CHERRY_PICK_HEAD`·`REVERT_HEAD`)이나 충돌 파일이 있으면 **실행하지 않고** 이유를 말한다 — 작업공간 잠금을 잡은 **뒤에도 다시 확인**한다.
    모든 행동은 `withManagedWorkspaceLease`(앱의 작업공간 잠금) 안에서 돌고, 다른 작업이 잡고 있으면 `busy`(아무것도 안 함).
  - **계정·토큰**: 쓰기 git은 사람의 설정(HOME·전역 include의 자격 도우미 = 프로젝트 CLI 계정 shim)으로 돈다. 사이드카가 물려받은 `GIT_*`·`GH_TOKEN`·`GITHUB_TOKEN` 등은 **지운다**(`workroomGitWriteEnv`) —
    환경 변수로 토큰을 넣지 않는다. 프로젝트에 GitHub 계정이 묶여 있으면 앱의 Push 버튼과 같은 `pushWithConfiguredPlatformAccount`(폴더 기준)로 민다. `GIT_TERMINAL_PROMPT=0`·`GIT_EDITOR=true`라 묻는 창에 걸리지 않는다.
  - **영수증·재전송 금지**: 행동마다 창이 새 requestId를 만들고, 호스트는 id별 영수증(300개, 메모리)을 둔다 — 같은 id는 **같은 결과**(진행 중이면 그 실행을 기다림), 다른 행동에 같은 id는 오류.
    제한 시간(커밋 45초·풀/푸시 60초)을 넘기면 `unknown`이고 다시 돌리지 않는다. 창은 답을 못 받으면 「결과 미확정 · 자동으로 다시 보내지 않았습니다」와 「결과 확인」(같은 id)을 보인다.
    영수증의 `actor`는 언제나 `person` — AI가 이 행동을 부르는 길은 없다(새 AI 자율 권한을 만들지 않았다). 출력은 `projectGitText`로 토큰·경로·이메일을 가린다.
  - **시간 상한**: 웹 fetch(`terminalRequestTimeoutMs`)·Tauri 프록시(`agent_runtime_response_timeout`) 모두 commit/push/pull은 75초, 읽기는 20초.
  - 검증: `tests/workroom-git-review.test.ts`(실제 git 임시 저장소·임시 HOME — 상태/줄 수, 행·줄 번호, 새 파일·바이너리·2만 행 상한, 기준 브랜치·목록 밖 기준 거절, 턴 diff·이후 변경 표시, 비-git·필터·세션 없음,
    stage/unstage/commit 한 번만·같은 id 같은 영수증, 진행 중 병합/리베이스 거절, bare origin에 push·갈라진 원격은 git이 거절(원격 불변)·ff-only pull, 확인 없는 push 거절, 묶인 계정 경로, 잠금 busy, 시간 초과 unknown 재실행 없음,
    환경에서 토큰 제거, 창이 잃은 답을 다시 보내지 않음, 가상화 창 계산·강조), `bun tests/workroom-git-review.e2e.mjs`(vite 9810–9819, `WORKROOM_GIT_PORT_FROM`; 스크린숏 `WORKROOM_GIT_EVIDENCE_DIR`).
  - **작은 단추는 한 줄 (2026-12-12, 진단 C33)**: 긴 파일 이름 옆의 [스테이지]가 「스/테/이/지」로 세로로 쪼개졌다 — `.workroom-git-mini`에 `flex:none; white-space:nowrap`.
    줄어드는 것은 이름 쪽(`WorkroomPathText`가 가운데를 접는다)이다. e2e는 이 경우를 1280·720 폭에서 보고, 그 e2e를 `web-workroom`(`scripts/check-maintainer-web.ts`의 workroom 묶음)이 이제 돌린다(그 전에는 어느 검사도 돌리지 않았다).
  - ⚠️ 실제 앱·실제 GitHub 원격으로는 확인하지 않았다(합성 API 하네스 + 로컬 bare 저장소). 커밋 메시지 AI 초안은 붙이지 않았다(AI 호출 없음 원칙). 이름 바뀐 파일은 삭제+추가로 보인다(`--no-renames`).
    휴대폰·커뮤니티에는 없다.
  - **리뷰 고침 (round 9, 2026-12-01)** — 위 「영수증」·「시간 상한」 문단을 이렇게 바꿨다.
    ① **시간 초과가 실제로 끝낸다**: 예전 쓰기 실행기는 git 부모만 SIGKILL하고 `close`를 기다렸는데, `close`는 파이프를 쥔 모든 프로세스(ssh·git-remote-https·자격 도우미)가
    끝나야 와서 약속이 영영 안 풀리고 **작업공간 잠금이 앱 재시작까지 잡혔다**(실측: 부모 0.5초 kill, `close`는 60초 뒤). 이제 git을 **자기 프로세스 그룹**(POSIX `detached`)으로 띄워
    시간 초과 때 그룹 전체를 죽이고, `exit` 뒤 짧은 유예(1초)가 지나면 파이프가 남아 있어도 끝낸다(`createWorkroomGitWriteRunner`). Windows는 git만 죽인다(그룹 kill 없음 — 실기 미확인).
    ② **「결과 확인」은 읽기다**: 예전엔 행동 본문 전체(push면 옛 `confirmed:true`까지)를 같은 id로 다시 보냈고, 사이드카가 다시 시작됐거나 300개에서 밀려나 영수증이 없으면 **그대로 다시 실행**했다.
    이제 별도 `receipt` 작업(`{action:'receipt', requestId, of}` — 행동 본문 없음, 정규화기가 다른 키를 거절)이 영수증만 답하고, 없으면 `no-receipt`(다시 실행 안 함 — 저장소·원격을 직접 확인하라고 말한다).
    ③ **잠금은 실행이 끝날 때까지**: 묶인 계정 push의 60초 `Promise.race`가 잠금 안에서 `unknown`을 돌려 **push가 도는 중에 잠금을 풀었다**. 이제 `pushConfigured`를 끝까지 기다리고(그 단계들은 각자 시간 제한이 있다),
    창에 대한 답만 `WORKROOM_GIT_ANSWER_MS`(70초 — 잠금 전 읽기·잠금·git 전부 포함, 프록시 75초 안)에서 자른다: 아직 돌면 `unknown`/`running`이고 잠금은 실행이 진짜 끝날 때 풀리며, 결과 확인은 최종 영수증을 읽는다
    (결과 확인은 호스트에서 최대 15초 기다린다 — 프록시 20초 안).
    ④ 묶인 계정 push에서 git이 이미 돌았을 수 있는 오류(`receipt.state==='executing'`, `PlatformGithubPush.execute`의 catch)는 `outcomeUnknown:true`를 달아 **`failed`가 아니라 `unknown`**으로 보인다.
    git이 돌기 전의 거절(권한·원격 확인 등)만 `failed`다.
    ⑤ 잠금 뒤 재확인이 이제 **상태 전체**(충돌·스테이지·목록·분리 HEAD·origin)를 새로 읽어 같은 거절을 다시 적용하고, 실행은 그 새 상태(브랜치 이름 포함)로 한다.
    검증: `tests/workroom-git-review.test.ts`에 손자 프로세스가 stderr를 쥔 가짜 git(시간 초과 즉시 정리·손자도 죽음 / 정상 종료 후 유예), 느린 묶인 push(잠금 유지·`running`·최종 영수증),
    `no-receipt`(아무것도 실행 안 함), 잠금 사이 비워진 인덱스는 `nothing-staged`, 불확실한 push는 `unknown`. e2e는 결과 확인이 `receipt`만 보내고 pull을 다시 보내지 않음을 단언한다.
- 남은 것: ~~세션을 여러 번 이어 연 대화는 마지막 세션의 턴만 보인다~~ — **M5에서 해결(2026-12-06)**: Mac의 `turns` 연산이 대화의 모든 세그먼트를 답과 함께 준다(아래 절).
  이 절의 페이지 기록(localStorage)은 그대로라서, 창이 하나도 폴링하지 않던 동안의 전환과 이 기기 밖(다른 Mac·휴대폰)에서 보낸 요청의 문구는 **이 서랍에는** 여전히 없다.

## 지난 대화와 이전 턴 기록 — Mac에 암호화해 14일 (M5, 2026-12-06)

여정 ⑧(앱 재시작·Mac 재부팅 뒤 지난 세션과 이전 턴을 다시 보기·이어 열기). 설계 `docs/handoffs/2026-12-05-orca-paseo-parity/M5-DESIGN.md`·`M5-CRITIQUE.md`.
**소유자 결정(2026-12-05)**: 기록은 이 Mac 안에만, AES-256-GCM, 턴마다 14일. Supabase에는 아무것도 새로 가지 않는다. 휴대폰은 새 버전 액션 `history.turns.v1`(기존 E2EE 경로)로만 받는다.
Q1–Q6은 기본값: 기록 기본 켬, 동의·지우기 화면 없음(M5-7 안 함), 평문 localStorage 유지(M5-8 안 함), 휴대폰 재개 확인 유지, CLI 대화 기록 재구성 없음(M5-9 안 함), 등록 해제 때 삭제 없음(M5-10 안 함).

- **재부팅 판정(M5-1, `src/workroomConversationJournal.ts`)**: 이전 사이드카가 **OS 부팅 시각(now − `os.uptime`, 10초 반올림)보다 먼저** 열렸으면 pid와 무관하게 끝난 것이다.
  자기 pid와 같은 pid라도 다른 부팅이면 자기가 아니다. 시작 시각을 모르면 예전 150초 heartbeat 규칙. 스키마 변경·프로세스 실행 없음. 그래서 재부팅 직후 첫 화면에 배너·휴대폰 재시작 제안이 바로 뜬다.
- **로컬 `turns` 연산(M5-2)**: 기존 `/api/agent-runtime/terminals/history`의 새 operation이다(새 라우트 없음 → `src-tauri/src/lib.rs` 허용 목록 그대로).
  조립기는 하나(`src/workroomHistoryTurnsHost.ts`) — 데스크톱 64 KB, 휴대폰 7,000 B. 이번 부팅의 메모리 먼저, 그다음 저장소. 없으면 세그먼트가 `not-recorded`·`expired`·`locked`라고 말한다.
  커서는 숫자 두 개(`t\d{4}-\d{6}`)이지 id가 아니다. 페이지 크기 추정은 처음부터 가장 긴 커서(14 B)를 센다 — 그래서 어느 페이지도 예산을 넘지 않는다(검토 R3, 2026-12-06).
  ⚠️ **답 길이는 두 맞춤이 다르다.** 휴대폰 맞춤(`history.turns.v1`)만 긴 답(2,400 B)을 **실제로 있는 가장 최근 턴 하나**에 주고 나머지는 480 B다 — 가장 새 세그먼트가 비어 있거나
  기록되지 않았으면 그 아래에서 실제로 있는 가장 새 턴이 받는다(검토 R5). 이전 페이지의 첫 턴은 480 B다.
  「가장 최근」은 **커서 뒤에 턴이 하나도 없음**이다(검토 2 F2): 세그먼트 안의 커서 뒤에는 늘 턴이 있고, 경계의 커서는 그 위 세그먼트를 새것부터 다시 읽어
  턴이 하나라도 있으면 이전 페이지다 — 그래서 첫 페이지가 턴 없는 세그먼트 24개뿐이어도 다음 페이지의 진짜 최신 턴이 2,400 B를 받는다.
  그 다시 읽기는 **턴이 있는지만** 묻는다(검토 3 MR2, 소스 `held` → 없으면 저장소): 메모리 소스는 살아 있는 세션의 파일 비교를 최대 4초 기다리므로,
  예전에는 이전 페이지 하나가 그 위 세그먼트마다 4초씩 걸렸다. `held`는 이번 부팅 기록의 턴 수만 센다(파일 수·답 없이, 기다림 없음). 페이지 예산은 그대로다.
  **데스크톱 `turns`는 모든 답을 2,400 B까지** 준다(`WORKROOM_HISTORY_TURNS_DESKTOP_FIT`, latestAnswer·answer 둘 다 2400) — 문서에 맞춰 데스크톱을 줄이지 말 것(검토 R11).
- **암호화 저장소(M5-6, `src/workroomTurnStore.ts`)**: `APP_DATA_DIR/workroom-turns-v1/turns.sqlite`. 턴 하나가 행 하나, AAD가 대화·세그먼트·행 id·시작 시각에 묶는다(다른 대화로 옮긴 행은 안 열린다).
  ⚠️ 2026-12-06 검토 R4: AAD는 **대화·세션 id**·행 id·시작 시각에 묶는다 — 세그먼트 순번이 아니다. 더 이른 createdAt으로 이어 열어 순번이 밀려도 저장된 행은 그대로 열린다.
  `segment_key`는 예전부터 세션 id의 해시라 마이그레이션은 없다. 다른 세션 아래로 옮긴 행은 여전히 안 열린다.
  평문 칸은 해시 둘·순번·시각 둘·바이트 수뿐이다. 키는 기존 키 공급자(Keychain, Windows DPAPI)의 자기 이름공간 — 평문으로 쓰지도 로그에 남기지도 않는다. 키가 없거나 맞지 않는 기존 저장소는 `locked`: 새 키를 만들지 않고 쓰기를 멈추며, 정리는 계속한다.
  **만료는 행마다**, 턴의 끝 + 14일(진행 중인 턴은 마지막 쓰기 + 14일을 넘지 않음). 정리는 **키 없이** `DELETE … WHERE expires_at<=?`(열 때·매시간·읽기 전). `secure_delete=ON` + `incremental_vacuum`, 폴더는 Time Machine 제외(부팅마다 1회 확인).
  제한(USE)·일반 CLI 세션은 쓰지 않는다(싱크가 저널에 먼저 묻는다). 질문에 답한 줄(`answering`)은 저장하지 않는다. 상한 64 MB·40,000행.
  **상한은 살아 있는 바이트로 잰다**(`(page_count − freelist_count) × page_size`, 검토 R1). 넘친 만큼만 만료가 가장 이른 행부터 지우고(행마다 본문 + 320 B로 셈), **이번 쓰기의 행은 지우지 않는다**.
  예전에는 `page_count`를 써서 지운 페이지가 freelist에 남아 있는 동안 쓰기마다 10%씩 더 지웠다. 지운 게 있으면 쓰기 뒤에 `incremental_vacuum`.
  **쓰기는 저장된 것을 되돌리지 않는다**(검토 R2, `workroomTurnKeepStored`): 메모리 보기가 잘라 둔 null 요청·답·파일은 저장된 값을 덮지 않는다. 새 null 아닌 값은 이긴다.
  단 답·파일 수는 **그 턴의 끝이 저장된 끝과 같을 때만** 이어받는다(검토 2 F1): 조용한 끝 뒤 출력이 다시 나와 턴이 열리면 턴 모델이 이전 끝의 수를 일부러 지운다 —
  저장소가 그것을 되살리면 실제 끝의 수를 건너뛴 턴이 14일 동안 옛 「파일 7개」를 보였다. 잘라 내기는 끝을 옮기지 않으므로 R2의 경우는 그대로 채워진다.
  **파일 수는 그 수를 잰 시각(`at`)이 턴의 끝 이후일 때만 그 끝에 붙는다**(검토 3 MR1, `buildWorkroomTurnTimeline`): 정확한 끝의 비교는 세션 사이에 줄을 서서 몇 초 걸리고,
  저장소의 즉시 쓰기가 읽는 `read()`는 4초에 포기한다 — 그동안 남아 있던 조용한 끝의 「7」이 새 끝에 붙어 저장되면 F1 규칙(같은 끝)이 그것을 14일 동안 지켰다.
  창의 자체 기록(`src/workroomTurnLog.ts`, 브라우저 저장소)도 일곱째 칸에 `at`을 둔다(검토 4): 창은 정확한 끝마다 두 번만 묻는데, 비교가 그보다 오래 줄을 서면
  두 답 모두 조용한 끝의 「7」이었고 창의 실시간 타임라인만 그 수를 새 끝에 붙여 휴대폰·「지난 대화 보기」(수 없음)와 달랐다. 이제 같은 규칙으로 빠진다 —
  그 끝의 수를 모르면 아무 수도 보이지 않는다(틀린 수보다 낫다). 이전 빌드가 쓴 6칸 기록만 예전처럼 붙고, 같은 수가 다시 오면 `at`이 채워진다.
  읽을 때도 같은 규칙으로 이번 부팅의 메모리 행을 저장된 행으로 채운다(같은 시작 시각의 n번째끼리).
  ⚠️ 설계와 다른 점: 턴 신원은 `startedAt + dup`이고 동기화마다 세그먼트 꼬리를 다시 쓴다. 본문은 원시 이벤트가 아니라 **계산된 턴 행**이다. 만료 기준은 턴의 끝이다.
- **휴대폰(M5-3·M5-4)**: `history.turns.v1`은 세 모드 — `{}`(최근 끝난 대화 ≤8행, 키는 정확히 id·project·title·agent·state·resumable·updatedAt·revision), `{conversationId, before?}`, `{sessionId, before?}`.
  결과 `{"turns":…}` 값은 7,000 B 이하(조립기 안쪽은 6,990 B). 기존 DTO에 키를 더하지 않았고 `REMOTE_CONTROL_PROTOCOL_VERSION`도 그대로다. 게이트웨이는 history.read 권한을 요구하고 커뮤니티 경로는 거절한다.
  릴레이는 모든 모드를 읽기 전용 probe로 분류하고, 배경 요청은 sessionId 모드만이다.
  **옛 Mac**: `terminal.result ok:false`의 다섯 문장 또는 `TERMINAL_REQUEST_INVALID`를 `olderHostRefused`(`src/remoteOlderHostRefusal.ts`)가 알아보고, 패널은 그 Mac(호스트·페어링 키)을 메모리에만 기억해 다시 묻지 않으며 기존 프로젝트별 목록으로 조용히 내려간다.
  화면: 워크룸 탭의 「지난 대화」 칩(`remote-workroom-past-chip`) → 최근 목록 → 「기록 보기」(읽기 전용, `src/RemoteWorkroomHistoryTurns.tsx`) 또는 「이어 열기」 → 확인. 지난 대화에서 이어 열면 그 세션의 「대화」가 저절로 한 번 열리고 위쪽에 이전 세그먼트가 보인다(이 페이지 생애 동안 메모리에만).
  ⚠️ 2026-12-06: 390×844 재시작 e2e는 기록 패널이 「더보기」 안(숨김)에 있어서 요약 클릭이 시간 초과였다 — 이제 칩으로 연다.
- **데스크톱(M5-5)**: 넓은 레일 끝 「지난 대화」 묶음(최근 5개, 실행 중이 아니고 열려 있지 않은 것, `workroom-rail-past-row`). 행은 `role="tab"` 버튼 하나이고 ⌘1–9 번호가 없다.
  누르면 터미널 자리에 읽기 전용 보기(`src/WorkroomPastConversationView.tsx`, `workroom-past-view`)가 열리고 재개 요청은 0건이다. 보기의 「이어 열기」는 ⌘K와 같은 `resumePast`(검토 → 실행 → 상태, 보관된 요청은 다시 보내지 않고 결과만 읽음).
  목록은 레일이 보일 때·창이 다시 보일 때·세션 목록이 바뀔 때 읽는다(타이머 없음). ⌘K 빈 검색어는 「실행 중 → 지난 대화 → 동작」 순서, ⌥↩·⌥클릭은 읽기 전용 보기다.
  ⌥는 **절대 이어 열지 않는다**(검토 R9, `workroomPastChoice`): 읽기 전용 보기를 못 여는 곳(전체 화면 찾기)에서는 「⌥ 없이 고르세요」라고 말하고 아무것도 하지 않는다.
  Escape는 보기만 닫는다 — 디렉터리 워크룸 대화상자는 그대로다(검토 R6, `data-workroom-local-escape`). Escape·닫기·「현재 세션으로 돌아가기」 셋 다 같은
  `closePast`로 키보드를 돌려놓는다(검토 2 F4: 직접 입력이면 터미널, 아니면 작성칸) — 닫으며 초점이 `<body>`에 남았을 때만, 그 사이 사람이 옮긴 곳은 빼앗지 않는다. ⌘1–9·⌘K로 **이미 선택된** 세션을 골라도 보기가 닫힌다(검토 R8, `workroomChoiceOpens`).
  저장된 대화 「턴 보기」는 출력이 이 Mac에 없을 때 Mac의 기록을 그리고, 사이드카가 못 읽으면(옛 사이드카 400) 또는 출력이 아직 남아 있으면(행이 그 위치로 건너뛴다) 예전 페이지 기록을 그린다.
- **단계 수(e2e로 셈, 2026-12-06)**: 휴대폰 기록 보기 3(워크룸 → 칩 → 기록 보기)·재개 4(… → 이어 열기 → 확인). 데스크톱 기록 보기 1(레일 행)·재개 2(행 → 이어 열기), ⌘K는 2(⌘K → 행).
- **한계**: 레일과 ⌘K는 작업 세션 화면이 있을 때만 있다 — 앱을 막 다시 연 뒤 세션이 하나도 없으면 레일이 없으므로 그때는 재시작 배너나 저장된 대화가 길이다(데스크톱 1단계는 세션이 하나라도 열려 있을 때).
  **보기가 열린 동안은 입력하지 않는다**(검토 R7): 터미널 화면·작성칸·키 줄이 `inert`이고, 그 자리에 「지난 대화를 보는 동안은 입력하지 않습니다. [현재 세션으로 돌아가기]」 한 줄이 뜬다(`workroom-past-composer-note`).
  Finder 드롭은 네이티브 이벤트라 `inert`가 막지 못한다 — 보기가 덮은 동안 그 패널의 드롭은 **거절**한다(검토 2 F3, `workroomDropAction`): 경로를 입력하지도 첨부하지도
  않고, 끄는 동안 「지난 대화를 보는 동안은 여기에 놓을 수 없습니다」, 놓으면 알림 한 줄. 드롭의 주인은 그대로 워크룸이라 FolderDropZone도 받지 않는다.
  머리글(메뉴·다시 시작)은 여전히 현재 세션의 것이다. 실기(설치 앱·재부팅·휴대폰)는 확인하지 않았다 — 근거는 단위·격리 빌드 e2e뿐이다.
- **다시 연 세션의 턴 기록 서랍 (데스크 리뷰 3921 ⑥b, 2026-12-07, 코드·통합 테스트·격리 e2e로 확인, 실기 미확인)** — 앱을 끄고 다시 연 뒤 이어 연 세션의 「턴 기록」이
  「이 Mac에 기록된 턴이 없습니다」였다. 이어 열기는 **같은 대화의 새 세그먼트**(새 세션 id)라 창의 자기 기록(localStorage, 세션 id별)은 비어 있고, 이전 턴은 이미 Mac 저장소에 있었는데
  서랍이 묻지 않았다(M5 설계 :113-114의 「실행 중 세션 서랍이 지난 세그먼트를 읽는다」가 휴대폰에만 구현돼 있었다). 정본 `src/workroomEarlierTurns.ts`.
  - **묻기**: 서랍이 열릴 때마다 한 번 — `sessions.get`(살아 있는 세션 + **그 프로젝트**의 targetId: 저널이 그 세션을 그 프로젝트로 가질 때만 대화 id가 나온다) → `turns`(대화 id만, 세션 id는
    싣지 않는다 — `tests/workroom-turns-local.test.ts`가 고정). 타이머 없음. 옛 사이드카(400)·실패는 null → 묶음을 그리지 않고 아무 말도 하지 않는다. 다른 프로젝트의 대화는 이름조차 나오지 않는다.
  - **살아 있는 세그먼트 빼기**: 세그먼트 시작 = 그 세션의 `createdAt`이므로 **정확히 같은 시작**인 것 하나만 뺀다(순서가 아니다 — 시계가 뒤로 가면 살아 있는 것이 앞에 올 수 있다, M5 R4).
    정확히 하나가 아니면 null(어느 것이 지금 세션인지 추측하지 않는다).
  - **화면**: 살아 있는 목록 **위**에 「다시 열기 전 세션 · 턴 N개」 묶음(점선 상자, 따로 스크롤, 살아 있는 턴이 없으면 서랍 높이를 다 쓴다). 세그먼트마다 「이전 세션 · 시작–끝」,
    행은 요청 첫 줄·시각·걸린 시간·결과·저장된 파일 수(「파일 N개」 — 저장소에는 수만 있어 **+0 −0을 지어내지 않는다**). 행은 버튼이 아니다(다른 터미널의 출력이라 건너뛰기 없음, 그 이유 한 줄).
    `locked`·`expired`·`unsupported` 세그먼트는 이유 문장(휴대폰과 같은 `REMOTE_HISTORY_TURNS_MISSING_TEXT`), 요청이 없던 재열기는 「요청 기록이 없는 이전 세션 N개」 한 줄로 묶는다.
    살아 있는 목록이 비면 「이 세션에서 보낸 요청은 아직 없습니다. 위는 다시 열기 전 세션의 기록입니다.」 — 예전 문장은 요청을 보낸 적이 있는데도 없다고 했다.
  - 새 와이어·새 키·새 저장소 없음(기존 로컬 `turns`·`sessions.get`), 휴대폰 DTO·`AiTerminalSummary` 그대로. 창 localStorage에 이전 턴을 복사하지 않는다(e2e가 확인).
  - **MCP로 보낸 턴의 요청 문구**: `send_workroom_instruction`(과 휴대폰)이 보낸 요청은 이 창 작성칸을 지나지 않아 창의 기록에는 턴만 있고 문구가 없었다(「요청 문구 기록 없음」).
    Mac은 쓸 때 이미 문구를 기록한다(`aiTerminalService.ts`의 `#phoneTurns.request`, 턴 시작 = 활동 전이 `since` — `tests/ai-terminal-activity.test.ts`가 고정). 같은 `turns` 답의
    **살아 있는 세그먼트** 문구(`liveRequests`)를 창의 턴 중 **정확히 같은 시작**인 것에만, 창에 문구가 **없을 때만** 붙인다(`fillWorkroomTurnRequests`; 같은 시작이 둘이면 버린다).
    서랍 표시 전용 — 창 기록(localStorage)에는 쓰지 않는다. 새 저장소·새 키 없음(Mac의 기존 상한·14일 그대로). 서랍은 문구 없는 턴이 새로 생길 때만 다시 묻는다(그 수가 effect 의존성).
    검증: `tests/workroom-earlier-turns.test.ts`(시작 일치·중복 시작 제외·창 문구 유지·`laterSameRequest` 재계산), e2e 「an MCP-sent turn」(문구가 그 턴에만·이전 묶음에 섞이지 않음·저장 없음).
  - 검증: `tests/workroom-earlier-turns.test.ts`(순수·클라이언트 순서·옛 사이드카·다른 프로젝트, 실제 저널+암호화 저장소+녹화기로 **종료 → 다시 열기 → 이어 열기** 뒤 이전 3턴),
    `bun tests/workroom-turn-timeline.e2e.mjs`(다시 연 세션: 묶음 3행·읽기 전용·열 때마다 `turns` 1건·새 세션은 묶음 없음).
- 검증: `tests/workroom-history-turns-restart.test.ts`(M5-1), `tests/workroom-turns-local.test.ts`(M5-2), `tests/workroom-turn-store.test.ts`(M5-6, 파일 바이트에 평문 없음·행 교환 실패·키 없는 정리·secure_delete·Time Machine),
  `tests/workroom-history-turns-remote.test.ts`(M5-3, 7,000 B·권한·옛 Mac·분류, M5-11 테스터 범위), e2e `tests/remote-workroom-restart.e2e.mjs`(포털 번들, WebKit·Chromium), `tests/workroom-finder-actions.e2e.mjs`(레일·⌘K·⌥↩),
  `tests/workroom-footer-memory-chip.e2e.mjs`(⌘K 순서), `tests/workroom-conversation-history.e2e.mjs`(턴 보기·옛 사이드카), `tests/workroom-turn-timeline.e2e.mjs`(디렉터리 워크룸 Escape).
  `phone-workroom-history-contracts`의 `paths`는 저널·서비스·녹화기·대화 프로토콜도 지켜서 `auto --changed-only`가 이 검사를 빼지 않는다(검토 R10). 테스터: `phone-workroom-history-contracts`·`web-workroom`·`web-mobile`.

## 「시간순」 보기의 저장된 대화 — 이 Mac만, 첫 페이지는 패널과 나눠 쓴다 (#4, 2026-12-06)

대화 세션 탭의 「시간순」(`src/SessionHistoryList.tsx`, 상세는 `docs/claude/workroom.md` 같은 날짜 절)이 이 Mac의 저장된 대화를 읽는다.
- **이 Mac만** — 커뮤니티는 대화 기록 읽기를 설계상 거절한다(`REMOTE_HISTORY_COMMUNITY_REFUSAL`). 다른 기기는 실행·종료 세션만
  보이고, 목록 위 한 줄이 「다른 기기의 저장된 대화는 그 기기에서만 볼 수 있습니다」라고 말한다(소유자 결정).
- **첫 페이지 공유**: `useWorkroomConversationPages`(`WorkroomConversationPanel.tsx`)가 `list archived:false detail:true`(거절되면
  `detail` 없이)로 읽는다. 기기별 보기의 저장된 대화 패널이 범위 없는 첫 페이지를 읽으면 15초 메모리 캐시에 올리고
  (`publishWorkroomConversationFirstPage`), 「시간순」은 그것부터 쓴다 — 보기를 바꿔도 같은 페이지를 두 번 읽지 않는다(e2e가 센다).
  제목 변경 이벤트·「다시 시도」·재개 뒤에는 캐시를 버리고 다시 읽는다.
- 페이지는 보기가 처음 보일 때와 「더 보기」마다 하나씩만 — 타이머·스크롤로 읽지 않는다. 이미 읽은 페이지는 실패해도 남긴다.
- 다른 화면(명령 팔레트)이 `requestWorkroomSessionOpen({conversationId})`로 저장된 대화를 부르면 「시간순」이 열리고 그 행의
  **검토**가 열린다 — 실행은 언제나 사람의 「이어 열기」 클릭이다. 읽은 페이지에 없으면 「더 보기」로 찾으라고 안내한다.

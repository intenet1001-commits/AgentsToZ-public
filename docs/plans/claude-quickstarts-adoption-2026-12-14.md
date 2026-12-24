# Claude Quickstarts를 활용한 AgentsToZ 개선 계획

2026-12-14 조사. Anthropic 소스 기준은 `e8af19b80b483eb805b54e1559a3498a32006535`, 로컬 AgentsToZ HEAD는 `d4b9590ee`이다. 아래 측정은 현재 체크아웃에서 수행했다. 첫 적용 대상으로 헬프데스크 질문별 자료 선별을 제안한다. 이후에는 한 단말에서 요청한 작업의 타 기기 결과 회수와 브라우저 관찰 비용을 개선한다. [분석한 원본 트리](https://github.com/anthropics/claude-quickstarts/tree/e8af19b80b483eb805b54e1559a3498a32006535)

## 무엇을 가져올 수 있나

Git 추적 경로에서 대문자 `SKILL.md`는 4개다. `computer-use-best-practices`의 `first-run`은 환경 점검 → 작은 브라우저 작업 → 실행 기록 확인 과정을 제공한다. AgentsToZ의 첫 작업 성공 확인에 응용할 수 있다. `computer-use-demo`와 `copilot-kit-ag-ui`의 `verify` 두 개는 각각 컨테이너의 Streamlit 화면과 웹 채팅 데모를 실제 UI에서 확인한다. 검증 절차를 프로젝트 테스터 시나리오로 옮길 가치가 있다. `openshell-policy-advisor`는 OpenShell 내부 정책 서비스 전용이어서 해당 런타임 도입 시 검토한다. 소문자 `skill.md` 8개는 assistant-ui, chat-sdk, knowledge-wiki, linear, mcp-server-typescript, roadtrip-planner, sentry, slack 예제의 설정·운영 안내다. 일괄 설치할 이유는 없다. [첫 실행 스킬](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/computer-use-best-practices/.claude/skills/first-run/SKILL.md) · [Knowledge Wiki 설정 안내](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/managed-agents/knowledge-wiki/skill.md)

| 원본 예제 | AgentsToZ에서 쓸 부분 | 결정 근거 |
|---|---|---|
| Customer Support Agent | 질문에 관련된 문서와 출처를 골라 응답에 공급 | P1. 현재 서비스의 고정 안내문에서 입력 크기를 직접 줄일 수 있다. 예제의 외부 검색 인프라와 디버그 로그는 이식 대상에서 제외한다. |
| Knowledge Wiki | 출처·기준 시점 추적, 기존 방식과 질의 비용 비교 | P1에서는 배포 가이드 ID와 소스 버전만 사용한다. 프로젝트 기억 전체의 사전 요약은 갱신 비용, 정정 반영, 손익분기 질의 수를 별도로 확인한 뒤 결정한다. |
| Daily Brief, MCP Server TypeScript | 소스별 마지막 조회 위치, 중복 억제, 읽기 실패 표시, 종료 상태까지 대기 | P2. 기존 OPS 영수증을 이용해 한 단말에서 복수 기기의 결과를 회수한다. 장기 대기가 이미 처리되는 경로는 재사용한다. |
| Browser Toolset, Browser Use Demo | 로컬 페이지에서 모델 없이 실제 호출 경로 검증, 페이지 구조와 요소 참조 관찰 | P3. 현재 관찰·참조·탭·프레임 기능이 있으므로 기존 테스트에 관찰 크기와 재관찰 횟수를 추가한다. |
| Computer Use Best Practices, Computer Toolset, Computer Use Demo | 이미지 크기 조절, 이전 이미지 정리, 단계별 소요시간, 모델 없는 드라이버 검사, 실제 UI 검증 | P3 후속. 이미지가 비용의 주원인이고 해당 경로에서 호스트가 입력을 제어할 수 있을 때만 적용한다. VNC나 Docker 데스크톱을 추가할 필요는 낮다. |
| Autonomous Coding, PR Review Crew | 인수 조건을 남겨 세션을 재개하고, 변경 전 실패와 변경 후 성공으로 결함 수정 증명 | 기존 worktree·프로젝트 테스터에 적용한다. 재현 가능한 일반 기능 회귀에 한정해 두 리비전의 검사 결과를 연결한다. 다중 리뷰 에이전트의 비용은 별도 검증이 필요하다. |
| agents | 도구 루프·메시지 이력·MCP 연결의 최소 예제 | 기존 Workroom의 다중 제공자 세션과 복구 계약이 더 구체적이어서 교육 참고로 둔다. |
| assistant-ui, Chat SDK, CopilotKit AG-UI, Road Trip Planner | 이벤트 재생, 진행 표시, 카드 입력 | 기존 A2UI의 소유 세션과 단일 응답 규칙을 사용한다. P2에서 재연결 후 결과 표시가 부족할 때만 화면을 보강한다. |
| Slack, Linear, Sentry, Sentry Autofix | 외부 이벤트와 내부 세션 연결, 결과 회신 | 커넥터 수요가 있을 때 별도 계획으로 다룬다. OPS 내부 결과 회수 단계에서 외부 전송·자동 수정을 추가할 필요가 없다. |
| Self-hosted Sandboxes 및 하위 호스팅 예제 | 실행 환경과 세션 분리 | 기존 Mac·Windows 기기에서 실행해야 하는 워크룸과 용도가 다르다. 격리된 원격 실행을 별도 제품 요구로 확정할 때 검토한다. |
| Financial Data Analyst | 질의 결과의 대화형 시각화 | 데이터 분석 USE에는 맞지만 핵심 성능 개선과의 직접 연결이 약하다. 운영 지표가 확보된 뒤 표시 수요를 판단한다. |

예제 그룹의 설명과 구동 의존성은 [Quickstarts 목록](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/README.md)과 [Managed Agents 목록](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/managed-agents/README.md)을 기준으로 삼았다.

## P1. 헬프데스크가 필요한 안내만 읽게 한다

현재 `src/helpdeskHost.ts`는 응답 제공자 호출 직전 `src/helpdeskKnowledge.ts`의 `helpdeskPrompt`를 사용한다. 이 함수는 리뷰된 가이드 16개 전체와 모바일·화면 연결 절차, 최근 6문답까지 합친다. 실제 함수에 빈 이력과 빈 상태를 넣어 UTF-8 입력을 재면 ‘프로필’ 17,983바이트, ‘Mac 화면을 연결하고 싶어요’ 18,010바이트, ‘지난 대화를 어떻게 이어가나요?’ 18,017바이트였다. 이 값은 프롬프트 크기다. 실제 토큰 수, 캐시 적중, 응답 속도는 제공자별 측정이 필요하다. [원본 질의 처리](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/customer-support-agent/app/api/chat/route.ts)

1. 현재 함수의 결과를 대조군으로 고정한다. 16개 가이드 각각에 대표 질문·바꿔 말한 질문을 두고, 짧은 후속 질문, 여러 주제, 무관한 질문을 더한다. 각 문항에 필수 가이드 ID, 허용되는 다음 행동, 사람에게 넘겨야 할 지점을 사람이 지정한다.
2. 제목·질문·별칭과 직전 대화 주제로 가이드 후보를 로컬에서 선택한다. 모바일·화면 세부 절차는 부모 가이드와 연결한다. 낮은 확신이나 여러 주제가 겹치면 현재 전체 안내로 되돌린다. 공통 행동 제한과 인증 인계 지침은 모든 입력에 둔다. 검색용 모델 호출은 추가하지 않는다.
3. 같은 질문·상태·이력을 기존/신규 방식에 나란히 넣는다. Claude와 Codex는 별도 집계하고 같은 모델·설정으로 교차 실행한다. 가이드 선택은 오프라인 전수 확인하고 실제 응답은 동일한 평가표로 검토한다. 측정에는 가이드 ID·바이트·경과 시간·성공 여부를 쓰고 상담 원문 저장은 요구하지 않는다.
4. **제안 배포 기준**은 대표 집합 중앙 입력 바이트 40% 이상 감소, 필수 인계 항목 누락 0건, 정답 가이드 포함률 및 올바른 다음 행동 비율이 기준선 이상이다. 응답 p50/p95와 공급자가 제공하는 입력·캐시 토큰도 함께 기록한다. 실제 대기시간이 개선되지 않으면 입력 절감만 성과로 보고한다.
5. 기존 전체 안내 경로를 전환 설정으로 보존한다. 여러 제공자에서 대표 질문의 판단이 달라지면 선택 결과부터 수정한다. FAQ와 AI가 같은 공개 자료를 쓰는 구조를 유지하고 새 설치·복구 절차를 검증한 경우에만 개발 가이드를 갱신한다.

## P2. 다른 기기의 작업 결과를 요청한 단말에서 끝까지 확인한다

`src/opsRequestStore.ts`에 이미 암호화된 유한 저장소, requestId, 완료 영수증과 만료 처리가 있다. `src/opsRequestFanout.ts`, `src/testerShardFanout.ts`와 요청 화면의 기존 동작을 먼저 재현한다. 새로 도입할 후보는 대상별 읽기 실패 표시와 중단 뒤 결과 회수 위치다. 기기 하나의 연결 실패가 전체 성공처럼 보이는 사례나 실제 재조회 낭비가 재현될 때 그 경로만 수정한다. [Daily Brief 상태 관리](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/managed-agents/daily-brief/agents/daily-brief/agent.md) · [MCP 대기 도구](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/managed-agents/mcp-server-typescript/src/tools.ts)

- 한 단말에서 시작해 대상 A 완료, B 일시 오프라인, 요청 단말 재시작, B 복귀 순으로 검증한다. 기존 대상·프로젝트·요청 ID를 묶어 같은 영수증으로 회수한다. 요청 이력이 만료됐거나 결과가 불명이면 해당 상태를 표시한다.
- 지표는 작업당 결과 조회 수, 수신 완료부터 요청 단말 표시까지의 p95, 사용자 재지시 수다. 제안 통과 기준은 보존 기간 내 중복 실행·기기 오귀속·미확인 완료 표시 0건, 위 여정에서 사용자 재지시 0회다. 실제 두 번째 기기가 없으면 모의 복구와 실기기 확인 결과를 따로 기록한다.
- 기존 경로가 이미 통과하면 누락된 회귀 검사만 보강하고 P3으로 이동한다. 새 Slack 계정이나 클라우드 Managed Agent는 필요하지 않다.

## P3. 워크룸 브라우저가 한 작업에 쓰는 관찰 비용을 줄인다

`src/workroomBrowserProtocol.ts`에는 이미 관찰별 요소 참조, 프레임 요약, screenshot, receipt, request-human이 있다. `tests/workroom-browser-cdp.mjs`와 프레임·탭 검사에서 같은 로컬 페이지로 최초 읽기 → 조작 → 결과 확인을 측정한다. 정상 페이지, 긴 목록, 프레임, 탭 전환, 사람 인계를 각각 포함한다. [모델 없는 브라우저 검사](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/browser-toolset/typescript/exercise.ts) · [이미지 처리 예제](https://github.com/anthropics/claude-quickstarts/blob/e8af19b80b483eb805b54e1559a3498a32006535/computer-use-best-practices/computer_use/image.py)

- 지표는 성공 작업당 관찰 횟수·응답 바이트·스크린샷 수·완료 시간이다. 구조 관찰이 큰 경우 필요한 요소 우선 반환과 전체 관찰 복귀를 먼저 비교한다. 이미지 비중이 큰 경로만 축소 이미지의 판독률과 좌표 정확도를 평가한다.
- 제안 통과 기준은 대상 여정의 성공 작업당 관찰 바이트 중앙값 25% 감소, 성공률 기준선 이상, 오래된 참조 사용·다른 탭 조작·인계 누락 0건이다. 이미지 원본이나 상세 조작 궤적을 상시 저장할 필요는 없다.
- 도입 범위는 현재 소유한 브라우저 세션 안으로 한정한다. 계정 연결은 기존 헬프데스크 어댑터와 사람이 인증하는 경로에서 검증한다. 기능별로 원래 관찰 형식으로 복귀할 수 있게 한다.

## 실행 순서와 인수

첫 PR은 P1 기준선·평가 문항과 로컬 선별기, 두 번째 PR은 P2에서 확인된 결과 회수 결함 또는 누락된 회귀 검사, 세 번째 PR은 P3 측정으로 효과가 확인된 최적화 하나로 잡는다. 담당 범위는 각각 헬프데스크, OPS·원격 결과, 워크룸 브라우저다. 현재 단계에서 비용을 산정할 수 있는 클라우드 사용량이나 실기기 지연 분포는 확보하지 않았다. 목표 수치는 파일럿 채택 기준으로 제안한 값이다.

구현 시 해당 영역의 docs/claude 지침을 읽고 프로젝트 테스터를 조정한 뒤 기존 관련 검사, 기본 quick 프로필, 구성된 페르소나, 커밋 전 bun run verify를 진행한다. 각 PR에 기준 리비전, 실험 조건, 전후 지표, 실패 여정과 원복 방법을 기록한다. 실제 운영에서 신규 런타임이 필요해질 때만 SDK 호환성·제공자 비용을 다시 검토한다. upstream 코드를 복사하는 경우 해당 파일의 라이선스와 고지를 함께 확인한다.

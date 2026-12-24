# 컴퓨터 유즈 벤치마크

같은 과제를 드라이버마다 같은 픽스처에서 잰다: 관찰 → 「Increment」 누르기 → 입력란에 한 글자 → 다시 관찰해 확인.
정답은 드라이버가 아니라 픽스처(`fixture/main.swift`, `dev.local.atzbench`)가 스스로 쓰는 `state.json`이다.

```bash
# 전제: 컴퓨터 유즈 스위치를 사람이 켰고(상시 허용 또는 승인), 사람이 다른 앱을 앞에 두고 있다.
bun scripts/perf/computer-use/bench.ts --n 20 --drivers atz-elements,atz-pointer
# 참고 비교(선택): --agent-desktop <agent-desktop 바이너리> --drivers agent-desktop-cli
```

- `atz-elements`: `observe {elements:true, bundleId}` → `act press {observeAfter:true}`(그 읽기가 새 숫자를 보여 주고 다음 ref를 준다) →
  `act type`(스스로 다시 읽어 `confirmed`). 한 바퀴 도구 호출 3번(MCP 1.98.0).
- `atz-elements-plain`: observeAfter 없이 관찰 → 누르기 → 관찰 → 입력 → 확인 관찰(5번, MCP 1.96.0과 같은 흐름).
- `atz-pointer`: `observe {capture:true}` + 좌표 `click` + `type-text`(기존 경로).
- 아젠투지 드라이버는 MCP 연결 하나를 같이 쓴다(두 번째 연결은 첫 연결의 2분 넘겨받기를 기다려야 한다).
- 토큰은 AI가 읽는 모든 답(관찰·동작 답)의 글자 수 / 4다. agent-desktop도 snapshot·click·type 답을 모두 센다.
- 픽스처는 `open -g`로 띄워 앞으로 나오지 않는다. 캡처 이미지는 크기만 재고 버린다.
- `unknown`·`human-takeover` 영수증이 나오면 즉시 멈춘다(사람 검토 전까지 범위가 막힌다). 결과를 모르는 동작은 다시 보내지 않는다.
- 아무것도 승인하지 않는다. 사람이 켠 스위치·허용만 쓴다.

엔진 단계(Control·XPC 없이) 실측은 Swift 테스트로:

```bash
ATZ_ELEMENTS_LAB_PID=<ATZBench pid> ATZ_ELEMENTS_LAB_STATE=<state.json> \
  swift test --package-path native/computer-use --disable-automatic-resolution --filter ScopedElementsTests
```

결과와 해석: `docs/design/computer-use-superset-2026-11-16/DESIGN.md`.

### Live Call을 앞에 둔 백그라운드 입력

새 빈 시험 폴더에 위 벤치마크로 빌드한 ATZBench.app을 쓴다. 다른 시험 프로세스가 없고, 아젠투지 본체가 전면인 상태에서만 진행한다. 최신 fixture를 `open -g -n "$dir/ATZBench.app" --args "$dir/frames.json" --fresh-field`로 띄운 뒤 해당 파일에 기록된 프로세스 ID를 `ATZ_BACKGROUND_LAB_PID`, 폴더를 `ATZ_BACKGROUND_LAB_ROOT`로 지정한다. `swift test --package-path native/computer-use --disable-automatic-resolution --filter HandsBackgroundTests.testRealBackgroundElements`를 실행한다. 앱이 전환되면 시험을 중단한다. 시험용 앱은 종료한다.

`ATZ_BACKGROUND verified=30`과 각 회차 시간이 있어야 실기 결과로 인정한다. 환경 변수가 없는 일반 Swift 테스트는 이 실기를 수행하지 않는다. 비교 시 매 회차의 버튼 동작, 입력칸이 실제로 비었는지, 최종 텍스트와 횟수, 전면 앱 유지 여부를 확인한다. 별도 프로세스나 설치본의 서명·서비스 연결은 이 시험에서 검증하지 않는다.

# 라이브 핸즈 오픈소스 검토

2026-12-16 · Freefall과 OpenSky를 같은 Mac에서 검토

## 적용 순서

1. **결과가 바뀌면 즉시 표시한다.** Freefall의 프레임 버퍼처럼 읽는 쪽을 변경 시점에 깨우는 방식을 시제품의 결과 표시에 적용했다. Codex 등에서 MCP로 보낸 지시는 300ms 주기 조회를 기다리지 않고, 도형을 가리키는 상태가 달라지면 시험 화면에 표시된다. [Freefall의 FrameRing](https://github.com/walidboulanouar/freefall/blob/b015caacb838178b6cb7855e0b2e413e052725a5/src/freefall/capture/ring.py)
2. **승인된 창의 화면을 말하는 동안 준비한다.** 현재 유즈의 `WindowCapture.swift`는 창 하나의 이미지를 요청마다 가져온다. 앱 승인 검사와 창별 캡처 범위를 유지하면서 최신 관찰을 메모리에 둔다. AX 요소가 바뀌었거나, 창·배율이 바뀌었거나, 후보 주변이 달라졌으면 다시 읽는다. 화면 전체의 작은 썸네일은 한두 글자나 아이콘의 변화를 놓칠 수 있다. 따라서 썸네일은 어떤 이미지를 전송할지 판단할 때만 쓰고, 클릭 직전 대상·권한 확인은 기존 유즈가 다시 한다. [Freefall ChangeGate](https://github.com/walidboulanouar/freefall/blob/b015caacb838178b6cb7855e0b2e413e052725a5/src/freefall/capture/gate.py), [OpenSky ScreenStream](https://github.com/saadkamal/opensky/blob/3941f8538e5fc6d8d45c97c7cf129e8fedff5582/app/gemini.js)
3. **확실한 명령은 로컬에서 처리한다.** 중단과 직접 하기부터 시작한다. 창에 해당 이름의 단일 AX 요소가 있으면 그대로 가리킨다. 비슷한 이름이 여러 개면 기존 등록 Jev의 Choice를 활용하고, 그림만 있는 영역은 필요한 부분만 잘라 이미지 판단을 시험한다. AX로 가리킬 위치를 확인했으면 Jev 응답을 기다리는 동안 표시하고, 입력은 해당 지시와 현재 관찰을 다시 검사한 뒤 보낸다. [OpenSky 로컬 음성 명령 시험](https://github.com/saadkamal/opensky/blob/3941f8538e5fc6d8d45c97c7cf129e8fedff5582/docs/fast-voice.md), [Freefall 표시 시점 실험](https://github.com/walidboulanouar/freefall/blob/b015caacb838178b6cb7855e0b2e413e052725a5/BENCHMARKS.md)
4. **음성 연결 준비와 발화 처리를 겹친다.** OpenSky는 다음 지시 전에 모델 연결을 준비하고, Freefall은 말 끝을 기다리는 동안 로컬 전사를 준비한다. 아젠투지에서는 이미 열린 대화의 연결을 재사용하고 발화 시작부터 승인된 창을 읽는 것부터 시험한다. 로컬 STT 추가는 기존 한국어 인식과 정정 정확도가 확인된 뒤 비용·지연을 비교한다. [OpenSky 지연 분석](https://github.com/saadkamal/opensky/blob/3941f8538e5fc6d8d45c97c7cf129e8fedff5582/docs/latency.md), [Freefall 조기 전사](https://github.com/walidboulanouar/freefall/blob/b015caacb838178b6cb7855e0b2e413e052725a5/src/freefall/audio/early.py)

두 저장소의 MIT 라이선스를 확인했다. 실행 엔진이나 화면을 가져오는 대신 위 방법을 기존 아젠투지 유즈, 음성 연결, Jev 등록에 맞게 적용한다. 이후 원본 코드를 복사하는 경우 해당 저장소의 저작권 표시와 라이선스를 포함한다.

## 확인한 수치

| 측정 | 결과 | 해석 |
|---|---|---|
| 라이브 핸즈 시험 화면에서 로컬 POST를 보낸 시점부터 대상 표시까지, 방식당 60회 | 300ms 주기 조회 중앙값 **166.5ms**, p95 **266ms**. 상태 변경을 기다리는 방식 중앙값 **16.5ms**, p95 **23ms**. | 같은 Mac, 같은 WebKit, 같은 가상 도형에서 30회씩 두 번 반복했다. 음성·Jev·실제 앱 입력은 이 시간에 포함하지 않았다. |
| Freefall의 움직이는 배너가 있는 화면에서 클릭 판단에 넘긴 이미지 | 실험 변경 전 평균 **7.7장**, 변경 후 **5.0장**. 별도로 움직임이 없는 화면은 **4.0장**. | 저장소의 모의 화면과 모의 모델 결과다. 이미지 감소가 실제 서비스의 전체 조작 시간 단축을 보장하지 않는다. |
| OpenSky의 따뜻한 로컬 음성 스크롤 | 게시된 영어 합성 음성 10회 중앙값 **266ms**. | 마지막 음성 블록부터 오프스크린 창이 움직이는 시점까지다. 한국어, 실제 마이크, 운영체제 입력은 별도로 비교한다. |

Freefall 원본 `ChangeGate`도 합성 이미지로 직접 실행했다. 1440×900 화면에서 큰 배너가 바뀌면 새 프레임을 받았지만 13×13픽셀의 조작 요소가 바뀌었을 때는 변경으로 감지하지 못했다. 따라서 라이브 핸즈는 후보 주변과 AX 변화를 따로 확인해야 한다. OpenSky의 로컬 명령, 조기 전사, 입력 검사, Gemini 스트림에 해당하는 오프라인 테스트는 68건 모두 통과했다.

이어서 측정할 값은 첫 올바른 표시, 첫 올바른 입력, 완료 확인, 전송 이미지 수와 바이트, 정정 뒤 오입력, 중단 후 추가 입력이다. 설치된 Skydive와 비교할 때는 두 제품의 현재 버전과 음성·모델 설정을 기록하고 같은 화면·지시를 쓴다. 시제품에서 이미 개선한 수치는 결과 표시 구간에만 적용한다.

## 첫 시제품과 Skydive 비교

첨부 화면에서 확인한 Skydive는 한 줄 입력칸과 마이크를 함께 보여준다. 라이브 핸즈 시제품도 한 줄에서 지시하고, 현재 조작권과 `중단`을 곁에 둔다. 가리킨 도형과 색이 바뀐 도형은 따로 보인다. 첫 실기는 설치된 앱에서 참가자가 조작권과 중단 위치를 얼마나 빨리 찾는지도 기록한다.

시제품의 입력과 출력은 가상의 도형 편집기로 연결했다. 브라우저 입력, 외부 에이전트 MCP 왕복, 모의 음성 제공자를 사용한 아젠투지 라이브 연결을 검증했다. 브라우저에 기기 내 음성 입력 기능이 있으면 버튼을 표시하고, 누르는 시점에 한국어 인식을 사용할 수 있는지 확인한다. 실제 Mac 창의 캡처·클릭, 화면 이미지의 Jev 전송, Codex 음성 대화에서의 실제 호출은 실기 검증이 남았다. Jev 옵션은 개발용 API에서 합성 장면을 보내는 연결이며 유료 실호출은 실행하지 않았다.

코드를 같은 개발 버전에 적용한 뒤 `bun scripts/live-hands-preview.ts`로 시험 화면을 연다. 별도 MCP는 `bun scripts/live-hands-preview.ts --stdio <표시된 포트>`로 연결한다. 화면에서 발급한 연결 코드를 해당 프로세스의 `AGENTSTOZ_LIVE_HANDS_CONNECTION`에 넣는다. 개발용 아젠투지 API의 경우 `AGENTSTOZ_LIVE_HANDS_PREVIEW=1`에서 시험 화면 주소를 출력한다. 이 화면에서 ‘아젠투지 라이브 연결’을 누르고 이 Mac의 OPS 음성 대화에서 켠다.

## 내려받은 버전

- Freefall `b015caacb838178b6cb7855e0b2e413e052725a5` · [소스와 라이선스](https://github.com/walidboulanouar/freefall/tree/b015caacb838178b6cb7855e0b2e413e052725a5)
- OpenSky `3941f8538e5fc6d8d45c97c7cf129e8fedff5582` · [소스와 라이선스](https://github.com/saadkamal/opensky/tree/3941f8538e5fc6d8d45c97c7cf129e8fedff5582)

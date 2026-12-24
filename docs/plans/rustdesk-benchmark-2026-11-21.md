# RustDesk 벤치마크 — 연결 방식과 파일·클립보드 기능 (2026-11-21)

비교 대상: RustDesk `master` eedf39e3(2026-11-21 받음, 읽기만 함)와 AgentsToZ Viewer·Screen(`native/screen-control`, main c2315de0).
RustDesk는 소스로만 확인했다. 실제로 설치해 돌려 보지는 않았다.

## 1. 연결 방식 — 「RustDesk는 UDP가 아니다」는 사실과 다르다

**RustDesk는 UDP를 기본으로 쓴다.**
- 연결할 때 여러 길을 동시에 시도하고, 직접 연결이 되면 그 길을 쓴다(`src/client.rs` 218행 이하).
  - UDP 홀펀칭 위의 KCP(`kcp_stream.rs`)
  - IPv6 펀칭
  - WebRTC ICE
  - TCP 직접 연결
- 다 실패하면 TCP 릴레이(hbbr)로 간다. 릴레이 결과는 2.5초 동안 붙잡아 두고, 그사이 직접 연결이 되기를 기다린다(`RELAY_FALLBACK_DELAY_MS`).
- `enable-udp-punch`, `enable-ipv6-punch`, `enable-webrtc` 셋 다 기본으로 켜져 있다. `option2bool` 규칙상 `enable-*` 옵션은 "N"이 아니면 켜짐이다.

**AgentsToZ도 Mac ↔ Mac 영상은 UDP로 바로 보낸다(2026-11-20부터).** 처음 쓴 「AgentsToZ는 TCP만 쓴다」는 틀렸다 —
6aecaaaa·9234f6a8·2ef68883이 이미 들어와 있었다(`docs/claude/mac-viewer.md` 「데스크톱 커뮤니티 화면의 UDP 직접 연결」).
- 인증·입력·제어: Cloudflare 위 WebSocket 릴레이(`CommunityRelayTransport.swift`, 메시지 상한 256 KiB)
- 영상: libjuice로 같은 네트워크 또는 STUN 경로를 찾으면 UDP 직접(`ScreenVideoPath`), 못 찾거나 끊기면 WebSocket으로 돌아간다
- 근거리(QR 등록 기기): Bonjour `_atzscreen._tcp` 위의 TCP(`Transport.swift`)
- 휴대폰·iPad는 아직 UDP 직접 경로가 없다

어느 쪽이 낫다고 단정할 수는 없다. 장단점은 다음과 같다.

| | RustDesk | AgentsToZ |
|---|---|---|
| 인터넷 지연 | 펀칭이 되면 기기끼리 바로 이어진다 → 대개 짧다 | Mac ↔ Mac 영상은 UDP 직접, 입력·제어는 Cloudflare를 거친다 |
| 회사망·방화벽 | UDP가 막히면 TCP 릴레이로 내려간다 | WSS(443)라 거의 어디서나 통한다 |
| 운영 부담 | 자체 hbbs·hbbr 서버(또는 공용 서버) | 이미 쓰는 Cloudflare·Supabase |
| 신원·승인 | 비밀번호·2FA·신뢰 기기 | App Attest, QR 1회용 코드, SAS·Touch ID, 고정 지문, 사람 입력이 AI보다 먼저 |

결론: 보안·등록 모델은 AgentsToZ가 더 엄격하다. 인터넷 지연은 RustDesk 방식이 유리하다.
인터넷 화면 지연이 실제로 문제가 될 때만 WebRTC 직접 연결과 Cloudflare TURN을 붙인다. 이는 `UNIFIED-ENROLLMENT-AND-TRANSPORT.md` 115행에서 이미 검토하기로 한 방향이다.
이번 벤치마크의 중심은 아래 기능들이다.

## 2. 기능 대조

RustDesk 기능은 `libs/base/protos/message.proto`의 `Message`·`Misc` 메시지 종류를 기준으로 셌다.

| 기능 | RustDesk | AgentsToZ Viewer·Screen | 비고 |
|---|---|---|---|
| 파일 주고받기 | ✅ 양쪽 창 파일 관리자 | ❌ 없음 | SR-17 비목표 |
| 클립보드(글자·이미지) | ✅ 여러 형식 동시 | ❌ 없음 | SR-17 — 보안 입력칸만 예외 |
| 클립보드로 파일 복사·붙여넣기 | ✅ Windows·Linux·macOS(`libs/clipboard/.../unix/macos`) | ❌ | |
| 원격 터미널 | ✅ `TerminalAction` | △ Viewer에는 없음 | 워크룸·공유 셸이 이미 더 강하다 |
| 포트 포워딩·TCP 터널 | ✅ `PortForwardChannel` | ❌ | |
| 채팅·음성 통화·소리 | ✅ | ❌ | 소리도 SR-17 비목표 |
| 여러 디스플레이 | ✅ 전환·해상도·가상 디스플레이 | ✅ 여러 디스플레이(`Capture.swift`) | 해상도 바꾸기·가상 디스플레이는 없음 |
| 녹화·스크린샷 | ✅ | ❌ | |
| 원격 재시작·화면 가리기·입력 막기 | ✅ | △ 원격 차단·세션 바 | |
| 연결별 권한 스위치 | ✅ 키보드·클립보드·소리·파일·재시작·녹화·입력 막기·화면 가리기 | △ 보기/조작 | 상대 Mac에서 세션 도중 끌 수 있다 |
| 원격 인쇄 | ✅ `FileType::Printer` | ❌ | |

## 3. RustDesk 파일 전송에서 가져올 점

출처: `libs/base/src/fs.rs`와 `FileAction`·`FileResponse` 프로토콜.

1. **한 연결 안의 별도 작업 흐름.**
   - 화면 영상과 같은 암호화 연결 위에서 `FileAction`(요청)과 `FileResponse`(응답)가 오간다.
   - 작업마다 `id`, 작업 안 파일마다 `file_num`이 붙는다.
   - 할 수 있는 일: 폴더 읽기(숨김 포함 여부), 보내기·받기, 폴더 만들기, 지우기, 이름 바꾸기, 빈 폴더 목록, 취소.
2. **128 KiB 블록.**
   - 블록마다 `blk_id`가 붙는다.
   - 이미 압축된 형식(zip·gz·7z·png·jpg 등)이 아니면 블록을 압축한다. 압축본이 더 작을 때만 압축본을 보낸다.
   - 우리 릴레이 메시지 상한(256 KiB)에도 그대로 들어간다.
3. **덮어쓰기 확인.**
   - 받는 쪽이 같은 이름 파일의 크기·수정 시각(`FileTransferDigest`)을 보낸다.
   - 같은 파일이면 `is_identical`로 건너뛴다.
   - 다르면 사람이 건너뛰기, 덮어쓰기, 「모두 같게」 중에서 고른다.
4. **이어 받기.**
   - 받는 중인 파일 옆에 `.digest`(크기·수정 시각)를 남긴다.
   - 다시 연결하면 `offset_blk`부터 이어 받는다.
   - 원본의 크기·수정 시각이 바뀌었으면 처음부터 다시 받는다.
5. **끌어 놓기.** 파일 관리자 창에 파일을 끌어 놓으면 그대로 보낸다(`desktop_drop`).
6. **권한.** 「파일」은 연결별 권한 중 하나다. 받는 쪽이 세션 도중에 끌 수 있다.

## 4. 우리 제약과 제안

**제약**
- SR-17(클립보드 금지)과 「클립보드·파일·소리 비목표」는 설계 때 정한 것이다(`docs/design/mac-to-mac-2026-11-01/DESIGN.md` 145행).
- 파일 기능을 넣으려면 이 결정을 먼저 바꿔야 한다. 바꾸는 것은 사람이 정할 일이다.
- 지금 있는 파일 경로는 휴대폰 → Mac 워크룸 첨부뿐이다. 파일마다 따로 AES-256-GCM으로 암호화하고, 10 MiB까지 비공개 버킷을 거친다.
- Mac ↔ Mac 화면 세션에는 파일 경로가 없다.

**제안 순서** — 위험이 낮은 것부터. 「간단한 설정 UI·튼튼한 백엔드」 원칙을 따른다.

1. **보내기만 먼저 (Viewer → 대상 Mac).**
   - Viewer 세션 창에 파일을 끌어 놓으면 대상 Mac의 `~/AgentsToZ 받은 파일/<보낸 Mac 이름>/`에만 저장한다.
     (`~/Downloads`가 아니다: 앱이 처음 그 폴더에 쓸 때 macOS가 대상 Mac 앞의 사람에게 묻고, 원격 클릭으로는 답할 수 없다.)
   - 대상 Mac 세션 바에 「파일 3개 받음 · Finder에서 보기」를 보여 준다.
   - 경로를 고를 수 없게 해서, 아무 데나 쓰는 길을 원천적으로 막는다.
   - 기존 `SecureChannel` 위에 새 메시지 종류로 얹는다. 128 KiB 블록, 압축, SHA-256 확인, 이어 받기를 RustDesk 방식대로 한다.
   - 세션 프로토콜 버전을 올린다. 옛 Screen에는 「상대 Mac을 업데이트해 주세요」를 보여 준다.
2. **받기 (대상 Mac → Viewer).**
   - 원격 폴더를 통째로 탐색하게 하면 권한이 커진다. 그래서 먼저 대상 Mac 화면에서 고르는 방식으로 시작한다.
   - 순서: 대상 Mac에서 파일을 연다 → Viewer 창 밖으로 끌어낸다(또는 세션 바 「Viewer로 보내기」) → 내 Mac의 `~/Downloads`로 받는다.
   - RustDesk식 양쪽 창 파일 관리자는 그다음에, 홈 폴더 안에서만 연다.
3. **글자 클립보드 (선택).** 세션 창 메뉴의 「상대 Mac 클립보드로 보내기」처럼 한 번 누를 때마다 한 번만 보낸다.
   자동 동기화는 하지 않는다. SR-17의 걱정(모르는 사이에 새는 것)을 피하기 위해서다.
4. **나중에.** 인터넷 직접 연결(WebRTC·TURN), 녹화, 소리. 실제 불편이 확인될 때 한다.

**권한·안전**
- 「파일」을 「보기」, 「조작」과 같은 급의 권한으로 둔다. 조작 권한이 있는 세션에서만 켠다.
- 대상 Mac 세션 바에서 언제든 끌 수 있게 한다.
- 받은 파일에는 macOS 격리 표시(`com.apple.quarantine`)를 붙인다. 그러면 받은 앱이나 스크립트를 처음 열 때 macOS가 다시 묻는다.
- AI·MCP·HTTP는 이 길을 열지 못한다. Viewer를 시작하는 모든 길을 막는다는 기존 비목표를 그대로 지킨다.

## 5. 정한 것 (2026-11-21, 사람)

- SR-17을 파일에 한해 푼다. 클립보드·폴더 탐색은 그대로 닫혀 있다.
- 1단계(보내기만)부터 만든다 → 구현됨(`docs/claude/mac-viewer.md` 「Viewer → Screen 파일 보내기」).
- 저장 위치는 위 이유로 `~/AgentsToZ 받은 파일/<보낸 Mac 이름>/`이다.
- Supabase에 임시로 올려 주고받는 방식은 쓰지 않는다: 같은 파일이 두 번 오가고(올리기·내려받기), 무료 한도(파일당 50 MB,
  전체 1 GB)에 걸리고, 파일이 우리 Mac 밖에 남는다. 세션의 암호 채널로 바로 보낸다.

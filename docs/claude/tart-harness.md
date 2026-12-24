# Tart macOS VM 하네스 (`scripts/tart/`)

새 사용자가 내려받은 **공개 빌드**를 그대로 설치·실행하고 화면을 조작·관찰하는 반복 가능한 VM 하네스다(2026-12-18, Lane T).
설계와 미검증 가정은 `docs/plans/device-sync-migration-2026-12-18/evidence/L6-tart-harness.md`, 첫 기준선 결과는 아래
「보정 결과」에 있다. AI 화면 판독은 쓰지 않는다 — 글자 위치는 Apple Vision OCR, 입력은 Virtualization.framework VNC다.

## 절대 규칙

- VM에는 **공개 `--developer-id --without-community` 빌드만** 넣는다. 주인 설치용·커뮤니티 빌드는 운영 Supabase 값을 굽는다
  (`docs/claude/build-release.md` 「관문(2026-11-10)」). `install-app.sh`는 `AgentsToZCommunityConfigurationV1`이 있으면 실패한다.
- 주인의 실제 계정·키·토큰을 VM에 넣지 않는다. 쓰는 자격 증명은 cirruslabs vanilla 이미지의 **공개 기본 로그인(admin/admin)** 하나뿐이고,
  VM 자신의 sshd(키 설치 1회, `ssh-bootstrap.exp`)와 VM 자신의 macOS 인증 창(`vnc.py type-secret`)에만 입력한다. 로그에 남기지 않는다.
- 하네스는 이름이 `atz-*`인 VM만 만들고 지운다. 골든(`atz-g*`)은 `--golden`을 붙여야만 지운다.
- 호스트 디스크 여유 **15 GiB 이상**을 늘 남긴다: 클론 전 `atz_require_free`(15 + 8 GiB), 빌드 전(15 + 10 GiB). `du`가 아니라 `df`로 잰다
  (APFS 클론은 `du`에 이중 계산된다). `TART_NO_AUTO_PRUNE=1`로 Tart의 자동 정리가 받아 둔 이미지를 지우지 못하게 한다.
- 공유 워크트리에서 빌드하지 않는다. 빌드는 임시 `git worktree add --detach`에서 하고 끝나면 지운다.

## 준비물

| 항목 | 값 |
|---|---|
| Tart | 2.43.0, `brew install openai/tools/tart` (cirruslabs → openai 탭 이전) → `/opt/homebrew/bin/tart` |
| 이미지 | `ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:eeec54bf…4640` (macOS 26.6.2 25G83, 압축 22.3 GiB, 캐시 28 GB). digest로 고정(`lib.sh`) |
| 네트워크 | 기본 NAT. Softnet은 sudo가 필요해 쓰지 않는다 |
| 호스트 도구 | `xcrun swiftc`(OCR 도우미 컴파일), `/usr/bin/expect`, `python3` + scratch venv `~/.hermes/cache/scratch/tart/venv`(`pip install vncdotool`) |
| 빌드 | CEF `~/Library/Caches/agentstoz-cef-runtime-156` + `agentstoz-cef-build-tools`, Control 프로필 `~/.appstoreconnect/profiles/…`, 공증은 비대화형 자격만(아래) |

처음 한 번:
```bash
python3 -m venv ~/.hermes/cache/scratch/tart/venv && ~/.hermes/cache/scratch/tart/venv/bin/pip install vncdotool
mkdir -p ~/.hermes/cache/scratch/tart/bin && xcrun swiftc -O scripts/tart/ocr.swift -o ~/.hermes/cache/scratch/tart/bin/atz-ocr
tart pull ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:eeec54bfe1f076e27786c5d92b89187a05b1d109b5071eb2dcdf02d596e34640
```

## 파일

| 파일 | 하는 일 |
|---|---|
| `lib.sh` | 설정(이미지 digest, 4 CPU·6144 MB·1470x956), 로그, df 관문, VM 이름 관문, 영수증 단계 도우미 |
| `vm.sh` | `clone`·`start`(헤드리스 `--no-graphics --vnc-experimental --no-audio --no-clipboard`, 출력에서 VNC URL 파싱 → 0600 파일, `tart ip`, SSH 포트)·`bootstrap-ssh`·`exec`(게스트 에이전트가 있으면 `tart exec`, vanilla는 없으므로 SSH 키)·`copy-to`·`stop`·`delete`·`status`. 정리 영수증은 `cleanup-receipts.jsonl` |
| `ssh-bootstrap.exp` | 공개 기본 로그인으로 하네스 SSH 공개키를 한 번 설치(expect). 이후 명령은 키로만 |
| `golden-g0.sh` | 골든 `atz-g0`: Gatekeeper 켜기 + 「App Store 및 확인된 개발자」 + 서명 없는 격리 카나리 거절 증명 + 재부팅 유지 확인, 정지 상태로 보관 |
| `build-public-dmg.sh` | 임시 detached 워크트리에서 공개 Developer ID DMG를 만들고 DMG·영수증만 scratch에 남긴다 |
| `install-app.sh` | 다운로드처럼 설치: `~/Downloads` + 격리 속성 → `spctl` → Finder가 DMG를 열고 **앱 아이콘을 Applications로 드래그**(VNC) → 꺼내기 → `spctl` → `open` → Gatekeeper 「Open」 클릭(OCR) → 3001 응답 대기 |
| `guest/install-in-guest.sh` | 게스트 안에서 SSH로 실행되는 확인 단계(`assess`·`mounted`·`after-copy`·`ditto` 대체) |
| `vnc.py` | VNC 캡처·클릭·드래그·타이핑, `click-text`/`wait-text`(OCR로 위치 찾기, 못 찾으면 3배 확대 타일 OCR), `dmg-drag`, `type-secret` |
| `ocr.swift` | Vision `VNRecognizeTextRequest`(ko-KR, en-US) → JSON `{text,x,y,w,h,confidence}`(프레임 픽셀, 좌상단 원점), `--find`로 부분 문자열 상자 |
| `receipt.py` | 실행마다 `runs/<RUN_ID>/receipt.json`(스키마 `atz-tart-run/v1`): 이미지 digest, VM 설정, DMG sha256, 빌드 번호, 단계별 시간·스크린샷(sha256)·pass/fail·**real/substitute** |
| `j1-ui.sh` + `j1-steps.sh` | 기준선 J1-UI: g0 새 클론 → 설치 → 첫 실행 → 앱 설정 → 기기·동기화 → 「동기화 시작」(로그인 전). 새 이름으로는 아직 VM에서 돌리지 않았다 — 아래 「보정 결과」는 옛 화면(빌드 4611) 기준 |

## 실행

```bash
scripts/tart/build-public-dmg.sh origin/main     # ~15분, scratch/tart/dmg/AgentsToZ_byCS_<build>_aarch64.dmg + build-receipt-<build>.json
scripts/tart/golden-g0.sh [--rebuild]            # ~2분(실측 116 s), 정지된 atz-g0
scripts/tart/j1-ui.sh [--dmg PATH] [--keep-vm]   # ~2분(실측 101 s + 삭제 16 s), runs/j1-<time>/receipt.json, 끝나면 클론 삭제
scripts/tart/j1-ui.sh --explore                  # 설치·첫 화면까지 하고 VM을 켜 둔다(클릭 경로를 손으로 찾을 때)
scripts/tart/vm.sh status                        # tart list + df
```
손으로 볼 때: `PY=~/.hermes/cache/scratch/tart/venv/bin/python; $PY scripts/tart/vnc.py --url-file "$(scripts/tart/vm.sh vnc atz-…)" screen-text /tmp/x.png`.

빌드 세부: `build-public-dmg.sh`는 `build-release.md`의 「다른 사람에게 줄 빌드 한 줄」(`--embedded-browser --developer-id --without-community
--no-screen-push --with-control`)에 DMG를 얻으려 `--dmg`를 더하고, `env -u`로 `AGENTSTOZ_SCREEN_PUSH_URL`·`VITE_SUPABASE_*`·`VITE_PORTAL_URL`을 뺀다.
`CI=true`는 Tauri의 Finder AppleScript(DMG 창 꾸미기)를 건너뛰게 한다(호스트 화면을 건드리지 않음). 공증은 keychain 프로필
(`check-macos-notary.ts`) → App Store Connect API 키의 읽기 전용 `notarytool history` 순으로 **비대화형일 때만** 하고, 둘 다 안 되면
`--no-notarize` + 직접 만든 DMG(대체, VM에서 격리 속성 제거)로 간다. 기본 cargo target은 **scratch 전용 폴더**이고 끝나면 지운다:
`~/cargo-targets/portmanager/release/bundle/macos`에는 주인의 현재 앱이 있어(설치 흐름이 집는 곳) 덮으면 안 되고, 2026-12-18 기준 release
캐시도 없어 공유해도 얻는 것이 없었다. 공유 target을 굳이 쓰면(`ATZ_CARGO_TARGET_DIR`) 거기 앱·DMG가 있을 때 빌드 전에 멈춘다.

## 무엇이 진짜이고 무엇이 대체인가

| 단계 | 판정 | 내용 |
|---|---|---|
| 이미지·VM·부팅·Gatekeeper 켜기·카나리 거절 | real | `spctl -a -vv` 실측 |
| 「App Store 및 확인된 개발자」 | real | 시스템 설정 UI를 VNC로 조작, VM 인증 창에 VM 공개 암호 |
| DMG 받기 | **substitute** | `scp` + `xattr com.apple.quarantine "0083;<hex time>;Safari;<UUID>"` — 브라우저 다운로드 대신(QuarantineEvents 행·URL 없음) |
| DMG 열기 | real(일부 대체) | `open X.dmg`가 더블클릭을 대신한다. 마운트·검증·Finder 창은 실제 |
| Applications로 복사 | real | Finder 창에서 VNC 드래그(사람 동작). 실패하면 `ditto` 대체로 내려가며 substitute로 기록 |
| `spctl` 판정, 첫 실행 Gatekeeper 창, 3001 응답 | real | `open`(SSH, Dock 같은 `env -i`)이 Dock 클릭을 대신한다 |
| 첫 실행 헬프데스크 닫기 | **substitute** | X 아이콘(글자 없음) 대신 Esc |
| 앱 설정 → 기기·동기화 → 동기화 시작 | real | OCR로 찾은 글자를 VNC로 클릭 |

## 영수증

`~/.hermes/cache/scratch/tart/runs/<RUN_ID>/receipt.json` + `shots/*.png` + `harness.log`. 단계마다 `status`(pass/fail/blocked/skip),
`marker`(real/substitute), `durationMs`, `clicks`, 스크린샷 경로·sha256, `data`(OCR 줄, spctl 출력 등). `summary`에 substitute 목록과 총 시간.
골든 영수증은 `runs/g0-<time>`, 빌드 영수증은 `dmg/build-receipt-<build>.json`.

## 정리

- 실행 클론(`atz-j1-*`)은 `j1-ui.sh`가 끝날 때 지운다(`vm.sh delete`, 전후 df가 영수증의 `cleanup`에). 남은 것은 `vm.sh status`로 보고 지운다.
- 남겨 두는 것: `atz-g0`(26 GB로 보이지만 대부분 이미지와 공유하는 CoW 블록), 받은 이미지(OCI 캐시 28 GB), DMG·영수증.
- 전부 지울 때: `scripts/tart/vm.sh delete atz-g0 --golden` → `tart prune --entries caches --older-than 0`(이미지 재다운로드 22 GiB, ~20분).

## 보정 결과 (2026-12-18, 빌드 4611 기준선)

- P1 헤드리스(`--no-graphics`)에서도 VZ VNC 프레임버퍼 1470x956(1x)이 보이고 OCR된다 — 통과.
- P5 격리 속성: 격리된 DMG를 Finder로 열어 드래그하면 앱에 `0183;…;Safari`(복사 표시 비트)로 남는다 — 통과. `ditto`는 `0083` 그대로(번역 실행).
- P10 `spctl --global-enable`은 재부팅 없이 즉시 강제하고 재부팅 뒤에도 유지된다. 단 「App Store만」이 되므로 G0-7b가 필요하다.
- P11 vanilla 이미지에는 게스트 에이전트가 없다(`tart exec` 불가) → SSH 키.
- P12 영어 macOS의 첫 실행 창: "“AgentsToZ_byCS” is an app downloaded from the Internet. Are you sure you want to open it? … Apple checked it
  for malicious software and none was detected." [Cancel] [Open].
- 기준선 J1-UI(`runs/j1-20261218-122109`): 14단계 모두 통과(실제 12, 대체 2), 사람 동작 7번(드래그 1·Open 1·헬프데스크 닫기 1·클릭 4),
  `open` → 3001 응답 10.6초, 끝 화면은 수동 마법사 1/4(다음 단계 「SQL·RLS 적용」), 보이는 전문용어 SQL 1·RLS 1·CLI 2·Dashboard 2·Redirect URL 1·Vercel 1.

## 디스크 예산 (2026-12-18 실측, `df`)

| 항목 | 크기 |
|---|---|
| 이미지 pull | 약 26–28 GiB(pull 동안 여유 69 → 39 GiB, 같은 시간 빌드 일부 포함) |
| 골든 g0 | 클론 직후 거의 0, Gatekeeper 설정·재부팅 후 1 GiB 안쪽 |
| 실행 클론 1개(설치·첫 실행) | 약 2 GiB(삭제 때 회수) |
| 공개 빌드 | private cargo target 최대 약 10 GiB(끝나면 삭제), DMG 276 MB |
| 동시 VM | Apple 제한 2대. 하네스는 한 번에 1대를 쓴다 |

## 알려진 한계

- **Touch ID 없음.** VM에는 생체 장치가 없어 소유자 확인이 Mac 암호 창으로 바뀐다. 실제 Touch ID는 실기에서만.
- **외부 로그인(OAuth·2FA)은 하지 않는다.** J1은 Supabase 로그인/수동 SQL 마법사가 보이는 데서 멈춘다. 로그인 뒤는 별도 테스트 계정(D3) 승인 후.
- **Windows는 Tart로 못 한다**(2호 실기).
- **Gatekeeper:** `spctl --global-enable`만 하면 「App Store만」 상태가 된다(Developer ID 규칙이 SIP 보호 DB에서 꺼진 채, `spctl --enable --label`은
  macOS 26에서 "no longer supported"). 그대로면 공증 앱도 「App Store에서 받지 않아 열 수 없음」이다 → g0의 G0-7b가 시스템 설정으로 고친다.
- **Finder 대신 `ditto`로 복사하면** App Translocation으로 실행되어 Gatekeeper 창이 **두 번** 뜨고(두 번째에서야 사이드카가 뜬다),
  첫 화면에 「이 Mac의 AgentsToZ를 다시 열어야 합니다 — 앱이 업데이트되면서…」 경고가 거짓으로 뜬다. 실제 사용자 경로(Finder 드래그,
  격리 플래그 0183)에서는 창이 한 번이고 경고도 없다. 즉 내려받은 앱을 Applications로 옮기지 않고 실행한 사람은 이 두 가지를 겪는다(제품 관찰).
- Finder 드래그는 대상 위에서 오래 머물면 Applications 폴더가 새 창으로 열린다(spring-loading) → 머무는 시간 0.25초. 복사 완료는 크기가
  세 번 같고 마운트본의 90 % 이상이며 `codesign --verify --strict`가 통과할 때로 본다(HFS+→APFS 복사는 크기가 다를 수 있다).
- **VZ VNC 서버**는 한 연결의 두 번째 이후 전체 화면 요청을 화면이 바뀔 때까지 붙잡는다(15–48초) → 캡처마다 새 연결(0.07초).
  휠 스크롤은 전달되지 않는다 → 스크롤바 드래그. 한글 입력은 하지 않는다(키 이벤트는 ASCII만).
- **OCR:** 흰 글씨+파란 버튼의 짧은 라벨(「OK」)은 전체 화면에서 놓친다 → 3배 확대 타일 재시도. 아이콘만 있는 버튼은 글자로 못 찾는다.
- 성능 수치는 VM 참고값이다(판정은 실기, `docs/quality-gate-90.md:26`).

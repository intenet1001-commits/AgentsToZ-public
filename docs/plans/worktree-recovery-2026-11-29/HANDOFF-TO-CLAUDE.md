# Claude 인수인계 · 워크트리 정리와 미완료 작업

2026-11-29 KST · AgentsToZ_byCS · [최초 대장](INVENTORY.md) · [실행 기록](EXECUTION.md)

## 현 상태

- 원래 워크트리 139개 중 137개를 제거했다. 이전 27개와 이번 110개다. 이번에는 임시 경로 83개와 그 밖의 경로 27개를 보관한 뒤 제거했다. 원래 목록에서 남은 두 곳은 주 체크아웃과 W138이다. 로컬 검증용 워크트리 2개를 더해 Git 목록에는 4개가 있다.
- 주 체크아웃 `/Users/gwanli/product_2026/AgentsToZ_byCS`은 로컬 `main@d4b9590e`다. 원격보다 71커밋 뒤이고 기존 미커밋 지침 및 인계문이 있다. 최신 작업은 아래 로컬 통합 체크아웃에서 이어간다.
- W138 `/Users/gwanli/product_2026/atz-153-voc-usage-diagnostics-20261127`는 `c04286e0`이며 Node와 esbuild의 작업 경로로 관찰됐다. 타 세션을 종료할 필요 없이 해당 작업 종료를 확인한 뒤 상태를 다시 보관하고 제거 여부를 정한다.
- 최신 로컬 통합은 `codex/verified-worktree-recovery-20261129@183689c2`이며 경로는 `/Users/gwanli/product_2026/atz-browser-recovery-20261129`다. 다른 검증 체크아웃 `atz-worktree-integration-20261129@46c34b1d`도 깨끗하다. 기존 테스터 영수증을 복사·확인하면 통합 체크아웃으로 일원화할 수 있다.
- GitHub `main@f2bfd980`, Vercel Production, 이 Mac의 공증 설치본 v3237에는 장기기억 가져오기 수정 한 건이 반영됐다. `csv6_obsidian`을 실제 등록했고 GitHub 주소·기억 ID·클라우드 리비전·내용 해시가 일치했다. 브라우저 절전·검색과 WDA 수정은 로컬 통합에 있다.

## 복구 방법

보관 위치는 `/Users/gwanli/product_2026/atz-worktree-recovery-20261129.YLjOUx`다. `cleanup.jsonl`에 W번호, 원래 경로, 제거 여부와 체크포인트 참조를 기록했다. 각 `Wnnn/manifest.json`에는 원래 HEAD·브랜치·트리와 미추적 파일 해시가 있다. `staged.patch`, `unstaged.patch`, `untracked/`, `ignored/`는 원래 작업의 각 부분이다. 최초 저장소 bundle은 빈 미러에 복제해 객체 연결성을 확인했다. 추가 체크포인트는 `remaining-checkpoints.bundle`에도 넣었다.

확인한 W번호만 새 디렉터리로 복원한다. 예를 들어 W010은 아래 방식으로 실제 복원해 원래 Git 상태와 인덱스가 일치했다. 영수증이나 로컬 설정도 필요한 경우에만 `--with-ignored`를 붙인다.

```bash
archive=/Users/gwanli/product_2026/atz-worktree-recovery-20261129.YLjOUx
python3 "$archive/restore-checkout.py" W010 /private/tmp/atz-resume-W010
```

체크포인트를 Git에서 읽을 때 `refs/archive/worktree-recovery-20261129/checkpoint-W010^^`는 원래 HEAD, `^`는 스테이징 트리, 참조 끝은 미스테이징까지 반영한 추적 파일 트리다. 미추적 원본은 W번호의 별도 폴더에 있다. 보관은 기능 완료의 증거와 별개다.

## 순서대로 마무리할 일

1. **로컬 통합 브랜치의 전체 검증을 닫는다.** 직전 13,325개 실행은 13,310 통과·14 건너뜀·1 실패였다. 브라우저 절전의 경로 실패는 `183689c2`에서 해결했고 `bun test --cwd tests workroom-browser-sleep.test.ts`가 통과했다. 최신 전체 검사에서 남은 한 건은 `tests/helpdesk-assist.test.ts:169`의 Ego 출력 초과 경로에서 자식 PID가 살아 있다고 나온 실패다. 원본 전체 로그는 `verify-remaining.log`다. 같은 실패 항목을 격리 재실행했을 때는 1개 통과했다. 로그는 `helpdesk-overflow-rerun.log`다. 최신 원격 기준에서도 같은 시험을 비교하고, 재현되면 자식 프로세스 종료 경계를 수정한다. 전체 Bun 실패로 뒤의 Rust 검증 단계는 아직 도달하지 않았다. 프로젝트 테스터의 브라우저 CDP 검사와 재실행한 `multi-account-maker`, `community-session-explorer` 페르소나는 통과했다.
2. **이미 검증을 마친 제품 변경을 구분해 반영한다.** PR #164의 16탭·숨긴 탭 절전, 스페이스 검색과 WDA 준비 상태 수정이 이 로컬 통합에 있다. 브라우저 계약·Chromium/WebKit 두 화면 크기·네이티브 CEF 라이브러리 34개가 통과했다. iPhone 13 Pro Max의 기존 WDA로 Appium 세션을 실제 열고 닫는 것도 다시 확인했다. 서명 설치본 CEF에서 탭 절전·복원은 남았다. GitHub `main` 반영은 Vercel Production으로 이어지므로 통합 검증과 배포 범위를 확인한다. 이전 배포 동의의 범위는 장기기억 수정 한 건이었다.
3. **#157과 오래된 모바일 사본은 동작별로 닫는다.** #157의 주요 Live 전송 경계 시험은 최신 코드에서 이미 98개 통과했다. 대화 전환, 초안 보존, 원래 대화의 완료 확인과 창별 ‘직접 하기’를 각각 확인하고, 두 서명 앱 창 실기는 남긴다. 최신 모바일 홈의 선택한 Mac에는 실행 중인 세션 바로 열기가 이미 있다. 예전 Paseo 브랜치의 모든 Mac 행에 별도 미리보기를 넣는 동작은 비교할 별도 차이다. 모바일 커뮤니티 사본은 최신 권한 표기와 iPhone의 기기 선택을 대조하고 고유 변경만 채택한다.
4. **플랫폼 의존 묶음은 보관본에서 좁혀서 복원한다.** Windows OPS 권한·설치·재시작은 W089–W108을 중심으로 실제 Windows에서 확인한다. 오래된 R2 후속은 W119, QR 직접 전송 제안은 대장의 `leftover/qr-remote-direct`, 주간 제한은 `weekly-usage-stop`, 모바일 커뮤니티는 W130에서 찾는다. 주간 중단 정책은 현재 구현과 관련 시험이 있고 이전 사본의 나머지 변경은 검토 대상이다. 서명 앱 3호 설치와 iPhone의 ‘현황·방 목록’ 실기는 별도 후속이다. 대상 기기의 작업과 설치 권한을 확인하고 커밋·테스트·실기·설치 증거를 각각 남긴다.
5. **마지막 정리 시점에 상태를 다시 센다.** W138의 프로세스와 변경을 재확인한다. 복구 경로가 필요하면 새 체크아웃으로 필요한 W번호만 재생한다. 원격 브랜치, `publish-clean`, 기존 stash는 각자 원래 용도와 참조를 확인해 처리한다. 작업 디렉터리 제거 수와 기능 완료 수를 각각 기록한다.

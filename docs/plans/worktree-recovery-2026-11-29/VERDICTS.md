# 워크트리 139개 판정표

2026-11-29 KST · 기준 `origin/main@82ed2927` · 보관 참조 `refs/archive/worktree-recovery-20261129/` · 보관 폴더 `~/product_2026/atz-worktree-recovery-20261129.YLjOUx/`

판정 방법: 각 보관본(원래 HEAD + 스테이징 + 작업 파일 + 미추적)을 main과 3방향 비교하고, 보관본이 추가한 줄이 main 전체 또는 그 파일의 main 과거 버전에 있는지 셌다. 「대체됨(추정)」은 줄 단위로 일치하지 않지만 핵심 함수·식별자가 main에 있는 경우다.

|구분|개수|
|---|---:|
|main에 포함|57|
|대체됨(추정)|38|
|정리(1차)|27|
|대체됨|11|
|폐기|3|
|병합 안 함|1|
|main으로 이식|1|
|보관·설계 참고|1|

|ID|원래 경로|브랜치|판정|근거|
|---|---|---|---|---|
|W001|`~/product_2026/AgentsToZ_byCS`|`main`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W002|`/tmp/atz-3236-ios-development.aSq2v6`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W003|`/tmp/atz-ios-automation-readiness`|`codex/ios-automation-readiness`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W004|`/tmp/atz-managed-mobile-rust-check.9UjVbL`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W005|`/tmp/atz-managed-session-ids`|`codex/managed-session-ids`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W006|`/tmp/atz-managed-session-incomplete-inventory`|`codex/managed-session-incomplete-inventory`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W007|`/tmp/atz-mobile-id-mac-release.CrEJ3S`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W008|`/tmp/atz153-voice-replay.EVpTgZ/wt`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 4개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W009|`/tmp/atz153-voice-windows-route.kpu5Vn/wt`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 1개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W010|`/tmp/atz159-agy-context-guard`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 1개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W011|`/tmp/atz159-agy-external-compact.4EsiMv`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W012|`/tmp/atz159-agy-long-submit-fix.VU7b4N`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W013|`/tmp/atz159-agy-model-panel-guard.9XcaOP`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W014|`/tmp/atz159-agy-orca-effort-dev`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W015|`/tmp/atz159-agy-orca-followup`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W016|`/tmp/atz159-agy-stop-source`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 5개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W017|`/tmp/atz159-agy-v2-turn`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 8개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W018|`/tmp/atz159-artifact-pin-preflight.JvN4Kn`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W019|`/tmp/atz159-claude-commit-preview.5XZjONd2`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 7개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W020|`/tmp/atz159-claude-desktop-effort-evidence`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W021|`/tmp/atz159-claude-latest-preview.IcL664Ie`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W022|`/tmp/atz159-codex-compact-pressure`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W023|`/tmp/atz159-compaction-per-conversation`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W024|`/tmp/atz159-current-main-integration.bAutKsSN`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 2개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W025|`/tmp/atz159-draft-personas.w8aUdTJQ`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W026|`/tmp/atz159-effort-explicit-exclusions`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W027|`/tmp/atz159-effort-webkit.XeLc68R1`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 4개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W028|`/tmp/atz159-explicit-clear.zW8EsY`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W029|`/tmp/atz159-external-combined-effort-dev`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W030|`/tmp/atz159-external-compaction-and-clear.LVLZHC`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 3개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W031|`/tmp/atz159-external-compaction-consent.1YVi1C`|`HEAD`|대체됨|externalSavedCompactionEnabled가 main에 agent 인자형으로 존재|
|W032|`/tmp/atz159-hermes-external-compact.mu0kYm`|`HEAD`|대체됨|externalHermesCompaction이 main에 존재|
|W033|`/tmp/atz159-hermes-local-reopen.LO3F1H`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W034|`/tmp/atz159-hermes-long-input.FGiV1WfL`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W035|`/tmp/atz159-hermes-native-effort.wL82g2`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W036|`/tmp/atz159-ios-approval-integration.KMDsCg`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W037|`/tmp/atz159-ios-voc-receiver`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W038|`/tmp/atz159-ios-wda-journey.evkoZN`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W039|`/tmp/atz159-ios-wda-system-prompt.tvnASAOa`|`codex/ios-wda-system-prompt`|main에 포함|추가된 줄이 모두 main에 있음|
|W040|`/tmp/atz159-iphone-agy-claude-preview.ETtOsY`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 5개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W041|`/tmp/atz159-iphone-agy-integration.AJH5tv`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W042|`/tmp/atz159-iphone-device-fixture`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W043|`/tmp/atz159-iphone-exact-development.bFvFOY`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W044|`/tmp/atz159-iphone-mic-fixture`|`HEAD`|병합 안 함|실제 iPhone 점검의 LAN·CSP·터미널·테스터 검사 172줄을 지우고 마이크 확인으로 바꾼 일회성 진단본. 병합하면 기존 실기 점검이 약해진다|
|W045|`/tmp/atz159-live-paseo-provider`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W046|`/tmp/atz159-live-voc-activity-combined.UEY8ugmi`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W047|`/tmp/atz159-live-voc-activity-personas.tozeEtPH`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W048|`/tmp/atz159-live-voc-activity.L5JkdurE`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W049|`/tmp/atz159-live-voc-burst`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W050|`/tmp/atz159-main-signing-integration.ix4qP3Kh`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W051|`/tmp/atz159-ops-live-receipt-personas.KzPIJ2Af`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W052|`/tmp/atz159-orca-compaction-fix`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W053|`/tmp/atz159-orca-live-integration`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W054|`/tmp/atz159-orca-question-dev`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W055|`/tmp/atz159-orca-voice-receipt`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W056|`/tmp/atz159-paseo-choice`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 9개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W057|`/tmp/atz159-paseo-historical-result.QVsMTgJW`|`codex/paseo-original-result`|main에 포함|추가된 줄이 모두 main에 있음|
|W058|`/tmp/atz159-paseo-plan-choice`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 6개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W059|`/tmp/atz159-paseo-replies-personas.nXe9OaaQ`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W060|`/tmp/atz159-paseo-reply-first-user`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W061|`/tmp/atz159-paseo-result-pagination`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W062|`/tmp/atz159-paseo-shared-answer`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W063|`/tmp/atz159-paseo-voice-recovery-personas.6jsAXRyV`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W064|`/tmp/atz159-paseo-voice-recovery-quick-retry.Ay8D7KPh`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W065|`/tmp/atz159-portal-test-fix.NusMXo17/wt`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 4개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W066|`/tmp/atz159-rooms-integration.fuC5WR`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W067|`/tmp/atz159-tailnet-mobile-receipt.IXtzZay4`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W068|`/tmp/atz159-tailnet-personas.nl0Xpu6l`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W069|`/tmp/atz159-tailnet-windows.FjPOvIqG`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 7개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W070|`/tmp/atz159-team-dirty-receipt.9LTf09`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W071|`/tmp/atz159-voc-hermes-combined.JfFyRSA6`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W072|`/tmp/atz159-voc-hermes-final-personas.ATqyh7rg`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 2개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W073|`/tmp/atz159-voc-hermes-personas.xZF9c7vu`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W074|`/tmp/atz159-voc-publication.tE7Pstou`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W075|`/tmp/atz159-voc-shared-stage.27KiNx`|`HEAD`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W076|`/tmp/atz159-voice-integration-preview.uutrJDBA`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 7개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W077|`/tmp/atz159-voice-ops-recovery-personas.Kpywjbui`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W078|`/tmp/atz159-voice-question-snapshot`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 8개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W079|`/tmp/atz159-voice-screen-choice`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 6개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W080|`/tmp/atz159-voice-voc-early-report`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W081|`/tmp/atz159-win-mapped-image`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W082|`/tmp/atz159-win-sidecar-lease`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W083|`/tmp/atz159-win-sidecar-pinning`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W084|`/tmp/atz159-win-signing`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 10개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W085|`/tmp/atz159-win-signing-preflight.ihSLQaHS`|`codex/windows-ops-signing-preflight`|main으로 이식|PR #170 (`a5f3e5eb`). main의 서명 사전 점검과 별개로, OPS 수신 빌드 입력(커뮤니티·서명 설정·게시자 지문·공개 커밋)을 빌드 전에 확인한다|
|W086|`/tmp/atz159-win-staged-signing`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 6개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W087|`/tmp/atz159-win-store-codex`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 4개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W088|`/tmp/atz159-win-team-order.Hjf9R2`|`HEAD`|대체됨|main `6a0561579`가 같은 문제를 다른 방식(argv 유지 + Codex 대화 기록 확인 후 후속 입력)으로 해결. 둘을 함께 넣으면 메커니즘이 겹친다|
|W089|`/tmp/atz159-windows-authority-console`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 7개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W090|`/tmp/atz159-windows-authority-directory`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W091|`/tmp/atz159-windows-authority-handler`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 3개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W092|`/tmp/atz159-windows-authority-listener`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 24개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W093|`/tmp/atz159-windows-authority-registration`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 22개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W094|`/tmp/atz159-windows-authority-service`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 21개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W095|`/tmp/atz159-windows-authority-store`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 21개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W096|`/tmp/atz159-windows-authority-transport`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 12개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W097|`/tmp/atz159-windows-component-authority`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W098|`/tmp/atz159-windows-component-tpm`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 4개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W099|`/tmp/atz159-windows-main-peer`|`HEAD`|대체됨|greetWindowsMainPipe가 main에 존재|
|W100|`/tmp/atz159-windows-main-pipe`|`HEAD`|대체됨|greetWindowsMainPipe가 main에 존재|
|W101|`/tmp/atz159-windows-main-publisher`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 1개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W102|`/tmp/atz159-windows-ops-bootstrap`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 8개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W103|`/tmp/atz159-windows-ops-enrollment`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W104|`/tmp/atz159-windows-ops-enrollment-proof`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W105|`/tmp/atz159-windows-ops-issuer-request`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W106|`/tmp/atz159-windows-ops-peer-route`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W107|`/tmp/atz159-windows-ops-restart`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W108|`/tmp/atz159-windows-ops-route`|`HEAD`|main에 포함|추가된 줄이 모두 main에 있음|
|W109|`~/.codex/worktrees/atz-153-antigravity-composer`|`codex/153-antigravity-composer`|main에 포함|추가된 줄이 모두 main에 있음|
|W110|`~/.codex/worktrees/atz-153-baseline-20261127`|`codex/153-native-window-occupancy-20261127`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W111|`~/.codex/worktrees/atz-153-desktop-receipt-fence`|`codex/153-desktop-receipt-fence`|대체됨(추정)|main에 그대로 없는 줄 3개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W112|`~/.codex/worktrees/atz-153-resume-20261127`|`codex/153-resume-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W113|`~/.codex/worktrees/atz-browser-device-merge-20261126`|`codex/browser-device-merge-20261126`|main에 포함|추가된 줄이 모두 main에 있음|
|W114|`~/.codex/worktrees/atz-computer-use-orca-20261118`|`codex/computer-use-orca-consent-20261118`|폐기|2026-11-30 사용자 결정. JEV 외부 판정 모델 경로는 채택하지 않고 도우미 워크룸 방식을 유지. 체크포인트 참조는 유지|
|W115|`~/.codex/worktrees/atz-device1-mcp-20261112`|`codex/device1-mcp-input-20261112`|대체됨|humanEvidence 경계가 main ScopedCapture에 존재|
|W116|`~/.codex/worktrees/atz-routing-verify-6cd7`|`HEAD`|폐기|2026-11-30 사용자 결정. W114와 같은 JEV 사본. 체크포인트 참조는 유지|
|W117|`~/.codex/worktrees/codex-windows-ops-2732`|`codex/codex-windows-ops-20261111`|대체됨|main이 REMOTE_SENDER_UNSUPPORTED로 비-Mac 송신을 거절|
|W118|`~/.codex/worktrees/computer-use-core/AgentsToZ_byCS`|`codex/computer-use-core-20261026`|main에 포함|추가된 줄이 모두 main에 있음|
|W119|`~/.codex/worktrees/r2-handoff-20261110/AgentsToZ_byCS`|`codex/r2-handoff-20261110`|대체됨|같은 문제를 main이 11-15에 다시 구현(bfa5f127b·b4dc0061a)|
|W120|`~/.codex/worktrees/weekly-usage-stop/AgentsToZ_byCS`|`HEAD`|대체됨|커뮤니티 공유 규칙 — 현행 정책(개인 선호는 이 기기에만)과 반대 방향|
|W121|`~/.codex/worktrees/workroom-team-integration/AgentsToZ_byCS`|`HEAD`|대체됨(추정)|main에 그대로 없는 줄 3개 — 핵심 식별자는 main에 있어 이전 중간본으로 판단|
|W122|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/ios-1557`|`HEAD`|대체됨|빌드 번호·pbxproj만 다름|
|W123|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/qr-remote-direct`|`leftover/qr-remote-direct`|보관·설계 참고|10-25 직접 연결 제안. 신호 계약만 있고 직접 전송은 미구현(메뉴도 「준비 단계」). 제품 결정 전까지 보관|
|W124|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-1`|`worktree-wf_d0f27521-d63-1`|main에 포함|추가된 줄이 모두 main에 있음|
|W125|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-2`|`worktree-wf_d0f27521-d63-2`|main에 포함|추가된 줄이 모두 main에 있음|
|W126|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-3`|`worktree-wf_d0f27521-d63-3`|main에 포함|추가된 줄이 모두 main에 있음|
|W127|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-4`|`worktree-wf_d0f27521-d63-4`|main에 포함|추가된 줄이 모두 main에 있음|
|W128|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-5`|`worktree-wf_d0f27521-d63-5`|대체됨|scope-request-approval 경로가 main에 존재|
|W129|`~/product_2026/AgentsToZ_byCS/.claude/worktrees/wf_d0f27521-d63-6`|`worktree-wf_d0f27521-d63-6`|main에 포함|추가된 줄이 모두 main에 있음|
|W130|`~/product_2026/AgentsToZ_byCS/worktrees/mobile-community-unify-20261117`|`codex/mobile-community-unify-20261117`|폐기|2026-11-30 사용자 결정. 인계문상 미완료이고 main은 방 기능(#165·#166)으로 진행. 체크포인트 참조는 유지|
|W131|`~/product_2026/atz-153-codex-account-close-20261127`|`codex/153-codex-account-close-20261127`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W132|`~/product_2026/atz-153-codex-saved-compaction-20261127`|`codex/153-codex-saved-compaction-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W133|`~/product_2026/atz-153-external-hermes-model-20261127`|`codex/153-external-hermes-model-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W134|`~/product_2026/atz-153-hermes-provider-20261127`|`codex/153-hermes-provider-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W135|`~/product_2026/atz-153-live-voice-diagnostics-20261127`|`codex/153-live-voice-diagnostics-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W136|`~/product_2026/atz-153-orca-conversation-scope-20261127`|`codex/153-orca-conversation-scope-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W137|`~/product_2026/atz-153-team-live-reports-20261127`|`codex/153-team-live-reports-20261127`|정리(1차)|원격 포함 또는 트리 동등 — cleanup.jsonl|
|W138|`~/product_2026/atz-153-voc-usage-diagnostics-20261127`|`codex/153-voc-usage-diagnostics-20261127`|main에 포함|추가된 줄이 모두 main에 있음|
|W139|`~/product_2026/atz-153-voice-routing-20261127`|`codex/153-voice-routing-20261127`|main에 포함|추가된 줄이 모두 main에 있음|

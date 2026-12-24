# shellcheck shell=bash
# scripts/tart/j1-steps.sh — the J1-UI click path after install (sourced by j1-ui.sh; uses its vnc/see/press helpers).
# J-0..J-3 were worked out in the explore run of 2026-12-18 on build 4611 (Korean app UI, English macOS); J-4..J-6 follow
# the 「기기·동기화」 labels of the next build and have not been run in a VM yet. Every click target is a
# visible text label located by OCR; nothing is typed into the app and no sign-in is started.
# shellcheck disable=SC2154  # SHOTS, ATZ_RUN_DIR, PY, HERE come from j1-ui.sh

j1_jargon() { # stdin: screen-text JSON -> {"term": count} over the OCR lines (jargon outside 「고급」, PLAN §7)
  python3 -c '
import json, re, sys
lines = json.load(sys.stdin)["lines"]
text = "\n".join(lines)
terms = {"anon key": r"anon", "service_role": r"service_role", "SQL": r"\bSQL\b", "CLI": r"\bCLI\b", "UUID": r"UUID",
         "ref": r"\bref\b", "RLS": r"\bRLS\b", "Dashboard": r"Dashboard", "Redirect URL": r"Redirect", "Vercel": r"Vercel"}
print(json.dumps({k: len(re.findall(p, text)) for k, p in terms.items()}))'
}

j1_steps() {
  local res lines
  # J-2: on first launch the 아젠투지 헬프데스크 modal covers the window
  atz_begin J-2
  if vnc wait-text "설치와 사용을 한 단계씩 도와드려요" --timeout 8 --no-zoom >/dev/null 2>&1; then
    vnc key esc >/dev/null
    sleep 1.5
    res="$(vnc screen-text "$SHOTS/J-2-helpdesk-closed.png")"
    if grep -q '설치와 사용을 한 단계씩 도와드려요' <<<"$res"; then
      atz_end J-2 "close the first-launch helpdesk" fail substitute "Esc did not close the modal" "$res" "$SHOTS/J-2-helpdesk-closed.png"
      return 1
    fi
    ATZ_CLICKS=1
    atz_end J-2 "close the 아젠투지 헬프데스크 modal that opens on first launch" pass substitute \
      "Esc key stands in for clicking the modal's X (an icon without a text label)" "$res" "$SHOTS/J-2-helpdesk-closed.png"
  else
    atz_end J-2 "close the first-launch helpdesk" skip real "no helpdesk modal on this launch" ""
  fi
  press J-3 "open 앱 설정 (bottom of the sidebar)" "앱 설정" --exact --timeout 20 || return 1
  press J-4 "open the 기기·동기화 tab" "기기·동기화" --exact --timeout 15 || return 1
  press J-5 "press 「동기화 시작」" "동기화 시작" --exact --timeout 15 || return 1

  # J-6: end state — one program and one browser sign-in, no SQL or keys. Stop here: no sign-in, nothing typed.
  atz_begin J-6
  vnc wait-text "연결 프로그램" --timeout 20 --no-zoom >/dev/null 2>&1 || true
  res="$(vnc screen-text "$SHOTS/J-6-sync-start.png")"
  lines="$(python3 -c 'import json,sys; print("\n".join(json.load(sys.stdin)["lines"]))' <<<"$res")"
  if grep -Eq '연결 ?프로그램' <<<"$lines" && ! grep -Eq '\bSQL\b|anon|service_role' <<<"$lines"; then
    atz_end J-6 "end state: 「동기화 시작」 asks for one program and one sign-in — stopped before any sign-in" pass real \
      "automatic start reached without SQL or keys on screen" \
      "{\"screen\":$res,\"jargonVisible\":$(j1_jargon <<<"$res")}" "$SHOTS/J-6-sync-start.png"
  else
    atz_end J-6 "end state: automatic start" fail real "「연결 프로그램」 step not recognised, or SQL/keys are on screen" "$res" \
      "$SHOTS/J-6-sync-start.png"
    return 1
  fi
}

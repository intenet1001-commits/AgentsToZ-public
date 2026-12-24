#!/usr/bin/env bash
# scripts/tart/j1-ui.sh [--dmg PATH] [--explore] [--keep-vm] — baseline journey J1-UI on a fresh clone of atz-g0:
# install the public DMG like a downloaded copy, first launch, then 앱 설정 → 데이터 → … until a Supabase sign-in screen
# or the manual SQL wizard appears. Stops before any real sign-in (nothing is typed into any sign-in form).
#   --explore   stop after the first screen and keep the VM running (to work out the click path by hand)
#   --keep-vm   do not delete the run clone at the end
# Receipt: $ATZ_SCRATCH/runs/j1-<time>/receipt.json (every step: pass/fail, real/substitute, timings, screenshots).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/tart/lib.sh
source "$HERE/lib.sh"

DMG=""; EXPLORE=0; KEEP=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dmg) DMG="$2"; shift 2 ;;
    --explore) EXPLORE=1; KEEP=1; shift ;;
    --keep-vm) KEEP=1; shift ;;
    *) atz_die "unknown option $1" 2 ;;
  esac
done
if [[ -z "$DMG" ]]; then DMG="$(ls -t "$ATZ_SCRATCH"/dmg/*.dmg 2>/dev/null | head -1 || true)"; fi
[[ -f "$DMG" ]] || atz_die "no DMG (pass --dmg PATH; build one with scripts/tart/build-public-dmg.sh)" 2
[[ "$(atz_vm_state "$ATZ_GOLDEN")" == stopped ]] || atz_die "golden $ATZ_GOLDEN missing or not stopped (scripts/tart/golden-g0.sh)" 3

STAMP="$(date +%Y%m%d-%H%M%S)"
RUN_ID="j1-$STAMP"
VM="atz-j1-$STAMP"
export ATZ_RUN_DIR="$ATZ_SCRATCH/runs/$RUN_ID"
SHOTS="$ATZ_RUN_DIR/shots"; mkdir -p "$SHOTS"
VMSH="$HERE/vm.sh"
PY="$ATZ_VENV/bin/python"
vnc() { "$PY" "$HERE/vnc.py" --url-file "$("$VMSH" vnc "$VM")" "$@"; }
g() { "$VMSH" exec "$VM" "$1"; }

# ---------- artifact facts (from the build receipt when there is one) ----------
dmg_sha="$(atz_sha256 "$DMG")"
build_receipt="$(grep -l "$dmg_sha" "$ATZ_SCRATCH"/dmg/build-receipt-*.json 2>/dev/null | head -1 || true)"
artifact_json="$(python3 - "$DMG" "$dmg_sha" "$build_receipt" <<'PY'
import json, sys
dmg, sha, receipt = sys.argv[1:]
out = {"dmg": dmg, "dmgSha256": sha}
if receipt:
    r = json.load(open(receipt))
    for k in ("buildNumber", "sourceSha", "releaseSourceStatus", "notaryMode", "spctlDmg", "staplerDmg", "communityConfigBaked", "dmgMarker"):
        out[k] = r.get(k)
    out["notarized"] = r.get("notaryMode") in ("api-key", "keychain-profile")
    out["buildReceipt"] = receipt
print(json.dumps(out))
PY
)"
export ATZ_DMG_NOTARIZED
ATZ_DMG_NOTARIZED="$(python3 -c 'import json,sys; print(1 if json.loads(sys.argv[1]).get("notarized", True) else 0)' "$artifact_json")"

atz_receipt init --run-id "$RUN_ID" --journey "J1-UI baseline (install -> first launch -> 앱 설정 -> 데이터 -> sign-in screen)" >/dev/null
atz_receipt set "artifact=$artifact_json" "image.ref=$ATZ_IMAGE" "image.digest=${ATZ_IMAGE##*@}" "vm.name=$VM" \
  "vm.golden=$ATZ_GOLDEN" "vm.cpu=$ATZ_CPU" "vm.memoryMB=$ATZ_MEMORY_MB" "vm.display=$ATZ_DISPLAY" \
  "vm.net=nat (default shared)" "vm.input=Virtualization.framework VNC (hardware-level)" "tart.version=$("$TART" --version)" \
  "host.dfBefore=$(atz_df_line)" "harness.ocr=Apple Vision VNRecognizeTextRequest ko-KR+en-US (no AI)" >/dev/null

cleanup() {
  local rc=$?
  if (( KEEP == 0 )) && atz_vm_exists "$VM"; then
    "$VMSH" delete "$VM" >"$ATZ_RUN_DIR/cleanup.txt" 2>&1 || true
    atz_receipt set "cleanup=$(tail -1 "$ATZ_RUN_DIR/cleanup.txt" | sed 's/^cleanup-receipt //')" >/dev/null 2>&1 || true
  fi
  atz_receipt set "host.dfAfter=$(atz_df_line)" >/dev/null 2>&1 || true
  if (( rc != 0 )); then atz_receipt finish --status fail >/dev/null 2>&1 || true; fi
  exit "$rc"
}
trap cleanup EXIT

# see ID TITLE NOTE: screenshot + OCR of what the person sees now
see() {
  local id=$1 title=$2 note=$3 shot="$SHOTS/$1.png" res
  atz_begin "$id"
  res="$(vnc screen-text "$shot")"
  atz_end "$id" "$title" pass real "$note" "$res" "$shot"
}
# press ID TITLE TEXT [vnc click-text options]: OCR-locate TEXT, click it, record before/after + what is visible after
press() {
  local id=$1 title=$2 text=$3; shift 3
  local res lines
  atz_begin "$id"
  if ! res="$(vnc click-text "$text" --evidence "$SHOTS" --name "$id" "$@")"; then
    atz_end "$id" "$title" fail real "'$text' not found on screen" "$res" "$SHOTS/$id.notfound.png"
    return 1
  fi
  lines="$("$PY" "$HERE/vnc.py" ocr "$SHOTS/$id.after.png" | python3 -c 'import json,sys; print(json.dumps([i["text"] for i in json.load(sys.stdin)["items"]], ensure_ascii=False))')"
  ATZ_CLICKS=1
  atz_end "$id" "$title" pass real "clicked '$text' (OCR-located)" "{\"click\":$res,\"visibleAfter\":$lines}" \
    "$SHOTS/$id.before.png" "$SHOTS/$id.after.png"
}

# ---------- J-0: fresh clone of the golden, headless boot ----------
atz_begin J-0
"$VMSH" clone "$ATZ_GOLDEN" "$VM"
"$VMSH" start "$VM"
g 'pkill -x Terminal; killall "System Settings"; true' >/dev/null 2>&1 || true
atz_end J-0 "fresh clone of $ATZ_GOLDEN, headless boot, VNC + SSH ready" pass real \
  "Terminal/System Settings windows restored at login are closed first (harness tidy)" "{\"ip\":\"$("$VMSH" ip "$VM")\",\"df\":\"$(atz_df_line)\"}"

# ---------- I-1..I-6: install like a downloaded copy, first launch, sidecar ready ----------
"$HERE/install-app.sh" "$VM" "$DMG"

# ---------- J-1: the first screen the person sees ----------
atz_begin J-1
vnc wait-text "헬프데스크" --timeout 60 --no-zoom >/dev/null 2>&1 || true
sleep 3
res="$(vnc screen-text "$SHOTS/J-1-first-screen.png")"
atz_end J-1 "first screen after launch" pass real "what the person sees first" "$res" "$SHOTS/J-1-first-screen.png"

if (( EXPLORE == 1 )); then
  atz_receipt finish --status blocked >/dev/null
  atz_log "explore mode: VM $VM left running; VNC URL file $("$VMSH" vnc "$VM"); run dir $ATZ_RUN_DIR"
  exit 0
fi

# ---------- J-2..: 앱 설정 -> 데이터 -> app data storage -> sign-in screen (path from the explore run) ----------
# shellcheck source=scripts/tart/j1-steps.sh
source "$HERE/j1-steps.sh"
j1_steps

atz_receipt finish --status pass

#!/usr/bin/env bash
# scripts/tart/golden-g0.sh [--rebuild] — make the stopped golden VM atz-g0 from the pinned Tahoe vanilla image with
# Gatekeeper ON, proven by an unsigned, quarantined canary app that spctl must reject (before: accepted because the
# stock image disables assessments). Also installs the harness SSH key, checks the VNC path, and reboots once to prove
# the Gatekeeper setting persists. Receipt: $ATZ_SCRATCH/runs/g0-<time>/receipt.json.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/tart/lib.sh
source "$HERE/lib.sh"

VM="$ATZ_GOLDEN"
REBUILD=0; [[ "${1:-}" == --rebuild ]] && REBUILD=1
RUN_ID="g0-$(date +%Y%m%d-%H%M%S)"
export ATZ_RUN_DIR="$ATZ_SCRATCH/runs/$RUN_ID"
mkdir -p "$ATZ_RUN_DIR/shots"
VMSH="$HERE/vm.sh"
PY="$ATZ_VENV/bin/python"
g() { "$VMSH" exec "$VM" "$1"; }
STEP_T0=0
begin() { STEP_T0="$(atz_now_ms)"; atz_log "[$1] begin"; }
# end ID TITLE STATUS MARKER NOTE [DATA_JSON] [SHOT...]
end() {
  local id=$1 title=$2 status=$3 marker=$4 note=$5 data=${6:-}; shift 6 || shift $#
  local args=(step --id "$id" --title "$title" --status "$status" --marker "$marker" --started-ms "$STEP_T0"
    --ended-ms "$(atz_now_ms)" --note "$note")
  [[ -n "$data" ]] && args+=(--data "$data")
  local s; for s in "$@"; do args+=(--shot "$s"); done
  atz_receipt "${args[@]}" >/dev/null
  atz_log "[$id] $status ($marker) $note"
}
fail_run() { atz_receipt finish --status "${2:-fail}" >/dev/null || true; atz_die "$1" 1; }
json_str() { python3 -c 'import json,sys; print(json.dumps(sys.stdin.read().strip()))'; }

atz_receipt init --run-id "$RUN_ID" --journey G0-golden >/dev/null
atz_receipt set "image.ref=$ATZ_IMAGE" "image.digest=${ATZ_IMAGE##*@}" "vm.name=$VM" "vm.cpu=$ATZ_CPU" \
  "vm.memoryMB=$ATZ_MEMORY_MB" "vm.display=$ATZ_DISPLAY" "vm.net=nat (default shared; Softnet needs sudo)" \
  "vm.graphics=headless --no-graphics + --vnc-experimental" "tart.version=$("$TART" --version)" \
  "host.dfBefore=$(atz_df_line)" "harness.scriptsSha256=$(cat "$HERE"/*.sh "$HERE"/*.py "$HERE"/*.swift "$HERE"/*.exp | shasum -a 256 | cut -c1-16)"

# ---- G0-1 clone ----
begin G0-1
if atz_vm_exists "$VM"; then
  (( REBUILD == 1 )) || fail_run "$VM already exists (use --rebuild to replace it)" blocked
  "$VMSH" delete "$VM" --golden
fi
"$VMSH" clone image "$VM" || fail_run "clone failed"
end G0-1 "clone pinned image -> $VM, set cpu/memory/display" pass real "tart clone from the local OCI cache (APFS copy-on-write)" \
  "{\"df\":\"$(atz_df_line)\"}"

# ---- G0-2 boot ----
begin G0-2
"$VMSH" start "$VM" || fail_run "boot failed"
end G0-2 "headless boot with Virtualization.framework VNC; VNC URL parsed; IP; SSH port" pass real \
  "tart run --no-graphics --vnc-experimental --no-audio --no-clipboard (default NAT)" "{\"ip\":\"$("$VMSH" ip "$VM")\"}"

# ---- G0-3 ssh key ----
begin G0-3
"$VMSH" bootstrap-ssh "$VM" || fail_run "ssh bootstrap failed"
mode="$(cat "$ATZ_VMSTATE/$VM.exec")"
end G0-3 "install harness SSH key (guest agent absent in vanilla -> SSH via expect)" pass real \
  "public default login typed once into the VM's sshd by ssh-bootstrap.exp; later commands use the key" "{\"execMode\":\"$mode\"}"

# ---- G0-4 guest facts ----
begin G0-4
facts="$(g 'sw_vers; echo arch=$(uname -m); echo user=$(id -un); echo console=$(stat -f %Su /dev/console); echo locale=$(defaults read -g AppleLocale 2>/dev/null); csrutil status 2>/dev/null | head -1; pmset -g | grep -E "^ (sleep|displaysleep)"')"
end G0-4 "guest facts" pass real "macOS version, console user (auto-login), locale" "{\"facts\":$(printf '%s' "$facts" | json_str)}"

# ---- G0-5 VNC capture probe (P1) ----
begin G0-5
shot="$ATZ_RUN_DIR/shots/G0-5-desktop.png"
if "$PY" "$HERE/vnc.py" --url-file "$("$VMSH" vnc "$VM")" screen-text "$shot" >"$ATZ_RUN_DIR/G0-5.json"; then
  end G0-5 "VNC framebuffer capture + OCR of the guest desktop" pass real "headless guest still has a display (probe P1)" \
    "$(cat "$ATZ_RUN_DIR/G0-5.json")" "$shot"
else
  end G0-5 "VNC framebuffer capture + OCR of the guest desktop" fail real "vnc.py failed: $(head -c 300 "$ATZ_RUN_DIR/G0-5.json")" "" 
  fail_run "VNC probe failed"
fi

# ---- G0-6 canary + Gatekeeper state before ----
begin G0-6
canary="$ATZ_RUN_DIR/canary"; rm -rf "$canary"; mkdir -p "$canary/AtzCanary.app/Contents/MacOS"
printf 'int main(void){return 0;}\n' | xcrun clang -x c - -o "$canary/AtzCanary.app/Contents/MacOS/AtzCanary"
codesign --remove-signature "$canary/AtzCanary.app/Contents/MacOS/AtzCanary"
cat >"$canary/AtzCanary.app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>AtzCanary</string>
<key>CFBundleIdentifier</key><string>dev.atz.tart.canary</string>
<key>CFBundleName</key><string>AtzCanary</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
</dict></plist>
PLIST
(cd "$canary" && ditto -c -k --keepParent AtzCanary.app AtzCanary.zip)
"$VMSH" copy-to "$VM" "$canary/AtzCanary.zip" /Users/admin/Downloads/AtzCanary.zip
qline='0083;'"$(printf '%x' "$(date +%s)")"';Safari;'"$(uuidgen)"
before="$(g "cd ~/Downloads && rm -rf AtzCanary.app && ditto -x -k AtzCanary.zip . && rm AtzCanary.zip && find AtzCanary.app -exec xattr -w com.apple.quarantine '$qline' {} \\; && echo quarantine=\$(xattr -p com.apple.quarantine AtzCanary.app | cut -d';' -f1,3) && echo status=\$(spctl --status) && spctl -a -vv AtzCanary.app 2>&1; echo spctl_exit=\$?")"
end G0-6 "unsigned quarantined canary; Gatekeeper state of the stock image" pass real \
  "quarantine written with xattr in the browser record shape (flags 0083, agent Safari)" "{\"before\":$(printf '%s' "$before" | json_str)}"

# ---- G0-7 enable Gatekeeper ----
begin G0-7
status_after="$(g 'sudo /usr/sbin/spctl --global-enable 2>&1; spctl --status')"
if ! grep -q 'assessments enabled' <<<"$status_after"; then
  end G0-7 "sudo spctl --global-enable" fail real "status: $status_after" ""; fail_run "Gatekeeper did not turn on"
fi
end G0-7 "sudo spctl --global-enable" pass real "spctl --status: assessments enabled" "{\"status\":$(printf '%s' "$status_after" | json_str)}"

# ---- G0-7b "Allow applications from: App Store & Known Developers" (the default of a new Mac) ----
# `spctl --global-enable` alone leaves the stock image at "App Store" only (Developer ID rules disabled in the
# SIP-protected policy DB; `spctl --enable --label` is "no longer supported" on macOS 26), which rejects every notarized
# Developer ID app. A person changes it in System Settings; so does the harness, through VNC. The VM's public default
# password is typed only into the VM's own macOS authentication dialog (owner-approved).
begin G0-7b
URLF="$("$VMSH" vnc "$VM")"
vnc() { "$PY" "$HERE/vnc.py" --url-file "$URLF" "$@"; }
g 'pkill -x Terminal; killall "System Settings" 2>/dev/null; sleep 1; open "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security"' || true
sleep 4
if ! vnc wait-text "Allow applications from" --exact --timeout 8 --no-zoom >/dev/null 2>&1; then
  # the anchor did not scroll: drag the pane's scrollbar (measured 398 px right of the pane title) to the bottom
  title="$(vnc wait-text "Privacy & Security" --exact --timeout 10 --no-zoom | python3 -c 'import json,sys; m=json.load(sys.stdin)["matches"]; m=sorted(m,key=lambda i:-i["x"])[0]; print(int(m["x"]), int(m["y"]))')"
  tx="${title% *}"; ty="${title#* }"
  vnc drag $(( tx + 398 )) $(( ty + 120 )) $(( tx + 398 )) $(( ty + 620 )) >/dev/null
  vnc wait-text "Allow applications from" --exact --timeout 8 --no-zoom >/dev/null || fail_run "Security section not reachable"
fi
vnc click-text "App Store" --exact --timeout 10 --evidence "$ATZ_RUN_DIR/shots" --name G0-7b-popup >/dev/null || fail_run "popup not found"
vnc click-text "App Store & Known Developers" --exact --timeout 10 --evidence "$ATZ_RUN_DIR/shots" --name G0-7b-choice >/dev/null \
  || fail_run "menu item not found"
vnc wait-text "Enter your password to allow this." --timeout 15 --evidence "$ATZ_RUN_DIR/shots" --name G0-7b-auth-dialog >/dev/null \
  || fail_run "authentication dialog not shown"
vnc type-secret >/dev/null
vnc wait-text "Enter your password to allow this." --gone --timeout 15 >/dev/null || fail_run "authentication dialog did not close"
sleep 1
shot="$ATZ_RUN_DIR/shots/G0-7b-after.png"; vnc capture "$shot" >/dev/null
rules="$(g 'sudo sqlite3 /var/db/SystemPolicyConfiguration/SystemPolicy "select label, min(disabled), max(disabled) from authority where label in (\"Developer ID\", \"Notarized Developer ID\") group by label;"; killall "System Settings" 2>/dev/null; true')"
if grep -q '|1' <<<"$rules" || ! grep -q '^Notarized Developer ID|0|0$' <<<"$rules"; then
  end G0-7b "Allow applications from: App Store & Known Developers" fail real "policy rules still disabled: $rules" "" "$shot"
  fail_run "Developer ID rules not enabled"
fi
end G0-7b "System Settings > Privacy & Security > Allow applications from: App Store & Known Developers" pass real \
  "VNC clicks on OCR-located labels; VM public default password typed into the VM's own auth dialog (not logged)" \
  "{\"policyRules\":$(printf '%s' "$rules" | json_str)}" "$ATZ_RUN_DIR/shots/G0-7b-auth-dialog.png" "$shot"

# ---- G0-8 canary must be rejected ----
begin G0-8
after="$(g 'spctl -a -vv ~/Downloads/AtzCanary.app 2>&1; echo spctl_exit=$?')"
if grep -q 'spctl_exit=0' <<<"$after" || ! grep -q 'rejected' <<<"$after"; then
  end G0-8 "spctl -a -vv rejects the canary" fail real "$after" ""; fail_run "Gatekeeper did not reject the canary"
fi
end G0-8 "spctl -a -vv rejects the unsigned quarantined canary" pass real "Gatekeeper enforcement proven" \
  "{\"after\":$(printf '%s' "$after" | json_str)}"

# ---- G0-9 reboot: the setting persists ----
begin G0-9
g 'sudo /sbin/shutdown -r now' >/dev/null 2>&1 || true
sleep 20
ip="$("$VMSH" ip "$VM")"; t=0
until nc -z -G 3 "$ip" 22 >/dev/null 2>&1 && "$VMSH" exec "$VM" true >/dev/null 2>&1; do
  (( t < 300 )) || fail_run "guest did not come back after reboot"
  sleep 5; t=$(( t + 5 ))
done
sleep 10
persist="$(g 'spctl --status; spctl -a -vv ~/Downloads/AtzCanary.app 2>&1; echo spctl_exit=$?')"
if ! grep -q 'assessments enabled' <<<"$persist" || grep -q 'spctl_exit=0' <<<"$persist"; then
  end G0-9 "Gatekeeper still on after reboot" fail real "$persist" ""; fail_run "Gatekeeper setting did not persist"
fi
shot="$ATZ_RUN_DIR/shots/G0-9-after-reboot.png"
"$PY" "$HERE/vnc.py" --url-file "$("$VMSH" vnc "$VM")" capture "$shot" >/dev/null || true
end G0-9 "reboot; Gatekeeper still on; canary still rejected" pass real "back after ~$(( t + 30 ))s" \
  "{\"afterReboot\":$(printf '%s' "$persist" | json_str)}" "$shot"

# ---- G0-10 harness settings + tidy ----
begin G0-10
settings="$(g 'pkill -x Terminal; killall "System Settings" 2>/dev/null; rm -rf ~/Downloads/AtzCanary.app; sudo pmset -a displaysleep 0 sleep 0 >/dev/null 2>&1; defaults -currentHost write com.apple.screensaver idleTime -int 0; pmset -g | grep -E "^ (sleep|displaysleep)"; ls ~/Downloads | wc -l')"
end G0-10 "remove canary; keep the display awake for VNC driving" pass real \
  "harness setting (display/system sleep off, screen saver off) — not something a user's Mac has" \
  "{\"settings\":$(printf '%s' "$settings" | json_str)}"

# ---- G0-11 stop: atz-g0 stays as a stopped golden ----
begin G0-11
"$VMSH" stop "$VM" >"$ATZ_RUN_DIR/stop.json"
state="$(atz_vm_state "$VM")"
[[ "$state" == stopped ]] || fail_run "golden did not stop ($state)"
end G0-11 "guest shutdown; golden kept stopped" pass real "$(tail -1 "$ATZ_RUN_DIR/stop.json")" ""
atz_receipt set "host.dfAfter=$(atz_df_line)" >/dev/null
atz_receipt finish --status pass
atz_log "golden $VM ready: $ATZ_RUN_DIR/receipt.json"

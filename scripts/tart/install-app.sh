#!/usr/bin/env bash
# scripts/tart/install-app.sh atz-VM DMG — install a public DMG in a running VM the way a person installs a downloaded
# copy: the DMG lands in ~/Downloads with a browser-like quarantine record, Finder opens it, the app icon is DRAGGED onto
# the Applications icon through the VZ VNC server (OCR-located), the DMG is ejected, the app is launched with `open`,
# Gatekeeper's first-open dialog is answered with an OCR-located click, and the sidecar must answer on
# http://127.0.0.1:3001 inside the guest. Records steps I-1..I-6 into $ATZ_RUN_DIR/receipt.json.
#   ATZ_DMG_NOTARIZED=0  for a sign-only DMG: quarantine is removed before launch and the step is marked substitute.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/tart/lib.sh
source "$HERE/lib.sh"

VM="${1:-}"; DMG="${2:-}"
[[ -n "$VM" && -f "$DMG" && -n "${ATZ_RUN_DIR:-}" ]] || atz_die "usage: ATZ_RUN_DIR=<run dir> install-app.sh atz-VM DMG" 2
atz_assert_vm_name "$VM"
VMSH="$HERE/vm.sh"
PY="$ATZ_VENV/bin/python"
URLF="$("$VMSH" vnc "$VM")"
SHOTS="$ATZ_RUN_DIR/shots"; mkdir -p "$SHOTS"
NOTARIZED="${ATZ_DMG_NOTARIZED:-1}"
vnc() { "$PY" "$HERE/vnc.py" --url-file "$URLF" "$@"; }
g() { "$VMSH" exec "$VM" "$1"; }
guest() { "$VMSH" exec "$VM" "bash -s -- $*" <"$HERE/guest/install-in-guest.sh" 2>&1; }
kv() { printf '%s\n' "$1" | sed -n "s/^$2=//p" | head -1; }
section() { printf '%s\n' "$1" | awk -v s="### $2" '$0==s{on=1;next} /^### /{on=0} on'; }
ok_json() { python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.stdin.read() or "{}").get("ok") else 1)'; }

name="$(basename "$DMG")"
sha="$(atz_sha256 "$DMG")"
qrecord="0083;$(printf '%x' "$(date +%s)");Safari;$(uuidgen)"

# ---- I-1: the DMG arrives in ~/Downloads with a browser-like quarantine record ----
atz_begin I-1
"$VMSH" copy-to "$VM" "$DMG" "/Users/admin/Downloads/$name"
got="$(g "cd ~/Downloads && xattr -w com.apple.quarantine '$qrecord' '$name' && shasum -a 256 '$name' | cut -c1-64")"
if [[ "$got" != "$sha" ]]; then
  atz_end I-1 "DMG into ~/Downloads" fail substitute "sha256 mismatch in guest ($got)" ""; exit 1
fi
atz_end I-1 "DMG into ~/Downloads with a browser-like quarantine record" pass substitute \
  "scp + xattr (flags 0083, agent Safari, random UUID) stand in for a browser download: no QuarantineEvents row or URL" \
  "{\"dmg\":\"$name\",\"sha256\":\"$sha\"}"

# ---- I-2: Gatekeeper's verdict on the quarantined DMG ----
atz_begin I-2
out="$(guest assess "'$name'")" || true
dmg_spctl="$(section "$out" dmg_spctl)"
status=pass; grep -q 'accepted' <<<"$dmg_spctl" || status=fail
atz_end I-2 "spctl -a -vv -t open on the quarantined DMG" "$status" real "$(printf '%s' "$dmg_spctl" | head -2 | tr '\n' ' ')" \
  "{\"dmgQuarantine\":\"$(kv "$out" dmg_quarantine)\",\"spctl\":$(printf '%s' "$dmg_spctl" | atz_json_str)}"
[[ "$status" == pass || "$NOTARIZED" == 0 ]] || exit 1

# ---- I-3: Finder opens the DMG; the app icon is dragged onto Applications; the DMG is ejected ----
atz_begin I-3
g "open ~/Downloads/'$name'"
mounted="$(guest mounted)" || true
drag="$(vnc dmg-drag AgentsToZ_byCS --timeout 60 --evidence "$SHOTS" --name I-3-dmg-window || true)"
marker=real; how="Finder drag (VNC mouse down/move/up on OCR-located icons)"
if ok_json <<<"$drag"; then
  copied="$(guest after-copy "'$qrecord'")" || true
else
  marker=substitute; how="Finder drag failed; fallback hdiutil+ditto (no Finder copy: macOS translocates the app)"
  copied="$(guest ditto "'$name'" "'$qrecord'")" || true
fi
printf '%s\n%s\n%s\n' "$mounted" "$drag" "$copied" >"$ATZ_RUN_DIR/I-3.txt"
if [[ -z "$(kv "$copied" app_quarantine)" || "$(kv "$copied" community_config_baked)" != false ]]; then
  atz_end I-3 "install the app into /Applications" fail "$marker" "$how; copy_complete=$(kv "$copied" copy_complete) wait=$(kv "$copied" copy_wait_s)s size=$(kv "$copied" installed_size_kb)/$(kv "$copied" mounted_size_kb)KB codesign=$(kv "$copied" codesign_verify_exit) quarantine=$(kv "$copied" app_quarantine) community=$(kv "$copied" community_config_baked)" ""
  exit 1
fi
ATZ_CLICKS=1
atz_end I-3 "Finder opens the DMG; drag the app onto Applications; eject" pass "$marker" \
  "$how; 'open' of the DMG stands in for its double-click; quarantine on the installed app: $(kv "$copied" app_quarantine_source)" \
  "{\"dmgContents\":$(section "$mounted" dmg_contents | atz_json_str),\"drag\":${drag:-null},\"appQuarantine\":\"$(kv "$copied" app_quarantine)\",\"copyWaitS\":\"$(kv "$copied" copy_wait_s)\",\"installedSizeKb\":\"$(kv "$copied" installed_size_kb)\",\"mountedSizeKb\":\"$(kv "$copied" mounted_size_kb)\",\"codesignVerifyExit\":\"$(kv "$copied" codesign_verify_exit)\",\"build\":\"$(kv "$copied" app_build)\",\"communityConfigBaked\":false,\"ejected\":\"$(kv "$copied" ejected)\"}" \
  "$SHOTS/I-3-dmg-window.before.png" "$SHOTS/I-3-dmg-window.after.png"

# ---- I-4: Gatekeeper's verdict on the installed app ----
ATZ_STEP_T0="$(atz_now_ms)"
app_spctl="$(section "$copied" app_spctl)"
marker=real; note="$(printf '%s' "$app_spctl" | head -3 | tr '\n' ' ')"
if ! grep -q 'source=Notarized Developer ID' <<<"$app_spctl" || ! grep -q 'accepted' <<<"$app_spctl"; then
  if [[ "$NOTARIZED" == 0 ]]; then
    g "xattr -dr com.apple.quarantine /Applications/$ATZ_APP_NAME"
    marker=substitute; note="sign-only build rejected as expected; quarantine REMOVED so it can launch — $note"
  else
    atz_end I-4 "spctl -a -vv on the installed app" fail real "$note" ""; exit 1
  fi
fi
atz_end I-4 "spctl -a -vv on the installed app" pass "$marker" "$note" \
  "{\"spctl\":$(printf '%s' "$app_spctl" | atz_json_str),\"gatekeeper\":\"$(kv "$copied" gatekeeper)\"}"

# ---- I-5: launch with open; answer the downloaded-from-the-Internet dialog by OCR + VNC click ----
atz_begin I-5
launch_ms="$(atz_now_ms)"
g "env -i HOME=/Users/admin USER=admin LOGNAME=admin SHELL=/bin/zsh LANG=en_US.UTF-8 TMPDIR=\"\$(getconf DARWIN_USER_TEMP_DIR)\" PATH=/usr/bin:/bin:/usr/sbin:/sbin /usr/bin/open /Applications/$ATZ_APP_NAME"
if [[ "$marker" == substitute ]]; then
  atz_end I-5 "launch with open (no Gatekeeper dialog: quarantine removed)" pass substitute "sign-only build" ""
else
  res="$(vnc click-text Open --exact --prefer-lowest --timeout 120 --evidence "$SHOTS" --name I-5-gatekeeper-dialog || true)"
  printf '%s\n' "$res" >"$ATZ_RUN_DIR/I-5.json"
  if ! ok_json <<<"$res"; then
    atz_end I-5 "Gatekeeper first-open dialog" fail real "dialog with an Open button not seen within 120 s" "${res:-}" \
      "$SHOTS/I-5-gatekeeper-dialog.notfound.png"
    exit 1
  fi
  dialog_text="$("$PY" "$HERE/vnc.py" ocr "$SHOTS/I-5-gatekeeper-dialog.before.png" | python3 -c 'import json,sys; d=json.load(sys.stdin); print("\n".join(i["text"] for i in d["items"] if 380 < i["x"] < 1100 and 120 < i["y"] < 700 and len(i["text"]) > 2))')"
  ATZ_CLICKS=1
  atz_end I-5 "launch with open; Gatekeeper's downloaded-from-the-Internet dialog answered with Open" pass real \
    "button located by Vision OCR, clicked through the VZ VNC server; 'open' over SSH stands in for a Dock/Finder double-click" \
    "{\"dialogText\":$(printf '%s' "$dialog_text" | atz_json_str),\"click\":$res}" \
    "$SHOTS/I-5-gatekeeper-dialog.before.png" "$SHOTS/I-5-gatekeeper-dialog.after.png"
fi

# ---- I-6: the sidecar answers on 127.0.0.1:3001 inside the guest (one more Open click if a second prompt shows) ----
atz_begin I-6
t=0; code=""; extra_prompts=0
while (( t < 240 )); do
  code="$(g 'curl -s -m 3 -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/api/health' 2>/dev/null || true)"
  [[ "$code" =~ ^[234] ]] && break
  if (( t > 0 && t % 20 == 0 )) && vnc click-text Open --exact --prefer-lowest --timeout 2 --no-zoom \
       --evidence "$SHOTS" --name "I-6-extra-prompt-$t" >/dev/null 2>&1; then
    extra_prompts=$(( extra_prompts + 1 ))
  fi
  sleep 2; t=$(( t + 2 ))
done
ready_ms=$(( $(atz_now_ms) - launch_ms ))
proc="$(g "ps -axo command | grep -E 'AgentsToZ_byCS.app/Contents/MacOS/app\$' | grep -v grep | head -1")"
transl=false; [[ "$proc" == *AppTranslocation* ]] && transl=true
if [[ ! "$code" =~ ^[234] ]]; then
  atz_end I-6 "app sidecar answers on 127.0.0.1:3001" fail real "no answer within 240 s (last code '$code')" \
    "{\"process\":$(printf '%s' "$proc" | atz_json_str),\"extraGatekeeperPrompts\":$extra_prompts}"; exit 1
fi
ATZ_CLICKS=$extra_prompts
atz_end I-6 "app sidecar answers on 127.0.0.1:3001 inside the guest" pass real "HTTP $code ${ready_ms} ms after open" \
  "{\"httpCode\":\"$code\",\"launchToReadyMs\":$ready_ms,\"translocated\":$transl,\"extraGatekeeperPrompts\":$extra_prompts,\"process\":$(printf '%s' "$proc" | atz_json_str)}"

#!/bin/bash
# scripts/tart/guest/install-in-guest.sh — runs INSIDE the VM (stock bash 3.2), fed over SSH by install-app.sh:
#   bash -s -- MODE ARGS... < install-in-guest.sh
# Modes (each prints "key=value" lines and "### section" blocks for the receipt; nothing is launched):
#   assess DMG_NAME            quarantine record + Gatekeeper's verdict on ~/Downloads/DMG_NAME
#   mounted                    mount point and contents of the DMG that Finder opened
#   after-copy QRECORD         wait until the Finder copy in /Applications is complete, record quarantine and Gatekeeper's
#                              verdict on the installed app, then eject the DMG
#   ditto DMG_NAME QRECORD     fallback when the Finder drag failed: hdiutil attach + ditto (substitute: no Finder copy,
#                              so macOS translocates the app on launch)
set -u
mode="${1:-}"
app_name=AgentsToZ_byCS.app
app="/Applications/$app_name"

mount_point() { mount | sed -n 's#^.* on \(/Volumes/AgentsToZ[^(]*\) (.*#\1#p' | sed 's/ *$//' | head -1; }

report_app() {
  local qrecord="$1" q
  q="$(xattr -p com.apple.quarantine "$app" 2>/dev/null)"
  if [[ -n "$q" ]]; then
    echo "app_quarantine_source=propagated"
  else
    xattr -w com.apple.quarantine "$qrecord" "$app"
    echo "app_quarantine_source=explicit"
  fi
  echo "app_quarantine=$(xattr -p com.apple.quarantine "$app" 2>/dev/null | cut -d';' -f1,3)"
  echo "app_build=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Info.plist" 2>/dev/null)"
  if /usr/libexec/PlistBuddy -c 'Print :AgentsToZCommunityConfigurationV1' "$app/Contents/Info.plist" >/dev/null 2>&1; then
    echo "community_config_baked=true"
  else
    echo "community_config_baked=false"
  fi
  echo "### app_spctl"
  spctl -a -vv "$app" 2>&1
  echo "app_spctl_exit=$?"
  echo "gatekeeper=$(spctl --status 2>&1)"
}

case "$mode" in
  assess)
    dmg="$HOME/Downloads/$2"
    echo "dmg_quarantine=$(xattr -p com.apple.quarantine "$dmg" 2>/dev/null | cut -d';' -f1,3)"
    echo "### dmg_spctl"
    spctl -a -vv -t open --context context:primary-signature "$dmg" 2>&1
    echo "dmg_spctl_exit=$?"
    ;;
  mounted)
    mnt=""
    for _ in $(seq 1 60); do mnt="$(mount_point)"; [[ -n "$mnt" && -d "$mnt/$app_name" ]] && break; sleep 1; done
    [[ -n "$mnt" ]] || { echo "error=the DMG did not mount within 60 s"; exit 1; }
    echo "mount=$mnt"
    echo "mounted_size_kb=$(du -sk "$mnt/$app_name" | cut -f1)"
    echo "### dmg_contents"
    ls -la "$mnt"
    ;;
  after-copy)
    # Finder copies from the HFS+ image to APFS, so sizes need not match the mounted copy exactly (measured: 625524 KB
    # mounted vs 640128 KB installed). Complete = size stable for 3 reads, at least 90 % of the mounted size, and the
    # bundle's code-signature seal verifies (every sealed file present and intact).
    mnt="$(mount_point)"
    want="$(du -sk "$mnt/$app_name" 2>/dev/null | cut -f1)"; want="${want:-0}"
    last=""; same=0; stable=0; have=""; t=0
    for t in $(seq 1 180); do
      have="$(du -sk "$app" 2>/dev/null | cut -f1)"
      if [[ -n "$have" && "$have" == "$last" ]]; then same=$(( same + 1 )); else same=0; fi
      if (( same >= 2 )) && (( ${have:-0} * 10 >= want * 9 )); then stable=1; break; fi
      last="$have"; sleep 1
    done
    echo "copy_wait_s=$t"
    echo "installed_size_kb=${have:-0}"
    echo "mounted_size_kb=$want"
    seal="$(codesign --verify --strict "$app" 2>&1)"; seal_rc=$?
    echo "codesign_verify_exit=$seal_rc"
    [[ "$seal_rc" == 0 ]] || echo "codesign_verify=$(printf '%s' "$seal" | head -2 | tr '\n' ' ')"
    if [[ "$stable" == 1 && "$seal_rc" == 0 ]]; then echo "copy_complete=1"; else echo "copy_complete=0"; exit 1; fi
    report_app "$2"
    hdiutil detach "$mnt" -quiet >/dev/null 2>&1 || hdiutil detach "$mnt" -force -quiet >/dev/null 2>&1
    echo "ejected=$([[ -d "$mnt" ]] && echo false || echo true)"
    ;;
  ditto)
    dmg="$HOME/Downloads/$2"
    mnt="$(mount_point)"
    [[ -n "$mnt" ]] || mnt="$(hdiutil attach -nobrowse -noautoopen "$dmg" | awk -F'\t' '/\/Volumes\//{print $NF; exit}')"
    rm -rf "$app"
    ditto "$mnt/$app_name" "$app"
    echo "copy_exit=$?"
    report_app "$3"
    hdiutil detach "$mnt" -quiet >/dev/null 2>&1 || hdiutil detach "$mnt" -force -quiet >/dev/null 2>&1
    ;;
  *)
    echo "error=unknown mode '$mode'"; exit 2 ;;
esac

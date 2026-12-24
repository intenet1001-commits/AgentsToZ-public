#!/usr/bin/env bash
# scripts/tart/build-public-dmg.sh — build the PUBLIC Developer ID DMG (--without-community, no Screen push relay) of a
# git ref in a temporary detached worktree, keep only the DMG (+ its build receipt) in scratch, then remove the worktree.
#
#   scripts/tart/build-public-dmg.sh [REF]          # REF defaults to origin/main
#
# Rules (docs/claude/tart-harness.md, docs/claude/build-release.md "다른 사람에게 줄 빌드 한 줄"):
# - never builds in a shared worktree: the source is a fresh `git worktree add --detach` under scratch;
# - never builds the owner's community build (no --community-config, Supabase/portal values unset, no push relay);
# - notarizes only when credentials answer non-interactively (keychain profile check, else the App Store Connect API key
#   history read); otherwise signs only and packs the DMG itself, marked substitute in the receipt;
# - the shared cargo target keeps its state: a pre-existing app/DMG in release/bundle stops the build, the previous
#   release/developer-id receipt is restored afterwards, and this build's app/DMG are moved out of release/bundle so
#   no install/export path of the owner's app can pick the public build up.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/tart/lib.sh
source "$HERE/lib.sh"

REF="${1:-origin/main}"
REPO="${ATZ_REPO:-$HOME/product_2026/AgentsToZ_byCS}"
SRC="${ATZ_BUILD_SRC:-$ATZ_SCRATCH/baseline-src}"
OUT="${ATZ_DMG_OUT:-$ATZ_SCRATCH/dmg}"
# Default: a private cargo target under scratch, deleted after a successful build. The shared
# ~/cargo-targets/portmanager holds the owner's current app in release/bundle/macos (picked up by the owner's install
# flows) and, as of 2026-12-18, no compiled release cache — so sharing it saves nothing and risks the owner's bundle.
TARGET="${ATZ_CARGO_TARGET_DIR:-$ATZ_SCRATCH/cargo-target}"
PRIVATE_TARGET=0; [[ "$TARGET" == "$ATZ_SCRATCH/"* ]] && PRIVATE_TARGET=1
CEF="${ATZ_CEF_PATH:-$HOME/Library/Caches/agentstoz-cef-runtime-156}"
CEF_TOOLS="${ATZ_CEF_TOOLS:-$HOME/Library/Caches/agentstoz-cef-build-tools}"
CONTROL_PROFILE="${ATZ_CONTROL_PROFILE:-$HOME/.appstoreconnect/profiles/AgentsToZ_Control_Developer_ID_20261027.provisionprofile}"
NOTARY_PROFILE="${ATZ_NOTARY_PROFILE:-nhdesign-usher}"
BUILD_EXTRA_GIB="${ATZ_BUILD_EXTRA_GIB:-10}"
STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT"
LOG="$OUT/build-$STAMP.log"
STATE="$OUT/build-$STAMP.state.json"
exec > >(tee -a "$LOG") 2>&1

json_state() { python3 - "$STATE" "$@" <<'PY'
import json, os, sys
path = sys.argv[1]
data = json.load(open(path)) if os.path.exists(path) else {}
for kv in sys.argv[2:]:
    k, _, v = kv.partition('=')
    try: data[k] = json.loads(v)
    except ValueError: data[k] = v
json.dump(data, open(path, 'w'), indent=2, ensure_ascii=False)
PY
}

atz_log "build-public-dmg: ref=$REF src=$SRC target=$TARGET out=$OUT"
json_state "schema=\"atz-tart-build/v1\"" "ref=\"$REF\"" "startedAt=\"$(date -u +%FT%TZ)\"" "dfBefore=\"$(atz_df_line)\""

# 1. no concurrent cargo/tauri build (wait up to 30 min)
waited=0
while pgrep -x cargo >/dev/null || pgrep -x rustc >/dev/null || pgrep -f 'tauri build|build-macos\.ts' | grep -vq "^$$\$"; do
  (( waited < 1800 )) || atz_die "another cargo/tauri build is still running after 30 min" 3
  atz_log "another cargo/tauri build is running; waiting (${waited}s)"
  sleep 60; waited=$(( waited + 60 ))
done

# 2. disk
atz_require_free "$BUILD_EXTRA_GIB" "the public build"

# 3. the shared target must not hold an app/DMG this build would overwrite
if [[ -e "$TARGET/release/bundle/macos/$ATZ_APP_NAME" ]] || compgen -G "$TARGET/release/bundle/dmg/*.dmg" >/dev/null; then
  atz_die "$TARGET/release/bundle already holds an app or DMG; set ATZ_CARGO_TARGET_DIR to another directory" 3
fi
[[ -d "$CEF" && -d "$CEF_TOOLS/bin" ]] || atz_die "CEF SDK or build tools missing ($CEF, $CEF_TOOLS)" 3
[[ -f "$CONTROL_PROFILE" ]] || atz_die "Control provisioning profile missing: $CONTROL_PROFILE" 3

# 4. temporary detached worktree (reused only when it is exactly REF and clean)
want_sha="$(git -C "$REPO" rev-parse --verify "$REF^{commit}")"
if [[ -e "$SRC" ]]; then
  have_sha="$(git -C "$SRC" rev-parse HEAD 2>/dev/null || true)"
  dirty="$(git -C "$SRC" status --porcelain=v1 --untracked-files=all 2>/dev/null | head -3 || true)"
  git -C "$REPO" worktree list --porcelain | grep -qx "worktree $SRC" || atz_die "$SRC exists and is not a worktree of $REPO" 3
  [[ "$have_sha" == "$want_sha" && -z "$dirty" ]] || atz_die "$SRC is not a clean checkout of $REF ($have_sha)" 3
  atz_log "reusing clean detached worktree $SRC @ $want_sha"
else
  git -C "$REPO" worktree add --detach "$SRC" "$want_sha"
fi
json_state "sourceSha=\"$want_sha\""
( cd "$SRC" && bun install --frozen-lockfile )

# 5. notarization credentials: non-interactive only
notary_args=(); notary_mode=""
if ( cd "$SRC" && timeout 90 bun check-macos-notary.ts --profile "$NOTARY_PROFILE" >"$OUT/notary-check-$STAMP.json" 2>&1 ); then
  notary_args=(--notary-profile "$NOTARY_PROFILE"); notary_mode="keychain-profile"
elif python3 - <<'PY'
import json, os, subprocess, sys
home = os.path.expanduser('~')
try:
    cfg = json.load(open(f'{home}/.appstoreconnect/agentstoz-asc.json'))
    key = f"{home}/.appstoreconnect/private_keys/AuthKey_{cfg['keyId']}.p8"
    r = subprocess.run(['xcrun', 'notarytool', 'history', '--key', key, '--key-id', cfg['keyId'], '--issuer', cfg['issuerId'],
                        '--output-format', 'json'], capture_output=True, text=True, timeout=90)
    sys.exit(0 if r.returncode == 0 and 'history' in json.loads(r.stdout) else 1)
except Exception:
    sys.exit(1)
PY
then
  notary_mode="api-key"          # build-macos.ts default path (~/.appstoreconnect/agentstoz-asc.json)
else
  notary_args=(--no-notarize); notary_mode="none"
fi
atz_log "notarization credentials: $notary_mode"
json_state "notaryMode=\"$notary_mode\""

# 6. keep the previous Developer ID receipt of the shared target (the build recreates that folder)
backup=""
if [[ -d "$TARGET/release/developer-id" ]]; then
  backup="$OUT/target-backup-$STAMP/developer-id"; mkdir -p "$(dirname "$backup")"
  cp -cR "$TARGET/release/developer-id" "$backup"
  atz_log "backed up $TARGET/release/developer-id -> $backup"
fi
restore_target() {
  if [[ -n "$backup" && -d "$backup" ]]; then
    rm -rf "$TARGET/release/developer-id"
    cp -cR "$backup" "$TARGET/release/developer-id"
    atz_log "restored the previous $TARGET/release/developer-id"
  fi
}

# 7. the build (exact public recipe; --dmg added so the notarized DMG is produced; CI=true skips the Finder AppleScript)
dmg_flag=(--dmg); [[ "$notary_mode" == none ]] && dmg_flag=()   # --no-notarize refuses --dmg
build_rc=0
t0=$(atz_now_ms)
( cd "$SRC" && env -u AGENTSTOZ_SCREEN_PUSH_URL -u VITE_SUPABASE_URL -u VITE_SUPABASE_ANON_KEY -u VITE_PORTAL_URL \
    CI=true AGENTSTOZ_CARGO_TARGET_DIR="$TARGET" CEF_PATH="$CEF" PYTHONPATH="$CEF_TOOLS" PATH="$CEF_TOOLS/bin:$PATH" \
    bun build-macos.ts --embedded-browser --developer-id --without-community --no-screen-push \
      --with-control --control-profile "$CONTROL_PROFILE" ${notary_args[@]+"${notary_args[@]}"} ${dmg_flag[@]+"${dmg_flag[@]}"} ) || build_rc=$?
t1=$(atz_now_ms)
json_state "buildExitCode=$build_rc" "buildMs=$(( t1 - t0 ))"
if (( build_rc != 0 )); then
  mkdir -p "$OUT/failed-$STAMP"
  [[ -d "$TARGET/release/developer-id" ]] && cp -cR "$TARGET/release/developer-id" "$OUT/failed-$STAMP/" || true
  restore_target
  atz_die "build failed (exit $build_rc); worktree kept at $SRC for diagnosis (remove: git -C $REPO worktree remove --force $SRC)" 1
fi

# 8. collect the DMG (or pack one from the sign-only app: substitute)
mkdir -p "$OUT/devid-$STAMP"
cp "$TARGET"/release/developer-id/*.json "$OUT/devid-$STAMP/" 2>/dev/null || true
if [[ "$notary_mode" == none ]]; then
  app="$TARGET/release/not-notarized/$ATZ_APP_NAME"
  dmg_marker="substitute"
  dmg="$OUT/AgentsToZ_byCS-public-signonly-$STAMP.dmg"
  hdiutil create -volname AgentsToZ_byCS -srcfolder "$app" -ov -format UDZO "$dmg"
else
  app="$TARGET/release/bundle/macos/$ATZ_APP_NAME"
  dmg_marker="real"
  built_dmg="$(ls -t "$TARGET"/release/bundle/dmg/*.dmg | head -1)"
  dmg="$OUT/$(basename "$built_dmg")"
  ditto "$built_dmg" "$dmg"
fi
build_number="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Info.plist" 2>/dev/null || echo unknown)"
short_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist" 2>/dev/null || echo unknown)"
if /usr/libexec/PlistBuddy -c 'Print :AgentsToZCommunityConfigurationV1' "$app/Contents/Info.plist" >/dev/null 2>&1; then
  restore_target; atz_die "the built app carries AgentsToZCommunityConfigurationV1 (owner build) — it must never enter a VM" 1
fi
source_status="$(/usr/libexec/PlistBuddy -c 'Print :AgentsToZReleaseSourceStatus' "$app/Contents/Info.plist" 2>/dev/null || echo absent)"
spctl_dmg="$(spctl -a -vvv -t open --context context:primary-signature "$dmg" 2>&1 | tr '\n' ' ' || true)"
stapler_dmg="$(xcrun stapler validate "$dmg" 2>&1 | tail -1 || true)"
dmg_sha="$(atz_sha256 "$dmg")"
json_state "dmg=\"$dmg\"" "dmgSha256=\"$dmg_sha\"" "dmgMarker=\"$dmg_marker\"" "buildNumber=\"$build_number\"" \
  "shortVersion=\"$short_version\"" "releaseSourceStatus=\"$source_status\"" "communityConfigBaked=false" \
  "spctlDmg=\"${spctl_dmg//\"/\'}\"" "staplerDmg=\"${stapler_dmg//\"/\'}\""

# 9. leave the shared target as it was: move this build's app/DMG out of release/bundle, restore the old receipt
if [[ "$notary_mode" == none ]]; then rm -rf "$app"; else rm -rf "$app" "$built_dmg"; fi
restore_target

# 10. remove the temporary worktree (only the DMG stays in scratch)
if git -C "$REPO" worktree remove "$SRC" 2>/dev/null || git -C "$REPO" worktree remove --force "$SRC"; then
  atz_log "removed temporary worktree $SRC"
fi
if (( PRIVATE_TARGET == 1 )) && [[ "${ATZ_KEEP_TARGET:-0}" != 1 ]]; then
  rm -rf "$TARGET"; atz_log "removed the private cargo target $TARGET (ATZ_KEEP_TARGET=1 keeps it for the next build)"
fi
json_state "finishedAt=\"$(date -u +%FT%TZ)\"" "dfAfter=\"$(atz_df_line)\"" "worktreeRemoved=$([[ -e "$SRC" ]] && echo false || echo true)" \
  "cargoTarget=\"$TARGET\"" "cargoTargetRemoved=$([[ -e "$TARGET" ]] && echo false || echo true)"
cp "$STATE" "$OUT/build-receipt-$build_number.json"
atz_log "DONE build $build_number dmg=$dmg sha256=$dmg_sha marker=$dmg_marker"

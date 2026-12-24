#!/bin/sh
# Xcode build phase: a signed iPhone archive of the App Store or TestFlight bundle must be able to watch a Mac.
# A signed build requires an APNs entitlement and either the verified public runtime configuration or its legacy relay URL.
# The signed
# TestFlight archive is made by hand, so this gate runs inside that archive instead of relying on someone to run
# `verify-archive.ts --testflight` afterwards (which still checks the signed result before export or upload).
#
# Everything else passes untouched: simulator and Debug builds, `build` (development installs and UI tests), the
# unsigned rehearsal (CODE_SIGNING_ALLOWED=NO) and other bundles. It reads build settings and two plists (the entitlements
# and the Info.plist), nothing more.
set -eu

# `xcodebuild archive` and Xcode's Product > Archive run the install action (`-showBuildSettings archive` says archive).
case "${ACTION:-}" in
  install|archive) ;;
  *) exit 0 ;;
esac
[ "${CONFIGURATION:-}" = "Release" ] || exit 0
[ "${PLATFORM_NAME:-}" = "iphoneos" ] || exit 0
[ "${CODE_SIGNING_ALLOWED:-YES}" != "NO" ] || exit 0
case "${PRODUCT_BUNDLE_IDENTIFIER:-}" in
  com.intenet.agentstoz.mobile|com.intenet.agentstoz.mobile.testflight) ;;
  *) exit 0 ;;
esac

failed=0
entitlements="${CODE_SIGN_ENTITLEMENTS:-}"
case "$entitlements" in
  "") ;;
  /*) ;;
  *) entitlements="${SRCROOT}/${entitlements}" ;;
esac
aps=""
if [ -n "$entitlements" ] && [ -f "$entitlements" ]; then
  aps=$(/usr/libexec/PlistBuddy -c 'Print :aps-environment' "$entitlements" 2>/dev/null || true)
fi
case "$aps" in
  development|production) ;;
  *)
    echo "error: PUSH_ENTITLEMENT_MISSING: this archive has no aps-environment entitlement. Archive with AGENTSTOZ_APP_ENTITLEMENTS=App/AgentsToZMobile.push.entitlements."
    failed=1 ;;
esac

# The URL the archive will carry is Info.plist's AgentsToZScreenPushURL. The checked-in plist resolves it from the build
# setting; a sealed community snapshot (build-community's prepareIOSCommunityInfoPlist, passed as AGENTSTOZ_APP_INFO_PLIST)
# carries it literally, so the build setting alone would pass an empty sealed value and fail a sealed URL (2026-11-09).
newline='
'
info="${INFOPLIST_FILE:-}"
case "$info" in
  "") ;;
  /*) ;;
  *) info="${SRCROOT}/${info}" ;;
esac
url=""
runtime=""
workroom=""
if [ -n "$info" ] && [ -f "$info" ]; then
  # The x keeps a value's own trailing newline from being dropped by the command substitution; PlistBuddy adds one more.
  url=$(/usr/libexec/PlistBuddy -c 'Print :AgentsToZScreenPushURL' "$info" 2>/dev/null && printf x) || url=""
  url="${url%x}"
  url="${url%"$newline"}"
  runtime=$(/usr/libexec/PlistBuddy -c 'Print :AgentsToZCommunityTrustV1' "$info" 2>/dev/null || true)
  workroom=$(/usr/libexec/PlistBuddy -c 'Print :AgentsToZCommunityWorkroomPush' "$info" 2>/dev/null || true)
fi
case "$url" in
  '$(AGENTSTOZ_SCREEN_PUSH_URL)'|'${AGENTSTOZ_SCREEN_PUSH_URL}') url="${AGENTSTOZ_SCREEN_PUSH_URL:-}" ;;
esac

# Public archives resolve the relay from their signed enrollment. They must carry the runtime capability and no legacy seal.
if [ "$runtime" = "runtime" ] || [ -n "$workroom" ]; then
  if [ "${PRODUCT_BUNDLE_IDENTIFIER:-}" != "com.intenet.agentstoz.mobile" ] || [ "$runtime" != "runtime" ] ||
    [ "$workroom" != "true" ] || [ -n "$url" ] ||
    ! /usr/bin/plutil -extract AgentsToZCommunityWorkroomPush raw -expect bool -o - "$info" >/dev/null 2>&1; then
    echo "error: RUNTIME_WORKROOM_PUSH_INVALID: the public archive needs its runtime Workroom push capability and no fixed push URL."
    failed=1
  fi
  for marker in AgentsToZCommunityConfigurationV1 AgentsToZScreenCommunityQA AgentsToZCommunityQA; do
    if /usr/libexec/PlistBuddy -c "Print :$marker" "$info" >/dev/null 2>&1; then
      echo "error: RUNTIME_WORKROOM_PUSH_INVALID: the public archive cannot include a sealed or QA community."
      failed=1
      break
    fi
  done
  exit "$failed"
fi

# The same shape as scripts/screenPushEndpoint.ts and verify-archive.ts: plain https, a host, an optional port and path.
if [ -z "$url" ]; then
  echo "error: SCREEN_PUSH_URL_MISSING: the archive's Info.plist has no AgentsToZScreenPushURL. Archive with AGENTSTOZ_SCREEN_PUSH_URL=<https push relay>, or seal one into the AGENTSTOZ_APP_INFO_PLIST snapshot."
  failed=1
elif [ "${#url}" -gt 512 ] || [ "${url#*"$newline"}" != "$url" ] || ! printf '%s\n' "$url" | /usr/bin/grep -Eqx 'https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?'; then
  echo "error: SCREEN_PUSH_URL_INVALID: the archive's AgentsToZScreenPushURL (AGENTSTOZ_SCREEN_PUSH_URL) must be a plain https URL."
  failed=1
fi

exit "$failed"

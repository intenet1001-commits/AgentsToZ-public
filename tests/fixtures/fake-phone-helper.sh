#!/bin/sh
# Fake agentstoz-api-sidecar-phone-audio for tests/delegated-phone-native.test.ts.
# It never touches audio devices or the Phone app. The wrapper runs it with PATH=/usr/bin:/bin,
# so it stays POSIX sh. The scenario is read from a `scenario` file next to this script, and every
# call is appended to `calls` in the same folder. Long waits use `exec sleep` so a SIGKILL closes stdout.
dir=$(dirname "$0")
scenario=$(cat "$dir/scenario" 2>/dev/null)
echo "$1 $scenario" >> "$dir/calls"
case "$1:$scenario" in
  status:ok)
    echo '{"usb":true,"phone":true,"loopback":false,"active":false,"loopbackOther":["BlackHole 16ch"],"defaultUsesLoopback":true}' ;;
  status:bad-names)
    echo '{"usb":true,"phone":true,"loopback":true,"active":false,"loopbackOther":["ok",7,"","bad\u0007name"],"defaultUsesLoopback":"yes"}' ;;
  status:bluetooth)
    echo '{"usb":true,"phone":true,"loopback":true,"active":false,"loopbackOther":[],"defaultUsesLoopback":false,"output":"bluetooth"}' ;;
  status:odd-output)
    echo '{"usb":true,"phone":true,"loopback":true,"active":false,"output":"hdmi"}' ;;
  status:slow) exec sleep 5 ;;
  status:unsupported) exit 2 ;;
  status:crash) exit 9 ;;
  status:garbage) echo 'not json' ;;
  status:oversized) head -c 800000 /dev/zero | tr '\0' 'a' ;;
  dial:opened) read number; echo "$number" > "$dir/dialed"; echo '{"opened":true}' ;;
  dial:refused-*) read number; echo "{\"refused\":\"${scenario#refused-}\"}"; exit 2 ;;
  dial:silent-exit2) exit 2 ;;
  dial:exit3) read number; echo '{"opened":false}'; exit 3 ;;
  dial:slow) read number; exec sleep 5 ;;
  route-status:*) echo "{\"issue\":\"$scenario\"}" ;;
  kakao-status:ax-false) echo '{"status":"running","accessibility":false}' ;;
  kakao-status:ax-missing) echo '{"status":"running"}' ;;
  default-input-get:mic) echo '{"uid":"BuiltInMicrophoneDevice","name":"MacBook Pro 마이크","loopback":false}' ;;
  default-input-get:bad) echo '{"uid":"","name":"x","loopback":"no"}' ;;
  default-input-set:ok) read uid; echo "$uid" > "$dir/dialed"; echo '{"set":true,"name":"MacBook Pro 마이크"}' ;;
  default-input-set:refused-*) read uid; echo "{\"refused\":\"${scenario#refused-}\"}"; exit 2 ;;
  default-input-set:exit3) read uid; exit 3 ;;
  audio:fault-*)
    echo '{"event":"ready"}'
    read line
    echo '{"event":"input","rate":16000,"data":"AAAAAAAAAAA="}'
    echo "{\"event\":\"fault\",\"stage\":\"${scenario#fault-}\"}"
    exit 4 ;;
  audio:bare-exit) echo '{"event":"ready"}'; read line; exit 4 ;;
  audio:start-fault-*) echo "{\"event\":\"fault\",\"stage\":\"${scenario#start-fault-}\"}"; exit 4 ;;
  audio:bad-input) echo '{"event":"ready"}'; read line; echo '{"event":"input","rate":8000,"data":"AAAAAAAAAAA="}'; exec sleep 5 ;;
  *) exit 2 ;;
esac

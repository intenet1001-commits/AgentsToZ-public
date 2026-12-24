#!/usr/bin/env bash
# scripts/tart/vm.sh — Tart VM lifecycle for the AgentsToZ harness (bash 3.2 compatible). Only VMs named atz-* are touched.
#
#   vm.sh clone image|atz-SRC atz-NAME   clone the pinned image (or a local atz-* VM); set 4 CPU / 6144 MB / 1470x956
#   vm.sh start atz-NAME [--dir SPEC]    run headless (--no-graphics --vnc-experimental), wait for VNC URL, IP and SSH
#   vm.sh bootstrap-ssh atz-NAME         once per golden: install the harness key with the image's public default login
#   vm.sh exec atz-NAME 'CMD'            run a shell command in the guest (tart exec if the guest agent answers, else SSH)
#   vm.sh copy-to atz-NAME LOCAL REMOTE  scp a file into the guest
#   vm.sh ip|vnc atz-NAME                print the IP / the path of the 0600 file holding the VNC URL
#   vm.sh stop atz-NAME                  guest shutdown, then tart stop; prints a cleanup receipt
#   vm.sh delete atz-NAME [--golden]     delete (goldens atz-g* only with --golden); prints df before/after
#   vm.sh status                         tart list + df
# Cleanup receipts are appended to $ATZ_SCRATCH/cleanup-receipts.jsonl.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/tart/lib.sh
source "$HERE/lib.sh"

SSH_OPTS=(-i "$ATZ_SSH_KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15)

usage() { sed -n '2,15p' "$0" >&2; exit 2; }
atz_timeout() { local secs=$1; shift; perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$secs" "$@"; }

guest_ip() {
  local f="$ATZ_VMSTATE/$1.ip" ip
  if [[ -s "$f" ]]; then cat "$f"; return; fi
  ip="$("$TART" ip "$1" --wait 120)" || atz_die "no IP for $1" 1
  printf '%s\n' "$ip" >"$f"; printf '%s\n' "$ip"
}

cleanup_receipt() { # action vm key=value...
  local action=$1 vm=$2; shift 2
  python3 - "$ATZ_SCRATCH/cleanup-receipts.jsonl" "$action" "$vm" "$@" <<'PY'
import json, sys, time
path, action, vm, *pairs = sys.argv[1:]
row = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "action": action, "vm": vm}
for pair in pairs:
    k, _, v = pair.partition("=")
    row[k] = v
with open(path, "a") as fh:
    fh.write(json.dumps(row, ensure_ascii=False) + "\n")
print("cleanup-receipt " + json.dumps(row, ensure_ascii=False))
PY
}

cmd_clone() {
  local src="${1:-}" name="${2:-}"
  [[ -n "$src" && -n "$name" ]] || usage
  atz_assert_vm_name "$name"
  if atz_vm_exists "$name"; then atz_die "$name already exists" 2; fi
  if [[ "$src" == image ]]; then src="$ATZ_IMAGE"; else atz_assert_vm_name "$src"; fi
  atz_require_free 8 "clone $name"
  atz_log "clone $src -> $name"
  "$TART" clone "$src" "$name"
  "$TART" set "$name" --cpu "$ATZ_CPU" --memory "$ATZ_MEMORY_MB" --display "$ATZ_DISPLAY"
  # a clone of a golden gets its own MAC so its DHCP lease and IP never collide with the golden's
  if [[ "$src" != "$ATZ_IMAGE" ]]; then "$TART" set "$name" --random-mac; fi
  atz_log "cloned $name (cpu=$ATZ_CPU memory=${ATZ_MEMORY_MB}MB display=$ATZ_DISPLAY); $(atz_df_line)"
}

cmd_start() {
  local name="${1:-}"; [[ -n "$name" ]] || usage; shift
  atz_assert_vm_name "$name"
  local extra=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dir) extra+=(--dir "$2"); shift 2 ;;
      *) atz_die "unknown start option $1" 2 ;;
    esac
  done
  [[ "$(atz_vm_state "$name")" == stopped ]] || atz_die "$name is not stopped" 2
  mkdir -p "$ATZ_VMSTATE"; chmod 700 "$ATZ_VMSTATE"
  local log="$ATZ_VMSTATE/$name.run.log" urlf="$ATZ_VMSTATE/$name.vnc" pidf="$ATZ_VMSTATE/$name.pid"
  rm -f "$urlf" "$ATZ_VMSTATE/$name.ip" "$ATZ_VMSTATE/$name.exec"
  : >"$log"
  # Own session: the VM keeps running after this script returns. Virtualization.framework's VNC server gives
  # hardware-level input without any guest permission; --no-graphics keeps the host desktop untouched.
  python3 -c 'import os, sys; os.setsid(); os.execvp(sys.argv[1], sys.argv[1:])' \
    "$TART" run "$name" --no-graphics --vnc-experimental --no-audio --no-clipboard ${extra[@]+"${extra[@]}"} \
    >"$log" 2>&1 </dev/null &
  echo $! >"$pidf"
  local t=0 url=""
  while (( t < 120 )); do
    url="$(grep -Eo 'vnc://[^ ]+' "$log" | head -1 | sed -E 's/\.+$//' || true)"
    [[ -n "$url" ]] && break
    kill -0 "$(cat "$pidf")" 2>/dev/null || atz_die "tart run exited early: $(tail -3 "$log" | tr '\n' ' ')" 1
    sleep 2; t=$(( t + 2 ))
  done
  [[ -n "$url" ]] || atz_die "tart run printed no VNC URL within 120 s" 1
  (umask 077; printf '%s\n' "$url" >"$urlf")
  local ip; ip="$(guest_ip "$name")"
  t=0
  until nc -z -G 3 "$ip" 22 >/dev/null 2>&1; do
    (( t < 240 )) || atz_die "SSH port of $name ($ip) closed after 240 s" 1
    sleep 3; t=$(( t + 3 ))
  done
  atz_log "started $name ip=$ip vnc-url-file=$urlf (VNC up, SSH port open after ~${t}s)"
}

exec_mode() {
  local f="$ATZ_VMSTATE/$1.exec"
  if [[ -s "$f" ]]; then cat "$f"; return; fi
  if atz_timeout 15 "$TART" exec "$1" /usr/bin/true >/dev/null 2>&1; then echo agent >"$f"; else echo ssh >"$f"; fi
  cat "$f"
}

cmd_exec() {
  local name="${1:-}"; [[ -n "$name" && $# -ge 2 ]] || usage; shift
  [[ "$1" == -- ]] && shift
  atz_assert_vm_name "$name"
  if [[ "$(exec_mode "$name")" == agent ]]; then
    "$TART" exec "$name" /bin/bash -lc "$*"
  else
    ssh "${SSH_OPTS[@]}" "$ATZ_GUEST_USER@$(guest_ip "$name")" "$*"
  fi
}

cmd_copy_to() {
  local name="${1:-}" src="${2:-}" dst="${3:-}"
  [[ -n "$name" && -f "$src" && -n "$dst" ]] || usage
  atz_assert_vm_name "$name"
  scp -q "${SSH_OPTS[@]}" "$src" "$ATZ_GUEST_USER@$(guest_ip "$name"):$dst"
}

cmd_bootstrap_ssh() {
  local name="${1:-}"; [[ -n "$name" ]] || usage
  atz_assert_vm_name "$name"
  if [[ ! -f "$ATZ_SSH_KEY" ]]; then
    mkdir -p "$(dirname "$ATZ_SSH_KEY")"; chmod 700 "$(dirname "$ATZ_SSH_KEY")"
    ssh-keygen -q -t ed25519 -N '' -C atz-tart-harness -f "$ATZ_SSH_KEY"
  fi
  /usr/bin/expect "$HERE/ssh-bootstrap.exp" "$(guest_ip "$name")" "$ATZ_SSH_KEY.pub"
  cmd_exec "$name" 'echo key-auth-ok' >/dev/null || atz_die "key authentication failed on $name" 1
  atz_log "$name accepts the harness key; exec mode: $(exec_mode "$name")"
}

cmd_stop() {
  local name="${1:-}"; [[ -n "$name" ]] || usage
  atz_assert_vm_name "$name"
  local before graceful=false t=0
  before="$(atz_vm_state "$name")"
  if [[ "$before" == running ]]; then
    # ssh usually ends with 255 because the guest drops the connection while shutting down: judge by the outcome
    cmd_exec "$name" 'sudo /sbin/shutdown -h now' >/dev/null 2>&1 || true
    graceful=true
    while [[ "$(atz_vm_state "$name")" == running ]] && (( t < 120 )); do sleep 3; t=$(( t + 3 )); done
    if [[ "$(atz_vm_state "$name")" == running ]]; then "$TART" stop "$name" --timeout 30 || true; graceful=false; fi
  fi
  local pidf="$ATZ_VMSTATE/$name.pid"
  if [[ -s "$pidf" ]]; then kill -0 "$(cat "$pidf")" 2>/dev/null && sleep 2 || true; fi
  cleanup_receipt stop "$name" "stateBefore=$before" "stateAfter=$(atz_vm_state "$name")" "guestShutdown=$graceful" \
    "waitedS=$t"
}

cmd_delete() {
  local name="${1:-}" flag="${2:-}"; [[ -n "$name" ]] || usage
  atz_assert_vm_name "$name"
  if [[ "$name" =~ ^atz-g[0-9] && "$flag" != --golden ]]; then atz_die "refusing to delete golden $name without --golden" 2; fi
  atz_vm_exists "$name" || atz_die "$name does not exist" 2
  [[ "$(atz_vm_state "$name")" == stopped ]] || cmd_stop "$name" >/dev/null
  local before after
  before="$(atz_df_line)"
  "$TART" delete "$name"
  after="$(atz_df_line)"
  rm -f "$ATZ_VMSTATE/$name".*
  cleanup_receipt delete "$name" "dfBefore=$before" "dfAfter=$after"
}

cmd_status() {
  "$TART" list --source local
  atz_log "disk: $(atz_df_line)"
}

case "${1:-}" in
  clone) shift; cmd_clone "$@" ;;
  start) shift; cmd_start "$@" ;;
  bootstrap-ssh) shift; cmd_bootstrap_ssh "$@" ;;
  exec) shift; cmd_exec "$@" ;;
  copy-to) shift; cmd_copy_to "$@" ;;
  ip) shift; atz_assert_vm_name "${1:-}"; guest_ip "$1" ;;
  vnc) shift; atz_assert_vm_name "${1:-}"; echo "$ATZ_VMSTATE/$1.vnc" ;;
  stop) shift; cmd_stop "$@" ;;
  delete) shift; cmd_delete "$@" ;;
  status) cmd_status ;;
  *) usage ;;
esac

# shellcheck shell=bash
# scripts/tart/lib.sh — shared helpers for the Tart macOS-VM harness. Sourced by the other scripts, never run alone.
# Docs: docs/claude/tart-harness.md. No secrets live here: the only credential the harness ever uses is the public
# default login of the cirruslabs vanilla image (admin/admin), and only inside the VM (ssh-bootstrap.exp).

# ---------- configuration (override with environment variables) ----------
ATZ_SCRATCH="${ATZ_SCRATCH:-$HOME/.hermes/cache/scratch/tart}"
# Pinned base image: cirruslabs macOS 26 Tahoe vanilla (Gatekeeper OFF, auto-login, SSH on, no guest agent).
ATZ_IMAGE="${ATZ_IMAGE:-ghcr.io/cirruslabs/macos-tahoe-vanilla@sha256:eeec54bfe1f076e27786c5d92b89187a05b1d109b5071eb2dcdf02d596e34640}"
ATZ_GOLDEN="${ATZ_GOLDEN:-atz-g0}"
ATZ_CPU="${ATZ_CPU:-4}"
ATZ_MEMORY_MB="${ATZ_MEMORY_MB:-6144}"
ATZ_DISPLAY="${ATZ_DISPLAY:-1470x956}"
ATZ_MIN_FREE_GIB="${ATZ_MIN_FREE_GIB:-15}"          # host reserve that must survive every step
ATZ_GUEST_USER="${ATZ_GUEST_USER:-admin}"
ATZ_BUNDLE_ID="com.intenet.agentstozbycs"
ATZ_APP_NAME="AgentsToZ_byCS.app"
TART="${TART:-/opt/homebrew/bin/tart}"
# Tart's post-clone auto-prune may evict the cached base image when space is short; this harness guards space itself.
export TART_NO_AUTO_PRUNE=1

ATZ_HARNESS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATZ_VENV="${ATZ_VENV:-$ATZ_SCRATCH/venv}"
ATZ_BIN="${ATZ_BIN:-$ATZ_SCRATCH/bin}"
ATZ_SSH_KEY="${ATZ_SSH_KEY:-$ATZ_SCRATCH/ssh/atz_ed25519}"
ATZ_VMSTATE="${ATZ_VMSTATE:-$ATZ_SCRATCH/vmstate}"   # per-VM run logs, VNC URL files (0600)

# ---------- logging ----------
atz_now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }
atz_log() {
  local line
  line="$(date '+%Y-%m-%dT%H:%M:%S%z') $*"
  printf '%s\n' "$line" >&2
  if [[ -n "${ATZ_RUN_DIR:-}" && -d "${ATZ_RUN_DIR:-}" ]]; then printf '%s\n' "$line" >>"$ATZ_RUN_DIR/harness.log"; fi
}
atz_die() { local code="${2:-1}"; atz_log "ERROR: $1"; exit "$code"; }

# ---------- disk guard (df, never du: du double-counts APFS clones) ----------
atz_free_gib() { df -g "$HOME" | awk 'NR==2{print $4}'; }
atz_df_line() { df -h "$HOME" | awk 'NR==2{print $4 " free of " $2 " (" $5 " used)"}'; }
# atz_require_free <extra GiB the next step may consume> <label>: keep ATZ_MIN_FREE_GIB after the step.
atz_require_free() {
  local extra="$1" label="$2" free need
  free="$(atz_free_gib)"
  need=$(( ATZ_MIN_FREE_GIB + extra ))
  if (( free < need )); then
    atz_die "disk guard: ${free} GiB free < ${need} GiB (${ATZ_MIN_FREE_GIB} reserve + ${extra} for ${label})" 3
  fi
  atz_log "disk guard ok before ${label}: ${free} GiB free (need >= ${need})"
}

# ---------- VM name guard: the harness only ever touches VMs named atz-* ----------
atz_assert_vm_name() {
  [[ "$1" =~ ^atz-[a-z0-9][a-z0-9-]{0,48}$ ]] || atz_die "refusing VM name '$1' (only atz-* names are managed)" 2
}

atz_vm_exists() { "$TART" list --source local --format json | python3 -c 'import json,sys; n=sys.argv[1]; sys.exit(0 if any(v.get("Name")==n for v in json.load(sys.stdin)) else 1)' "$1"; }
atz_vm_state() { "$TART" list --source local --format json | python3 -c 'import json,sys; n=sys.argv[1]; print(next((v.get("State","?") for v in json.load(sys.stdin) if v.get("Name")==n),"absent"))' "$1"; }

# ---------- receipts ----------
# atz_receipt <subcommand> ...: thin wrapper around receipt.py for the current ATZ_RUN_DIR.
atz_receipt() { python3 "$ATZ_HARNESS_DIR/receipt.py" --run-dir "$ATZ_RUN_DIR" "$@"; }
atz_sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
atz_json_str() { python3 -c 'import json,sys; print(json.dumps(sys.stdin.read().strip(), ensure_ascii=False))'; }
ATZ_STEP_T0=0
atz_begin() { ATZ_STEP_T0="$(atz_now_ms)"; atz_log "[$1] begin"; }
# atz_end ID TITLE STATUS MARKER NOTE [DATA_JSON] [SHOT ...]   (ATZ_CLICKS=n before the call records clicks)
atz_end() {
  local id=$1 title=$2 status=$3 marker=$4 note=$5 data=${6:-}
  if (( $# >= 6 )); then shift 6; else shift $#; fi
  local args=(step --id "$id" --title "$title" --status "$status" --marker "$marker" --started-ms "$ATZ_STEP_T0"
    --ended-ms "$(atz_now_ms)" --note "$note" --clicks "${ATZ_CLICKS:-0}")
  [[ -n "$data" ]] && args+=(--data "$data")
  local s; for s in "$@"; do args+=(--shot "$s"); done
  atz_receipt "${args[@]}" >/dev/null
  ATZ_CLICKS=0
  atz_log "[$id] $status ($marker) $note"
}

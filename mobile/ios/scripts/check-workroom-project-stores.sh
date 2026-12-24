#!/bin/bash
# Runs on macOS with WebKit. The fixture uses only random store identifiers of its own.
set -euo pipefail
ios="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/atz-workroom-store.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
xcrun swiftc -swift-version 6 "$ios"/AgentsToZCore/Sources/AgentsToZCore/*.swift \
    "$ios/App/WorkroomStoreWipe.swift" "$ios/scripts/fixtures/WorkroomProjectStoreProbe.swift" \
    -o "$scratch/probe"
"$scratch/probe"
suite="qa.workroom-wipe.$(uuidgen)"
workspace="$(uuidgen)"
"$scratch/probe" prepare "$suite" "$workspace"
"$scratch/probe" recover "$suite" "$workspace"
legacy="qa.workroom-wipe.$(uuidgen)"
workspace="$(uuidgen)"
"$scratch/probe" legacy-prepare "$legacy" "$workspace"
"$scratch/probe" legacy-recover "$legacy" "$workspace"
backlog="qa.workroom-wipe.$(uuidgen)"
workspace="$(uuidgen)"
"$scratch/probe" backlog-prepare "$backlog" "$workspace"
"$scratch/probe" backlog-recover "$backlog" "$workspace"

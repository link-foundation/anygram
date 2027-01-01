#!/usr/bin/env bash
# The caller runs the full locked suite on this extracted package.
set -euo pipefail
cd "$(dirname "$0")/../rust"
cargo package -j 1 --locked --no-verify
name=anygram-0.7.0
crate="target/package/$name.crate"
sha256sum "$crate"
tar -xzf "$crate" -C "$1"
cmp Cargo.lock "$1/$name/Cargo.lock"
test "$(jq -r .git.sha1 "$1/$name/.cargo_vcs_info.json")" = "$(git rev-parse HEAD)"

#!/usr/bin/env bash
# Use a clean tree so that a previous build cannot add untracked modules.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=$(mktemp -d)
trap 'rm -rf "$dest"' EXIT
git archive --add-file=LICENSE HEAD:python | tar -x -C "$dest"
export SOURCE_DATE_EPOCH
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)
python -m pip wheel --no-deps --wheel-dir "$1" "$dest"
wheel="$1/anygram-0.7.0-py3-none-any.whl"
unzip -p "$wheel" anygram/py.typed > /dev/null
sha256sum "$wheel"

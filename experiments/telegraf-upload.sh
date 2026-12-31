#!/usr/bin/env bash
# Run from the repository root after npm ci. Keep the upstream SDK separate
# from both the release installation and the published Anygram package.
set -euo pipefail
revision=0d55618dc29708ea1df615f1ce4008fe78671cbc
archive=121027b21f5070ba1494270e5b7bdff7f07281b8d649d859d0a10601a8653e77
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
curl -fsSL "https://codeload.github.com/telegraf/telegraf/tar.gz/$revision" -o "$work/sdk.tar.gz"
printf '%s  %s\n' "$archive" "$work/sdk.tar.gz" | sha256sum --check
tar xzf "$work/sdk.tar.gz" --strip-components=1 -C "$work"
ln -s "$PWD/node_modules" "$work/node_modules"
# Emit JS using the pinned project configuration. This is a runtime check.
GOMAXPROCS=1 GOMEMLIMIT=240MiB node_modules/.bin/tsc --project "$work" --noCheck
node experiments/telegraf-named.mjs "$work/lib/telegram.js"

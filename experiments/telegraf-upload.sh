#!/usr/bin/env bash
# Run from the repository root after npm ci. Keep both upstream SDKs separate
# from the release installation and the published Anygram package.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
build_telegraf() {
  local revision="$1" archive="$2" target="$work/$1"
  mkdir "$target"
  curl -fsSL "https://codeload.github.com/telegraf/telegraf/tar.gz/$revision" -o "$target/sdk.tar.gz"
  printf '%s  %s\n' "$archive" "$target/sdk.tar.gz" | sha256sum --check
  tar xzf "$target/sdk.tar.gz" --strip-components=1 -C "$target"
  ln -s "$PWD/node_modules" "$target/node_modules"
  # Emit JS using the pinned project configuration. This is a runtime check.
  GOMAXPROCS=1 GOMEMLIMIT=240MiB node_modules/.bin/tsc --project "$target" --noCheck
}
upload=0d55618dc29708ea1df615f1ce4008fe78671cbc
build_telegraf "$upload" 121027b21f5070ba1494270e5b7bdff7f07281b8d649d859d0a10601a8653e77
node experiments/telegraf-named.mjs "$work/$upload/lib/telegram.js"

redirect=4fb0a27b994cdc8e01148c333d772e7c1ced0631
build_telegraf "$redirect" 395cde3560dd758dc246f4b84f6a7ad10cd8f956f1ec63d1f57a65bea7c4fee2
node experiments/telegraf-redirect.mjs "$work/$redirect/lib/telegram.js"
bun experiments/telegraf-redirect.mjs "$work/$redirect/lib/telegram.js"
deno run --allow-env --allow-read --allow-net=127.0.0.1 --allow-sys experiments/telegraf-redirect.mjs "$work/$redirect/lib/telegram.js"

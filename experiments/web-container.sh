#!/usr/bin/env bash
# CI only. Keep the offline browser fixture and all bridge clients on the same
# engine versions, without upgrading system packages on the runner.
set -euo pipefail
cd "$(dirname "$0")/.."
image=mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
case "${1-}" in
  lifecycle)
    version=$(node -p "require('./experiments/web-runtime/package.json').devDependencies.playwright")
    [[ "$image" == *":v$version-noble@"* ]]
    docker pull "$image"
    runtime=/repo/experiments/web-runtime/node_modules
    set -- experiments/web-trigger.mjs "$runtime/browser-commander/src/core" "$runtime/playwright/index.mjs"
    ;;
  go)
    binary="${RUNNER_TEMP:?}/commander.test"
    test -x "$binary"
    exec docker run --rm --init -i --pull=never --network none --shm-size=512m \
      -v "$binary:/commander.test:ro" "$image" bash -euc '
        chrome=(/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell)
        test -x "${chrome[0]}"
        export ANYGRAM_TEST_CHROMIUM="${chrome[0]}"
        exec /commander.test -test.v
      '
    ;;
  '') set -- experiments/web-engine.mjs ;;
  *) exit 2 ;;
esac
exec docker run --rm --init -i --pull=never --network none --shm-size=512m \
  -v "$PWD:/repo:ro" -w /repo "$image" node "$@"

#!/usr/bin/env bash
set -euo pipefail
git fetch --no-tags origin "refs/heads/${BASE_REF:?}"
git -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    merge --no-edit FETCH_HEAD

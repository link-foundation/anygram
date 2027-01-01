#!/usr/bin/env bash
# The file proxy serves the exact committed module as a candidate tag.
# Never let the synthetic tag enter the user's real module cache.
set -euo pipefail
cd "$(dirname "$0")/../go"
module=github.com/link-foundation/anygram/go
version=v0.7.0
test "$(head -n 1 go.mod)" = "module $module"
work=$(mktemp -d)
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
path="$work/proxy/$module/@v"
mkdir -p "$path"
git -C .. archive --format=zip --prefix="$module@$version/" --add-file=LICENSE --mtime="@$(git log -1 --format=%ct)" HEAD:go >"$path/$version.zip"
# Go hashes the file list. Directory entries have no extracted file counterpart.
zip -qd "$path/$version.zip" "*/"
git show HEAD:go/go.mod >"$path/$version.mod"
printf '{"Version":"%s","Time":"%s"}\n' "$version" "$(git log -1 --format=%cI)" >"$path/$version.info"
sha256sum "$path/$version.zip"
cp ../experiments/go-consumer.go "$work/main.go"
cp go.sum "$work"
export GOWORK=off
cache=$(go env GOMODCACHE)
toolchain=$(go env GOROOT)
cd "$work"
export GOMODCACHE="$work/cache" GOPROXY="file://$work/proxy,file://$cache/cache/download"
# Only this unpublished module is absent from the public checksum service.
export GONOSUMDB="$module" GOTOOLCHAIN=local
go="$toolchain/bin/go"
"$go" mod init example.com/consumer
"$go" mod edit -require="$module@$version"
"$go" mod download "$module"
"$go" run -p 1 -mod=mod .
"$go" mod verify

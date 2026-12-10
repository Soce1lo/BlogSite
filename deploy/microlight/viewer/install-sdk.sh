#!/bin/sh
set -eu

# Run from the deployment files on the ECS host. No npm lifecycle scripts run.
viewer_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
dist_dir="$viewer_dir/dist"
version=1.5.0
target="$dist_dir/$version"
integrity='9oF7yLIBru7wrVbA08WFAFRUpF5KckLFl0PNJOt/qppQLWPxWRw0+A+F4ftWj7ZU+GxqxOrk8cBAb7MvqiHdoQ=='

umask 022
mkdir -p "$dist_dir"
staging=$(mktemp -d "$dist_dir/.jit-viewer-$version.XXXXXX")
trap 'rm -rf "$staging"' EXIT
trap 'exit 1' HUP INT TERM

curl -fSs --proto '=https' --connect-timeout 10 --max-time 120 \
  "https://registry.npmjs.org/jit-viewer/-/jit-viewer-$version.tgz" -o "$staging/sdk.tgz"
actual=$(openssl dgst -sha512 -binary "$staging/sdk.tgz" | openssl base64 -A)
[ "$actual" = "$integrity" ] || { printf '%s\n' 'JitViewer npm tarball integrity check failed.' >&2; exit 1; }

mkdir "$staging/files"
for asset in jit-viewer.min.js jit-viewer.min.css; do
  tar -xOzf "$staging/sdk.tgz" "package/dist/iife/$asset" > "$staging/files/$asset"
  test -s "$staging/files/$asset"
done
tar -xOzf "$staging/sdk.tgz" package/LICENSE > "$staging/files/LICENSE"
test -s "$staging/files/LICENSE"

if [ -d "$target" ]; then
  for asset in jit-viewer.min.js jit-viewer.min.css LICENSE; do
    cmp -s "$staging/files/$asset" "$target/$asset" || {
      printf 'JitViewer SDK already exists with different contents: %s\n' "$target" >&2
      exit 1
    }
  done
else
  # GNU mv on the ECS host treats the target as a path, including on races.
  mv -T "$staging/files" "$target"
fi
printf 'JitViewer %s verified at %s\n' "$version" "$target"

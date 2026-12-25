#!/bin/sh
set -eu

# Build identity for images built without APP_VERSION (Coolify, plain docker build).
# Exact tag `v1.2.0` -> `1.2.0`; otherwise package.json version + `+<short sha>`.
version="$(node -p "require('./package.json').version")"
tag="$(git describe --tags --abbrev=0 2>/dev/null || true)"
if [ -n "$tag" ]; then
  if [ "$(git rev-parse "$tag^{commit}")" = "$(git rev-parse HEAD)" ]; then
    version="${tag#v}"
  else
    version="${version}+$(git rev-parse --short=7 HEAD)"
  fi
fi
printf '%s' "$version"

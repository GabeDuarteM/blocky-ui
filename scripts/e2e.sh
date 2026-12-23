#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

runtime="${CONTAINER_RUNTIME:-}"
if [[ -z "$runtime" ]]; then
  if command -v docker >/dev/null; then
    runtime=docker
  else
    runtime=podman
  fi
fi

user_options=(--user "$(id -u):$(id -g)")
if [[ "$("$runtime" --version)" == podman* && "$(id -u)" != 0 ]]; then
  user_options=(--userns=keep-id)
fi

playwright=$(sed -nE 's/.*"@playwright\/test": "([^"]+)".*/\1/p' package.json)

# Build from a copy so local files can't affect the results.
app=$(mktemp -d)
trap 'rm -rf "$app"' EXIT
tar -c --exclude=./.git --exclude=./node_modules --exclude=./.next \
  --exclude=./test-results --exclude='./.env*' --exclude=./blocky-ui.yml . |
  tar -x -C "$app"

mkdir -p test-results
"$runtime" run --rm --init --ipc=host --platform linux/amd64 \
  "${user_options[@]}" \
  -e CI="${CI:-}" \
  -e HOME=/tmp \
  -v "$app:/app:Z" \
  -v "$PWD/e2e:/app/e2e:Z" \
  -v "$PWD/test-results:/app/test-results:Z" \
  -w /app \
  "mcr.microsoft.com/playwright:v$playwright-noble" \
  bash -euc '
    bun=$(node -p "require(\"./package.json\").packageManager")
    npx --yes "$bun" install --frozen-lockfile
    npm run build
    npx playwright test "$@"
  ' e2e "$@"

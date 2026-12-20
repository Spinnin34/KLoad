#!/usr/bin/env bash
# Run as APP_STARTUP_COMMAND in the public GitHub Auto Deploy Bun egg.
set -eu
current=$(git rev-parse HEAD)
bun ./dist/server/entry.mjs &
web=$!
stop_web() {
  kill -TERM "$web" 2>/dev/null || true
  wait "$web" || true
}
trap 'stop_web; exit 0' TERM INT
echo "KLoad $current • watching main"
(sleep 3 && bun scripts/health.mjs) &
while kill -0 "$web" 2>/dev/null; do
  for i in {1..18}; do
    sleep 5
    kill -0 "$web" 2>/dev/null || { wait "$web"; exit 1; }
  done
  remote=$(timeout 20 git ls-remote origin refs/heads/main | cut -f1) || continue
  [[ "$remote" =~ ^[0-9a-f]{40}$ && "$remote" != "$current" ]] || continue
  if bun scripts/verified.mjs "$remote"; then
    git fetch --no-tags --depth 1 origin refs/heads/main || continue
    [[ "$(git rev-parse FETCH_HEAD)" == "$remote" ]] || continue
    echo "Deploying verified commit $remote"
    stop_web
    git checkout -B main FETCH_HEAD
    unset NODE_ENV
    bash -c "$APP_BUILD_COMMAND"
    export NODE_ENV=production
    exec bash scripts/ptero.sh
  fi
done
wait "$web"


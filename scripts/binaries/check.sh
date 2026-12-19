#!/bin/sh
set -eu

export HOSTNAME=ci.example.invalid PORT=3000 QUERY_LOG_TYPE=sqlite QUERY_LOG_TARGET=check.db
base="http://127.0.0.1:$PORT"

request() {
  if command -v fetch >/dev/null; then
    fetch -qo - "$base$1"
  else
    curl -fsS "$base$1"
  fi
}

"./$1" &
server=$!
trap 'kill "$server" 2>/dev/null && wait "$server" || true' EXIT
for _ in $(seq 1 60); do
  kill -0 "$server"
  if request / > dashboard.html 2>/dev/null; then
    break
  fi
  sleep 1
done

grep -q BlockyUI dashboard.html
css=$(grep -oE '/_next/static/[^"]+\.css' dashboard.html | head -1)
test -n "$css"
request "$css" > dashboard.css
test -s dashboard.css
request '/api/trpc/logs.count?input=%7B%22json%22%3A%7B%22serverIds%22%3A%5B%22default%22%5D%7D%7D' > count.json
grep -q '"totalCount":1[,}]' count.json

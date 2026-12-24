#!/usr/bin/env bash
# Four pages before and after the change, in turns, each time in a new browser with nothing compiled yet.
#   bash scripts/lists/pages.sh <out folder>
# The changed site is served on 3000; web/site/before is the one before it.
O=$(realpath -m "$1")
mkdir -p "$O"
export WEB=$PWD/web WAIT=6000 VARIANTS="as it is"
node web/node_modules/next/dist/bin/next start web/site/before -p 3001 > "$O/server.log" 2>&1 &
trap "kill $! 2>/dev/null" EXIT
for _ in $(seq 60); do
  curl -sf -o /dev/null http://localhost:3001/playground && break
  sleep 0.5
done
lscpu | grep 'Model name' | tee "$O/turns.txt"
for c in menu-phone home-phone home-wide lesson-phone; do
  for one in before=3001 after=3000; do
    echo "${one%%=*} $(node scripts/lists/costs.mjs $c 7 "http://localhost:${one#*=}")" | tee -a "$O/turns.txt"
  done
done

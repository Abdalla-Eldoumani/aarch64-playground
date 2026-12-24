#!/usr/bin/env bash
# The changed site against the one before, after CI's own steps have run.   bash scripts/lists/after.sh <out folder>
# web/.next is this branch's build, already served on 3000; web/site/tip is the build before it.
# Loads of /playground and first presses in a phone's lists, each in a new browser that has no drawing programs kept.
O=$(realpath -m "$1")
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web REPO=$PWD
node web/node_modules/next/dist/bin/next start web/site/tip -p 3001 > "$O/server.log" 2>&1 &
trap "kill $! 2>/dev/null" EXIT
for _ in $(seq 60); do
  curl -sf -o /dev/null http://localhost:3001/playground && break
  sleep 0.5
done
{ lscpu | grep 'Model name'; nproc; } | tee "$O/machine.txt"
for one in before=3001 after=3000; do
  FRESH=1 JOBS=2 SITE=http://localhost:${one#*=} node scripts/lists/loops.mjs webkit 40 say > "$O/loops-${one%%=*}.txt" 2>&1
  echo "${one%%=*}: $(tail -n 1 "$O/loops-${one%%=*}.txt")" | tee -a "$O/turns.txt"
done
for c in watches examples; do
  CASE=$c COLD=1 OUT="$O/list-$c" node scripts/lists/list.mjs 5 before=http://localhost:3001 after=http://localhost:3000 > "$O/list-$c.txt" 2>&1
  { echo "list of $c:"; grep ' runs, ' "$O/list-$c.txt"; } | tee -a "$O/turns.txt"
done

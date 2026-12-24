#!/usr/bin/env bash
# How often two checks fail on each of three builds, in turns on one machine.   bash scripts/lists/menu.sh <out folder>
# web/.next is this branch's build, already served on 3000; web/site/before and web/site/old are two builds before it.
# "the same menu" goes from page to page and leaves an exercise while its editor is on its way.
O=$(realpath -m "$1")
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web JOBS=2
pids=
for one in before=3001 old=3002; do
  node web/node_modules/next/dist/bin/next start "web/site/${one%%=*}" -p "${one#*=}" > "$O/server-${one%%=*}.log" 2>&1 &
  pids="$pids $!"
done
trap 'kill $pids 2>/dev/null' EXIT
for port in 3001 3002; do
  for _ in $(seq 60); do
    curl -sf -o /dev/null "http://localhost:$port/playground" && break
    sleep 0.5
  done
done
lscpu | grep 'Model name' | tee "$O/machine.txt"
for i in $(seq 15); do
  for one in before=3001 old=3002 new=3000; do
    SITE=http://localhost:${one#*=} ONLY="the same menu" node scripts/features/run.mjs site > "$O/menu-${one%%=*}-$i.txt" 2>&1
  done
done
for i in 1 2 3 4; do
  for one in before=3001 new=3000; do
    NEW=1 SITE=http://localhost:${one#*=} ONLY="an answer typed just before" node scripts/features/run.mjs frames > "$O/typed-${one%%=*}-$i.txt" 2>&1
  done
done
for what in menu-before menu-old menu-new typed-before typed-new; do
  { echo "$what: $(grep -l '^FAIL' "$O/$what"-*.txt | wc -l) of $(ls "$O/$what"-*.txt | wc -l) runs failed"
    grep -hA1 '^FAIL' "$O/$what"-*.txt | grep -v '^--' | cut -c1-160 | sort | uniq -c; } | tee -a "$O/turns.txt"
done

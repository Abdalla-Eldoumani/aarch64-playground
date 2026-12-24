#!/usr/bin/env bash
# Whether anything but the list's shadow is slow to draw first.   bash scripts/lists/parts.sh <out folder> "<areas>"
# Serves web/site/ebbb76af as it is, and "bare", the same without the shadow of a phone's lists. Runs one of CI's own
# parts of the feature checks on both, twice in turns, each time with an empty folder of drawing programs, and notes
# every frame that took over 700 ms. Then, on the wide page, the check that logged a ResizeObserver loop, 24 times.
O=$(realpath -m "$1")
AREAS=$2
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web
cp -r web/site/ebbb76af web/site/bare
sheet=$(grep -l 'anim-modal-rise{animation' web/site/bare/.next/static/css/*.css)
printf '@media (pointer:coarse){[role=listbox]{box-shadow:none!important}}' >> "$sheet"
pids=
for one in ebbb76af=3001 bare=3002; do
  node web/node_modules/next/dist/bin/next start "web/site/${one%%=*}" -p "${one#*=}" > "$O/server-${one%%=*}.log" 2>&1 &
  pids="$pids $!"
done
trap 'kill $pids 2>/dev/null' EXIT
for p in 3001 3002; do
  for _ in $(seq 60); do
    curl -sf -o /dev/null "http://localhost:$p/playground" && break
    sleep 0.5
  done
done
{ lscpu | grep 'Model name'; nproc; } | tee "$O/machine.txt"
for i in 1 2; do
  order="ebbb76af=3001 bare=3002"
  [ $i -eq 2 ] && order="bare=3002 ebbb76af=3001"
  for one in $order; do
    s=${one%%=*}
    OUT="$O/part-$s-$i" FRAMES=1 JOBS=2 DEBUG=pw:api MESA_SHADER_CACHE_DIR=$(mktemp -d) SITE=http://localhost:${one#*=} \
      node --import ./scripts/lists/observers.mjs scripts/features/run.mjs $AREAS > "$O/part-$s-$i.log" 2>&1
    echo "part $i $s: $(grep -aE '^FAIL|checks pass on' "$O/part-$s-$i.log" | tr '\n' ';') slow frames $(grep -ac '^LIST SLOW' "$O/part-$s-$i.log"), loops $(grep -ac '^LIST LOOP' "$O/part-$s-$i.log")" | tee -a "$O/turns.txt"
  done
done
for i in $(seq 24); do
  ONLY="saved as it is typed" JOBS=2 MESA_SHADER_CACHE_DIR=$(mktemp -d) SITE=http://localhost:3002 \
    node --import ./scripts/lists/observers.mjs scripts/features/run.mjs editing > "$O/reload-$i.log" 2>&1
  echo "reload $i: $(grep -aE '^FAIL|checks pass on' "$O/reload-$i.log" | tr '\n' ';') loops $(grep -ac '^LIST LOOP' "$O/reload-$i.log")" | tee -a "$O/turns.txt"
done

#!/usr/bin/env bash
# Two questions on a machine that has drawn nothing yet.   bash scripts/lists/warm.sh <out folder> "<areas>"
# 1. Which observer brings out the ResizeObserver notice: 40 loads of /playground, a new browser and an empty folder of
#    drawing programs for each, with everything the observers did before a notice.
# 2. Whether drawing a few pages before the checks leaves nothing slow for them: one of CI's parts on the build without
#    the shadow of a phone's lists, from an empty folder, with that drawing first and without it.
O=$(realpath -m "$1")
AREAS=$2
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web SITE=http://localhost:3001
sheet=$(grep -l 'anim-modal-rise{animation' web/site/tip/.next/static/css/*.css)
printf '@media (pointer:coarse){[role=listbox]{box-shadow:none!important}}' >> "$sheet"
node web/node_modules/next/dist/bin/next start web/site/tip -p 3001 > "$O/server.log" 2>&1 &
trap "kill $! 2>/dev/null" EXIT
for _ in $(seq 60); do
  curl -sf -o /dev/null http://localhost:3001/playground && break
  sleep 0.5
done
{ lscpu | grep 'Model name'; nproc; } | tee "$O/machine.txt"
FRESH=1 JOBS=2 node scripts/lists/loops.mjs webkit 40 say > "$O/loops.txt" 2>&1
tail -n 1 "$O/loops.txt" | tee -a "$O/turns.txt"
for how in warmed cold warmed cold; do
  export MESA_SHADER_CACHE_DIR=$(mktemp -d)
  took=0
  if [ $how = warmed ]; then
    from=$(date +%s)
    ONLY="watched expressions|opens with its input|the same menu" JOBS=2 node scripts/features/run.mjs keeps program site > "$O/warming.log" 2>&1
    took=$(( $(date +%s) - from ))
  fi
  n=$(ls "$O" | grep -c "part-$how.*log")
  OUT="$O/part-$how-$n" FRAMES=1 JOBS=2 DEBUG=pw:api node --import ./scripts/lists/observers.mjs scripts/features/run.mjs $AREAS > "$O/part-$how-$n.log" 2>&1
  echo "$how (${took} s of drawing first): $(grep -aE '^FAIL|checks pass on' "$O/part-$how-$n.log" | tr '\n' ';') slow frames: $(grep -a '^LIST SLOW' "$O/part-$how-$n.log" | grep -o '"ms":[0-9]*' | cut -d: -f2 | tr '\n' ' '), loops $(grep -ac '^LIST LOOP' "$O/part-$how-$n.log")" | tee -a "$O/turns.txt"
done

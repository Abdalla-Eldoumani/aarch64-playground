#!/usr/bin/env bash
# The webkit parts of the feature checks on a site served on 3000, each time with nothing compiled yet.
#   bash scripts/lists/lands.sh <out folder> <number of this runner>
# A runner with the slowest processor runs all three parts, any other one of them. Each part runs twice: once exactly
# as check.yml runs it, once more with every slow frame and every slow press written down.
O=$(realpath -m "$1")
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web JOBS=2
PARTS=("editing editor-worker frames input-output keeps long-files machine" "program running" "leaving site sizes spellings tools")
cpu=$(lscpu | grep 'Model name' | sed 's/.*: *//')
echo "$cpu" | tee "$O/turns.txt"
if [[ $cpu == *7763* ]]; then run=(0 1 2); else run=($(( $2 % 3 ))); fi
for p in "${run[@]}"; do
  for how in plain watched; do
    log="$O/part-$p-$how.log"
    export MESA_SHADER_CACHE_DIR=$(mktemp -d)
    if [ $how = plain ]; then
      OUT="$O/part-$p-$how" node scripts/features/run.mjs ${PARTS[$p]} > "$log" 2>&1
    else
      OUT="$O/part-$p-$how" FRAMES=1 node --import ./scripts/lists/observers.mjs --import ./scripts/lists/limits.mjs \
        scripts/features/run.mjs ${PARTS[$p]} > "$log" 2>&1
    fi
    { echo "part $p, $how: $(grep -aE 'checks pass on' "$log")"
      grep -aA1 '^FAIL' "$log"
      if [ $how = watched ]; then
        echo "  slow frames, ms: $(grep -a '^LIST SLOW' "$log" | grep -o '"ms":[0-9]*' | cut -d: -f2 | sort -rn | tr '\n' ' ')"
        echo "  presses, waits and reads over a second, ms: $(grep -a '^LIST LONG' "$log" | grep -o '"ms":[0-9]*' | cut -d: -f2 | sort -rn | tr '\n' ' ')"
        echo "  ResizeObserver notices: $(grep -ac '^LIST LOOP' "$log")"
      fi; } | tee -a "$O/turns.txt"
  done
done

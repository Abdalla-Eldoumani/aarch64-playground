#!/usr/bin/env bash
# Times the phone's lists in WebKit on saved builds, in turns on one machine.
#   bash scripts/lists/run.sh <rounds> <out folder>
# Serves web/site/42c82a72, web/site/ebbb76af and "still", which is the second without the lists' entrance animation.
# Each round runs CI's own part of the feature checks on every build, two browsers at once, with Playwright's whole
# log of every wait. Odd rounds also load watch.mjs, which notes the frames of a list that stays open. Then list.mjs
# opens each list 12 times on each build.
N=$1
O=$(realpath -m "$2")
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web
rm -rf web/site/still
cp -r web/site/ebbb76af web/site/still
sed -i 's/animation:modal-rise [^;}]*/animation:none/' web/site/still/.next/static/css/*.css
grep -l 'anim-modal-rise{animation:none' web/site/still/.next/static/css/*.css || exit 1
port() {
  case $1 in 42c82a72) echo 3001 ;; ebbb76af) echo 3002 ;; still) echo 3003 ;; esac
}
pids=
for s in 42c82a72 ebbb76af still; do
  node web/node_modules/next/dist/bin/next start "web/site/$s" -p "$(port $s)" > "$O/server-$s.log" 2>&1 &
  pids="$pids $!"
done
trap 'kill $pids 2>/dev/null' EXIT
for s in 42c82a72 ebbb76af still; do
  for _ in $(seq 60); do
    curl -sf -o /dev/null "http://localhost:$(port $s)/playground" && break
    sleep 0.5
  done
done
{ uname -r; nproc; free -g | sed -n 2p; } | tee "$O/machine.txt"
for i in $(seq "$N"); do
  order="42c82a72 ebbb76af still"
  watch="--import ./scripts/lists/watch.mjs"
  if [ $((i % 2)) -eq 0 ]; then
    order="ebbb76af 42c82a72"
    watch=
  fi
  for s in $order; do
    OUT="$O/part-$s-$i" JOBS=2 DEBUG=pw:api SITE=http://localhost:$(port $s) node $watch scripts/features/run.mjs ${AREAS:-editing frames input-output keeps machine} > "$O/part-$s-$i.log" 2>&1
    echo "part $i $s${watch:+ watched}: $(grep -aE '^FAIL|checks pass on' "$O/part-$s-$i.log" | tr '\n' ';')" | tee -a "$O/turns.txt"
  done
done
sites="42c82a72=http://localhost:3001 ebbb76af=http://localhost:3002 still=http://localhost:3003"
for c in watches examples; do
  CASE=$c AWAY=1 KEEP=6 REPO=$PWD OUT="$O/list-$c" node scripts/lists/list.mjs "${LISTS:-12}" $sites > "$O/list-$c.txt" 2>&1
  { echo "list of $c:"; tail -n 3 "$O/list-$c.txt"; } | tee -a "$O/turns.txt"
done

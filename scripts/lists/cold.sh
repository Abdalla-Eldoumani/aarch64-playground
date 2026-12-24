#!/usr/bin/env bash
# Why the first list a runner draws is slow.   bash scripts/lists/cold.sh <out folder>
# Serves web/site/ebbb76af and opens the phone's lists in WebKit, a new browser each time, with the folder where Mesa
# keeps the drawing programs it has compiled either empty (cold) or as the runs before left it (kept), and with one
# thing of the list taken away at a time. Then the feature check that failed, cold and kept, and the check that once
# logged a ResizeObserver loop.
O=$(realpath -m "$1")
mkdir -p "$O"
export BROWSER=webkit DEBUG_COLORS=0 WEB=$PWD/web REPO=$PWD
node web/node_modules/next/dist/bin/next start web/site/ebbb76af -p 3002 > "$O/server.log" 2>&1 &
trap "kill $! 2>/dev/null" EXIT
for _ in $(seq 60); do
  curl -sf -o /dev/null http://localhost:3002/playground && break
  sleep 0.5
done
{ uname -r; nproc; free -g | sed -n 2p; lscpu | grep 'Model name'; ls -la ~/.cache; } > "$O/machine.txt" 2>&1
site=ebbb76af=http://localhost:3002
export VARIANTS='{
  "as it is": "",
  "no animation": ".anim-modal-rise{animation:none!important}",
  "fade only": "@keyframes f{from{opacity:0}}.anim-modal-rise{animation-name:f!important}",
  "rise only": "@keyframes r{from{transform:translateY(8px)}}.anim-modal-rise{animation-name:r!important}",
  "no backdrop": "[aria-hidden=true][class*=\"bg-black/50\"]{background:none!important}",
  "no shadow": "[role=listbox]{box-shadow:none!important}",
  "no corners": "[role=listbox]{border-radius:0!important}",
  "no scroll box": "[role=listbox]{overflow:visible!important}",
  "none of these": ".anim-modal-rise{animation:none!important}[aria-hidden=true][class*=\"bg-black/50\"]{background:none!important}[role=listbox]{box-shadow:none!important;border-radius:0!important;overflow:visible!important}"
}'
lists() { # <name> <rounds>, the rest through the environment
  OUT="$O/$1" node scripts/lists/list.mjs "$2" $site > "$O/$1.txt" 2>&1
  { echo "== $1"; grep ' runs, ' "$O/$1.txt"; } | tee -a "$O/turns.txt"
}
FRAMES=loop COLD=1 lists watches-cold 4
FRAMES=loop lists watches-kept 2
FRAMES=loop CASE=examples COLD=1 lists examples-cold 2
VARIANTS='{"as it is": "", "no animation": ".anim-modal-rise{animation:none!important}", "none of these": ".anim-modal-rise{animation:none!important}[aria-hidden=true][class*=\"bg-black/50\"]{background:none!important}[role=listbox]{box-shadow:none!important;border-radius:0!important;overflow:visible!important}"}' COLD=1 lists watches-cold-untouched 5
check() { # <name> <words of the check> <areas>
  JOBS=1 DEBUG=pw:api SITE=http://localhost:3002 OUT="$O/$1" ONLY="$2" node $watch scripts/features/run.mjs $3 > "$O/$1.log" 2>&1
  echo "$1: $(grep -aE '^FAIL|checks pass on' "$O/$1.log" | tr '\n' ';') loops noted: $(grep -ac '^LIST LOOP' "$O/$1.log")" | tee -a "$O/turns.txt"
}
watch="--import ./scripts/lists/watch.mjs"
for i in $(seq 8); do
  MESA_SHADER_CACHE_DIR=$(mktemp -d) check "part-cold-$i" "watched expressions" keeps
  check "part-kept-$i" "watched expressions" keeps
done
watch="--import ./scripts/lists/observers.mjs"
for i in $(seq 8); do
  MESA_SHADER_CACHE_DIR=$(mktemp -d) check "reload-cold-$i" "saved as it is typed" editing
  check "reload-kept-$i" "saved as it is typed" editing
done

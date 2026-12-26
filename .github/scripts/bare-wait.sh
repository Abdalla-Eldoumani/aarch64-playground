#!/bin/bash
# bare-wait.sh <times>: the runner's shape and nothing else. A watch sends TERM
# and ends at once, while the shell waits for a job. Then the shell kills both
# and waits for them, once with a bare wait and once with their numbers. Says
# how often that never ended, and what the shell and the kernel then had.
shape='
leave() {
  trap - EXIT
  trap "" TERM
  kill -KILL -- "-$job" "-$watch" 2> /dev/null
  sleep 0.05
  echo "children the kernel has: [$(cat /proc/$$/task/$$/children | wc -w)], jobs the shell has: $(jobs -l | tr -s " " | cut -d" " -f2- | cut -c1-40 | tr "\n" ";")" >&9
  WAIT 2> /dev/null
}
trap leave EXIT
trap "exit 1" TERM
set -m
(sleep 0.1; kill -TERM $$) &
watch=$!
sleep 600 &
job=$!
set +m
wait "$job"
'
bash --version | head -1
for how in 'wait' 'wait $(jobs -p)'; do
  stuck=0
  : > states
  for _ in $(seq "$1"); do
    timeout -s KILL 3 bash -c "${shape/WAIT/$how}" 9> state 2> /dev/null
    code=$?
    [ $code = 137 ] && { stuck=$((stuck + 1)); sed 's/^/never ended, /' state >> states; } || sed 's/^/ended, /' state >> states
  done
  echo "== $how: never ended $stuck of $1"
  sed -E 's/[0-9]{3,} /N /g' states | sort | uniq -c | sort -rn | head -6
done

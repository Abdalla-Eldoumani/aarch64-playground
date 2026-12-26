#!/bin/bash
# bare-wait.sh <times>: the runner's shape and nothing else. A watch that reads
# until its input ends, sends TERM and ends at once, while the shell waits for
# a job. Then the shell kills both and waits for them: with a bare wait, with
# their numbers, and with a bare wait and a watch that lives on for a moment.
# Says how often that never ended, and what the shell then said, first line only.
shape='
leave() {
  trap - EXIT
  trap "" TERM XFSZ
  kill -KILL -- "-$job" 2> /dev/null
  kill -KILL -- "-$watch" 2> /dev/null
  echo "the watch is $watch, the job is $job" > names
  ulimit -f 4
  WAIT 2> said
}
trap leave EXIT
trap "exit 1" TERM
exec 3<&0 < /dev/null
set -m
(
  while read -r -t 30 -u 3; do :; done
  kill -TERM $$ENDS
) &
watch=$!
sleep 600 3<&- &
job=$!
set +m
wait "$job"
'
bash --version | head -1
cd "$(mktemp -d)" || exit 1
try() {
  local stuck=0 script="${shape/WAIT/$1}" code
  script=${script/ENDS/$2}
  : > lines
  for _ in $(seq "$3"); do
    sleep 0.1 | timeout -s KILL 3 nice bash -c "$script" > /dev/null 2>&1
    code=${PIPESTATUS[1]}
    if [ "$code" = 137 ]; then
      stuck=$((stuck + 1))
      echo "$(head -1 said), $(wc -l < said) lines and more; $(cat names)" >> lines
    fi
  done
  echo "== $1${2:+, the watch goes on with '$2'}: never ended $stuck of $3"
  head -4 lines
}
try 'wait' '' "$1"
try 'wait $(jobs -p)' '' "$1"
try 'wait' '; sleep 5' "$1"

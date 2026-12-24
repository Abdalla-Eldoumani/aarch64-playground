#!/usr/bin/env bash
# How the check of a typed answer does when the first lines are read before the press on the editor (as delivered) and
# after it.   bash scripts/lists/top.sh <out folder>
O=$(realpath -m "$1")
mkdir -p "$O"
export DEBUG_COLORS=0 WEB=$PWD/web SITE=http://localhost:3000 JOBS=1
lscpu | grep 'Model name' | tee "$O/turns.txt"
cp -r scripts/features "$O/before"
git fetch -q --depth=1 origin a757756e82d503941c51bf50bdbaacfd61700e34
git show a757756e82d503941c51bf50bdbaacfd61700e34:scripts/features/where.mjs > "$O/before/where.mjs"
for i in $(seq 12); do
  for where in before after; do
    from=scripts/features
    if [ $where = before ]; then from=$O/before; fi
    BROWSER=webkit NEW=1 ONLY="an answer typed just before" node "$from/run.mjs" frames > "$O/typed-$where-$i.txt" 2>&1
  done
done
for where in before after; do
  { echo "typed answer, read as $where: $(grep -l '^FAIL' "$O/typed-$where"-*.txt | wc -l) of 12 runs failed"
    grep -hA1 '^FAIL' "$O/typed-$where"-*.txt | grep -v '^--' | cut -c1-120 | sort | uniq -c; } | tee -a "$O/turns.txt"
done
# Every other check that reads an exercise's or a lesson's program, with the new reading.
for new in "" 1; do
  BROWSER=webkit JOBS=2 NEW=$new node scripts/features/run.mjs frames keeps 2>&1 | tee "$O/frames$new.txt" | grep -aE '^FAIL|checks pass' | tee -a "$O/turns.txt"
done

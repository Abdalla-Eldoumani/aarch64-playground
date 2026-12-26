// node .github/scripts/runner-stop-loop.mjs <variant> <times> <at once> <busy loops>
// Runs the parity runner's test over and over on a Linux machine with sudo, and
// says what is still there when the stopped run did not end. Run from web/.
//   one     the test that stops the run in the middle, repeated in one file
//   whole   the whole file, <at once> vitest processes side by side
//   traced  like one, and the runner writes down each command and its time
//   gnu-in  like one, with GNU's coreutils inside the sandbox
//   gnu-out like one, with GNU's timeout around the sandbox
//   sudo-ws like one, with the older sudo (sudo.ws)
//   stays   like one, and the watch lives on for 5 s after its signal
// With bare- in front, the runner ends with the bare wait it had before.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

const [named, times, atOnce, busy] = [process.argv[2], ...process.argv.slice(3).map(Number)];
const bare = named.startsWith("bare-");
const variant = named.replace("bare-", "");
const TEST = "lib/test/content/parity-runner.test.ts";
const COPY = "lib/test/content/runner-stop-loop.test.ts";
const SWEEP = "../scripts/parity-sweep.js";
const SWEEP_COPY = "../scripts/parity-sweep-loop.js";

function change(text, pairs) {
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`not in the file: ${from}`);
    text = text.replace(from, () => to);
  }
  return text;
}

// Everything that belongs to one sandbox: who holds its folder's name in the
// command line, and all below it, with the kernel's word on what each waits for.
const LOOK = String.raw`
dir=$1
all=$(ps -eo pid=,ppid=,pgid=,sid=,stat=,wchan:22=,etimes=,args= -ww)
want=" $(grep -F -- "$dir" <<< "$all" | grep -v "grep\|look-at" | awk '{printf "%s ", $1}')"
more=1
while [ $more = 1 ]; do
  more=0
  while read -r pid ppid rest; do
    case "$want" in *" $pid "*) continue;; esac
    case "$want" in *" $ppid "*) want="$want$pid "; more=1;; esac
  done <<< "$all"
done
echo "-- processes of the sandbox: pid ppid pgid sid stat wchan seconds command"
for p in $want; do grep -E "^ *$p " <<< "$all" | tr '\n' ' ' | cut -c1-190; echo; done
for p in $want; do
  [ -d /proc/$p ] || continue
  echo "-- $p: $(tr '\0' ' ' < /proc/$p/cmdline | tail -c 70 | tr '\n' ' ')"
  grep -E '^(State|NSpid|SigPnd|ShdPnd|SigBlk|SigIgn|SigCgt)' /proc/$p/status | tr '\n' ' '; echo
  echo "syscall $(sudo -n cat /proc/$p/syscall)"
  sudo -n cat /proc/$p/stack | head -6 | tr '\n' ' '; echo
  sudo -n ls -l /proc/$p/fd | tail -n +2 | sed 's/.* \([0-9]* -> \)/\1/' | tr '\n' ';'; echo
done
echo "-- its sockets, and who holds the other end"
for i in $(for p in $want; do sudo -n ls -l /proc/$p/fd 2> /dev/null; done | grep -o 'socket:\[[0-9]*' | cut -d[ -f2 | sort -u); do
  sudo -n ss -xpnH | grep -E "[* ]$i " | tr -s ' ' | cut -c1-260
done
echo "-- the sandbox's folder"; ls -la --time-style=full-iso "$dir" "$dir/home/me" "$dir/dev" | cut -c1-120
[ -f "$dir/dev/trace" ] && { echo "-- the end of the trace"; tail -9 "$dir/dev/trace" | cut -c1-230; }
[ -f "$dir/dev/said" ] && { echo "-- what the shell says as it waits, $(wc -l < "$dir/dev/said") lines"; sort "$dir/dev/said" | uniq -c | sort -rn | head -4; }
[ -f "$dir/dev/sudo" ] && { echo "-- the end of the sudo side"; cat "$dir/dev/sudo"; }
`;

const ALIVE = `await run.said(); const stopped = Date.now();
    let first = "";
    try {
      first = await run.alive();
      console.log("TOOK " + (Date.now() - stopped));
    } catch (error) {
      const dir = run.at("").replace(/\\/$/, "");
      const about = spawnSync("bash", ["-c", ${JSON.stringify(LOOK)}, "look-at", dir], { encoding: "utf8" });
      console.log("STUCK, the stop was sent at " + sent / 1000 + ", the sweep had ended at " + stopped / 1000 + ", now " + Date.now() / 1000 + "\\n" + about.stdout + about.stderr);
      let late = "nothing in 12 s more";
      for (let i = 0; i < 120 && late.startsWith("nothing"); i++) {
        if (existsSync(run.at("alive"))) late = "written down after " + (Date.now() - stopped) + " ms: " + JSON.stringify(readFileSync(run.at("alive"), "utf8")) + ", home " + run.home();
        else await new Promise((go) => setTimeout(go, 100));
      }
      const end = existsSync(run.at("dev/trace")) ? "\\n-- the trace in the end\\n" + readFileSync(run.at("dev/trace"), "utf8").split("\\n").slice(-25).join("\\n") : "";
      console.log("LATE " + late + end);
      throw error;
    }
    expect(first).toBe("/proc/1\\n");`;

let test = change(fs.readFileSync(TEST, "utf8"), [
  [`run.stop();\n    expect(await run.ended).toBe(130);\n    expect(run.said()).toMatch(/could not`, `const sent = Date.now();\n    run.stop();\n    expect(await run.ended).toBe(130);\n    expect(run.said()).toMatch(/could not`],
  [`expect(await run.alive()).toBe("/proc/1\\n");`, ALIVE],
  ["timeout: 60_000", "timeout: 120_000"],
]);
if (variant !== "whole") {
  test = change(test, [[
    `it("ends by itself and leaves nothing when it is stopped in the middle", async ({ onTestFinished }) => {`,
    `it.for(Array.from({ length: ${times} }, (_, i) => i))("LOOP %i", async (_i, { onTestFinished }) => {`,
  ]]);
}
let sweep = fs.readFileSync(SWEEP, "utf8");
if (bare) sweep = change(sweep, [["  wait $(jobs -p) 2> /dev/null\n", "  wait\n"]]);
if (variant === "traced") {
  sweep = change(sweep, [[
    `ROOT="$HOME/$1"\n`,
    `exec 9>>/dev/trace; BASH_XTRACEFD=9; PS4='+ $EPOCHREALTIME $BASHPID '; set -x\nROOT="$HOME/$1"\n`,
  ], [
    // What the shell takes for a running job, and what the kernel has.
    bare ? "  wait\n" : "  wait $(jobs -p) 2> /dev/null\n",
    `  : "jobs the shell has: $(jobs -l | tr -s " " | cut -c1-60 | tr "\\n" ";")"; : "children the kernel has: $(< /proc/$$/task/$$/children)"\n` +
      // What the shell says while it waits, up to 40 kB of it.
      (bare ? '  trap "" XFSZ; ulimit -f 40; wait 2>> /dev/said\n' : "  wait $(jobs -p) 2> /dev/null\n"),
  ]]);
  // The sudo side writes down how it ended: a killed sandbox shows there.
  test = change(test, [
    [`["-n", "timeout", "-s", "KILL", "60", ...inside`,
      `["-n", "bash", "-c", 'dir=$1; shift; "$@"; echo "$? at $EPOCHREALTIME" > "$dir/dev/sudo"', "sudo-side", root.replace(/.$/, ""), "timeout", "-s", "KILL", "60", ...inside`],
  ]);
}
if (variant === "stays") sweep = change(sweep, [["  kill -TERM $$\n) &\nwatch=$!", "  kill -TERM $$; sleep 5\n) &\nwatch=$!"]]);
if (sweep !== fs.readFileSync(SWEEP, "utf8")) {
  fs.writeFileSync(SWEEP_COPY, sweep);
  test = change(test, [[`"parity-sweep.js"`, `"parity-sweep-loop.js"`]]);
}
if (variant === "gnu-in") {
  const names = fs.readdirSync("/usr/bin").filter((name) => /^gnu[a-z0-9]+$/.test(name) && fs.existsSync(`/usr/bin/${name.slice(3)}`));
  console.log(`GNU's programs here: ${names.join(" ") || "none"}`);
  test = change(test, [[`  if (file) writeFileSync`, `  for (const name of ${JSON.stringify(names)}) symlinkSync("/usr/bin/" + name, at("tools/" + name.slice(3)));\n  if (file) writeFileSync`]]);
}
if (variant === "gnu-out") test = change(test, [[`"timeout", "-s"`, `"gnutimeout", "-s"`]]);
if (variant === "sudo-ws") test = change(test, [[`    "sudo", ["-n"`, `    "sudo.ws", ["-n"`]]);
fs.writeFileSync(COPY, test);

const run = () => new Promise((resolve) => {
  const only = variant === "whole" ? [] : ["-t", "LOOP"];
  const child = spawn("npx", ["vitest", "run", `--maxConcurrency=${atOnce}`, "--reporter=verbose", COPY, ...only], {
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", CI: "1" },
  });
  let out = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { out += chunk; });
  child.on("close", () => resolve(out));
});

const loops = Array.from({ length: busy }, () => spawn("sh", ["-c", "while :; do :; done"]));
const before = Date.now();
let out = "";
try {
  if (variant === "whole") {
    let left = times;
    await Promise.all(Array.from({ length: atOnce }, async () => { while (left-- > 0) { const one = await run(); out += one; } }));
  } else out = await run();
} finally {
  for (const loop of loops) loop.kill("SIGKILL");
}

const count = (pattern) => (out.match(pattern) ?? []).length;
const took = [...out.matchAll(/^TOOK (\d+)/gm)].map((match) => Number(match[1])).sort((a, b) => a - b);
const stuck = count(/^STUCK/gm);
console.log(`== ${named}, ${busy} busy loops, ${atOnce} at once: ended ${took.length}, stuck ${stuck}, tests failed ${count(/^\s*× /gm)}, ` +
  `written down after ms min ${took[0]} median ${took[took.length >> 1]} max ${took.at(-1)}; ${Math.round((Date.now() - before) / 1000)} s, load ${os.loadavg().map((n) => n.toFixed(1))}`);
const late = {};
for (const line of out.match(/^LATE.*$/gm) ?? []) late[line] = (late[line] ?? 0) + 1;
console.log(late);
// Two failures in full, and whatever failed in another way.
const shown = out.split(/^(?=STUCK)/m).slice(1, variant === "traced" ? 9 : 2);
for (const part of shown) console.log(part.split(/\n\n ?[✓×↓❯]/)[0].slice(variant === "traced" ? -2600 : 0).slice(0, 14_000));
if (took.length + stuck < times) console.log(`not all ran:\n${spawnSync("tail", ["-60"], { input: out, encoding: "utf8" }).stdout}`);

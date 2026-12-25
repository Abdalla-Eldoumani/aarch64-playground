import { spawn, spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

// The half of scripts/parity-sweep.js that runs in a person's home on the
// course server, and what a stopped run leaves there. It deletes files and
// kills processes, so these tests give even a wrong one nothing to lose (see
// SANDBOX), which takes Linux and root: they run in CI.
const SCRIPT = path.join(process.cwd(), "..", "scripts", "parity-sweep.js");
const { RUNNER } = createRequire(import.meta.url)(SCRIPT) as { RUNNER: string };

it.skipIf(process.platform === "win32")("the runner is a script bash can read", () => {
  const bash = spawnSync("bash", ["-n"], { input: RUNNER, encoding: "utf8" });
  expect([bash.status, bash.stderr]).toEqual([0, ""]);
});

// <root> <uid:gid> <command>: runs the command with <root> as its whole file
// system. That holds the system's programs, read-only, and a home made for the
// test. It has mounts and processes of its own, so nothing else can be named,
// deleted or killed from in there. Then it writes down who is still alive.
const SANDBOX = `
set -e
mount --bind /usr "$1/usr"
mount -o remount,bind,ro "$1/usr"
mount --bind /dev/null "$1/dev/null"
chroot --userspec="$2" "$1" /usr/bin/env -i HOME=/home/me PATH=/tools:/usr/bin bash -c "$3" || true
for p in /proc/[0-9]*; do [ -z "$(tr -d '\\0' < "$p/cmdline")" ] || echo "$p"; done > "$1/counting"
mv "$1/counting" "$1/alive"
`;

// The ssh on the sweep's PATH. As sshd does, it ends the command's stdin when
// the connection goes and sends the command no signal. A file named down
// refuses the connection, and one named silent takes the next one and never
// answers it. A runner that does not stop is killed after a minute.
const SSH = (root: string) => `#!${process.execPath}
const { existsSync, renameSync } = require("node:fs");
const root = ${JSON.stringify(root)};
if (existsSync(root + "/down")) process.exit(255);
if (existsSync(root + "/silent")) {
  renameSync(root + "/silent", root + "/asked");
  setInterval(() => {}, 1000);
} else {
  const inside = ["unshare", "--mount-proc", "--pid", "--fork", "--kill-child", "bash", "-c", ${JSON.stringify(SANDBOX)}, "sandbox"];
  const user = process.getuid() + ":" + process.getgid();
  const sshd = require("node:child_process").spawn(
    "sudo", ["-n", "timeout", "-s", "KILL", "60", ...inside, root, user, process.argv.at(-1)], { detached: true },
  );
  sshd.stdin.on("error", () => {});
  process.stdin.pipe(sshd.stdin);
  sshd.stdout.pipe(process.stdout);
  sshd.stderr.pipe(process.stderr);
  sshd.on("close", (code) => process.exit(code ?? 1));
}
`;

// The sweep's own server side, over programs that are shell scripts: m4 and
// gcc in the sandbox only copy them.
const SWEEP = `
const { materialize, readServerResults, runServerSide } = require(process.argv[1]);
const programs = JSON.parse(process.argv[2]);
materialize(programs);
runServerSide(programs).then((done) => done && console.log("read " + JSON.stringify(readServerResults(programs))));
`;
const script = (id: string, body: string) => ({
  id, program: `#!/bin/bash\n${body}\n`, args: [], stdin: "", vfs: {}, limit: 600,
});
const QUICK = script("a-quick", "echo done\nexit 3");
const STAYS = script("b-stays", "echo up\nsleep 600");

/** The processes with these words in their command line, each word ended by a zero byte. */
const processesOf = (words: string) =>
  readdirSync("/proc").filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(words);
    } catch {
      return false; // no process, or one that has just ended
    }
  });

/** A sweep on its way, and the account on the server it runs in, which goes when the test is over. */
function sweep(whenOver: (clean: () => void) => void, programs: object[], file?: "silent") {
  const dir = mkdtempSync(path.join(tmpdir(), "parity-runner-"));
  const at = (name: string) => path.join(dir, "root", name);
  for (const name of ["usr", "dev", "tools", "home/me"]) mkdirSync(at(name), { recursive: true });
  for (const name of ["bin", "lib", "lib64"]) symlinkSync(`usr/${name}`, at(name));
  writeFileSync(at("dev/null"), "");
  writeFileSync(at("home/me/keep.txt"), "a person's own file\n");
  writeFileSync(at("tools/m4"), '#!/bin/bash\ncat "$1"\n', { mode: 0o755 });
  writeFileSync(at("tools/gcc"), '#!/bin/bash\ncp "$1" "$3"\nchmod +x "$3"\n', { mode: 0o755 });
  if (file) writeFileSync(at(file), "");
  mkdirSync(path.join(dir, "path"));
  writeFileSync(path.join(dir, "path/ssh"), SSH(at("")), { mode: 0o755 });

  const child = spawn(process.execPath, ["-e", SWEEP, SCRIPT, JSON.stringify(programs)], {
    env: {
      ...process.env,
      PATH: `${path.join(dir, "path")}:${process.env.PATH}`,
      PARITY_HOST: "me@there",
      PARITY_SCRATCH: path.join(dir, "scratch"),
    },
  });
  let said = "";
  child.stdout.on("data", (chunk) => { said += chunk; });
  child.stderr.on("data", (chunk) => { said += chunk; });
  const ended = new Promise((resolve) => child.on("close", resolve));
  whenOver(() => {
    child.kill("SIGKILL");
    // Empty out here, where the sandbox's mounts are not seen, or this stops.
    rmdirSync(at("usr"));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    at,
    ended,
    said: () => said,
    stop: () => child.kill("SIGINT"),
    home: () => readdirSync(at("home/me"), { recursive: true }).map(String).sort(),
    /** Once the program that stays runs, in a folder in the home. */
    async up() {
      await vi.waitFor(() => {
        const folder = readdirSync(at("home/me")).find((name) => name.startsWith("parity-"));
        expect(readFileSync(at(`home/me/${folder}/server-results/b-stays/stdout`), "utf8")).toBe("up\n");
      }, 20_000);
    },
    /** The processes left once the runner is gone: the one that writes them down. */
    alive: () => vi.waitFor(() => readFileSync(at("alive"), "utf8"), 20_000),
  };
}

describe.runIf(process.platform === "linux" && process.env.CI)("a run on the server", { concurrent: true, timeout: 60_000 }, () => {
  it("brings back what every program did and takes its folder away", async ({ onTestFinished }) => {
    const run = sweep(onTestFinished, [QUICK]);
    expect(await run.ended, run.said()).toBe(0);
    expect(JSON.parse(run.said().split("read ")[1])).toMatchObject({ "a-quick": { built: true, stdout: "done\n", exit: 3 } });
    expect(run.home()).toEqual(["keep.txt"]);
  });

  it("ends by itself and leaves nothing when it is stopped in the middle", async ({ onTestFinished }) => {
    const run = sweep(onTestFinished, [QUICK, STAYS]);
    await run.up();
    writeFileSync(run.at("down"), ""); // so that the look afterwards cannot clean up for the runner
    run.stop();
    expect(await run.ended).toBe(130);
    expect(run.said()).toMatch(/could not see that ~\/parity-\w+ is gone from the server/);
    expect(await run.alive()).toBe("/proc/1\n");
    expect(run.home()).toEqual(["keep.txt"]);
  });

  it("is cleaned up after when the runner is killed outright", async ({ onTestFinished }) => {
    const run = sweep(onTestFinished, [STAYS]);
    await run.up();
    const folder = /~\/(parity-\w+)/.exec(run.said())?.[1];
    const runner = processesOf(`\0runner\0${folder}\0`);
    expect(runner).not.toEqual([]);
    spawnSync("kill", ["-KILL", ...runner]);
    await run.ended;
    expect(run.said()).toMatch(/nothing left there/);
    expect(run.home()).toEqual(["keep.txt"]);
  });

  it("does not touch a folder of its name that it did not make, when it is stopped before the server answers", async ({ onTestFinished }) => {
    const run = sweep(onTestFinished, [QUICK], "silent");
    await vi.waitFor(() => expect(existsSync(run.at("asked"))).toBe(true), 20_000);
    const folder = /~\/(parity-\w+)/.exec(run.said())?.[1];
    mkdirSync(run.at(`home/me/${folder}`));
    writeFileSync(run.at(`home/me/${folder}/theirs.txt`), "");
    run.stop();
    expect(await run.ended).toBe(130);
    expect(run.home()).toEqual(["keep.txt", folder, `${folder}/theirs.txt`]);
  });
});

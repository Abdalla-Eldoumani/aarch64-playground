import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// .github/workflows/check.yml says some things more than once, and GitHub
// checks none of the copies against each other: the jobs ci waits for, the
// two conditions that read the branch, the vitest shard count, the corpus
// test the cargo job skips by name, the skip on web-build's browser smoke,
// and the feature checks split over the features job's matrix. The workflow
// is read as text one level above web/ (vitest's cwd), as
// .github/scripts/check-pins.js reads it. The last blocks pin the triggers of
// refresh-stars.yml, whose every run starts a production build, and the npm
// directories dependabot.yml watches.
const ROOT = path.join(process.cwd(), "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
const WORKFLOW = read(".github/workflows/check.yml").split(/\r?\n/);

// A push to integration only warms caches, so the jobs that only test skip
// it; the coverage floors run where the whole suite gates a landing; the
// feature checks and the server record's check run on every pull request into
// main; ci's name marks the warm-up run with the skip's negation.
const SKIP = "github.event_name != 'push' || github.ref_name != 'integration'";
const GATE = "github.ref_name == 'main' || github.head_ref == 'integration'";
const INTO_MAIN = "github.base_ref == 'main'";
const WARM_UP = "github.event_name == 'push' && github.ref_name == 'integration'";

/** Each job under `jobs:` with its own lines. */
function jobs(lines: string[]) {
  const result = new Map<string, string[]>();
  let block: string[] = [];
  for (const line of lines.slice(lines.indexOf("jobs:") + 1)) {
    const id = line.match(/^ {2}([\w-]+):$/)?.[1];
    if (id) result.set(id, (block = []));
    else block.push(line);
  }
  return result;
}

const JOBS = jobs(WORKFLOW);

function job(id: string) {
  const lines = JOBS.get(id);
  if (!lines) throw new Error(`check.yml has no ${id} job`);
  return lines;
}

/** A key set on the job itself (four spaces in) or on a step (eight). */
const key = (lines: string[], name: string, indent = 4) =>
  lines
    .map((line) => line.match(new RegExp(`^ {${indent}}${name}: (.*)$`))?.[1])
    .find((value) => value !== undefined);

/** A job's steps, each with its own lines, its `- ` turned to spaces. */
function steps(lines: string[]) {
  const result: string[][] = [];
  for (const line of lines) {
    if (line.startsWith("      - ")) result.push([line.replace("- ", "  ")]);
    else result.at(-1)?.push(line);
  }
  return result;
}

/**
 * The fns whose line starts `fn ` right under a run of stretches that each go
 * from `#[` at column 0 to a first `]` ending its line, when the run holds
 * `#[test]` and not `#[ignore`. In an integration test a top-level test's
 * full name is the bare fn name, which is what --exact compares.
 * shortcut: these pass though cargo would not run the fn as the skip expects:
 * a `mod m {` whose body stays at column 0 (cargo names the test `m::...`,
 * which the --exact skip misses); `#[cfg_attr(..., ignore)]`; and, above
 * `#[test]`, `#[ignore = "..."]` with a `]` in its reason or `#[ignore]` with
 * a comment after it on its line (cargo ignores the fn); revisit if
 * c_corpus.rs gains an inline module or any of these attribute forms.
 */
function liveTests(source: string) {
  return [...source.matchAll(/((?:^#\[[^\]]*\]\r?\n)+)^fn (\w+)/gm)]
    .filter(([, attributes]) => attributes.includes("#[test]") && !attributes.includes("#[ignore"))
    .map(([, , name]) => name);
}

describe("check.yml", () => {
  it("makes ci wait for every other job", () => {
    const needs = (key(job("ci"), "needs")?.match(/^\[(.*)\]$/)?.[1] ?? "").split(",").map((id) => id.trim());
    const others = [...JOBS.keys()].filter((id) => id !== "ci");
    expect(
      others.filter((id) => !needs.includes(id)),
      "jobs missing from ci's needs",
    ).toEqual([]);
    expect(
      needs.filter((id) => !others.includes(id)),
      "ci's needs names a job that does not exist",
    ).toEqual([]);
  });

  it("gives every job the run it is meant for", () => {
    const conditions = Object.fromEntries([...JOBS].map(([id, lines]) => [id, key(lines, "if")]));
    expect(conditions, "each job's if:").toEqual({
      wasm: undefined,
      rust: SKIP,
      corpus: SKIP,
      "web-static": SKIP,
      "web-build": undefined,
      "server-record": INTO_MAIN,
      features: INTO_MAIN,
      "web-test": SKIP,
      coverage: GATE,
      ci: "always()",
    });
  });

  it("holds the server record to the tree, and lets no job or step fail unseen", () => {
    const run = steps(job("server-record")).at(-1) ?? [];
    expect(key(run, "run", 8)).toBe("node scripts/parity-sweep.js --check");
    expect(key(run, "if", 8), "a condition on the check").toBeUndefined();
    expect(WORKFLOW.filter((line) => line.includes("continue-on-error"))).toEqual([]);
  });

  it("runs web-build's browser smoke on every run but the warm-up push", () => {
    // web-build runs on the warm-up push to refill its cache; the steps after
    // size-limit test, so each skips that push, as the jobs that only test do.
    const all = steps(job("web-build"));
    const smoke = all.slice(all.findIndex((step) => key(step, "name", 8) === "size-limit") + 1);
    expect(
      smoke.map((step) => key(step, "name", 8)),
      "web-build's steps after size-limit: chromium, then the server, then the smoke",
    ).toEqual(["install chromium", "start the production server", "browser smoke"]);
    expect(
      smoke.at(-1)?.some((line) => line.trim() === "run: node scripts/browser-smoke.mjs"),
      "web-build's last step runs the smoke",
    ).toBe(true);
    for (const step of smoke) {
      expect(key(step, "if", 8), `${key(step, "name", 8)}'s if:`).toBe(`steps.paths.outputs.build == 'true' && (${SKIP})`);
    }
  });

  it("installs browsers only through the action that leaves a slow mirror", () => {
    const own = ["check.yml", "browser.yml"].filter((file) => read(`.github/workflows/${file}`).includes("npx playwright"));
    expect(own, "workflows with an install of their own").toEqual([]);
  });

  it("writes each condition on the branch the same way everywhere", () => {
    const stray = WORKFLOW.flatMap((line, i) =>
      /github\.(ref_name|head_ref|base_ref)\b/.test(
        [SKIP, GATE, INTO_MAIN, WARM_UP].reduce((rest, condition) => rest.replaceAll(condition, ""), line),
      )
        ? [`line ${i + 1}: ${line.trim()}`]
        : [],
    );
    expect(stray, "a branch condition that differs from its other copies").toEqual([]);
    const copies = (condition: string) => WORKFLOW.filter((line) => line.includes(condition)).length;
    expect(copies(GATE), "copies of the coverage gate (the COVERAGE flag, the blob upload, the coverage job)").toBe(3);
    expect(copies(INTO_MAIN), "copies of the pull request into main (the build's upload, the server-record and features jobs)").toBe(3);
    expect(copies(WARM_UP), "copies of the warm-up run's test in ci's name").toBe(1);
  });

  it("gives every feature check to exactly one part of each browser", () => {
    const lines = job("features");
    const areas = readdirSync(path.join(ROOT, "scripts/features/checks")).map((file) => file.replace(/\.mjs$/, ""));
    // A part that names no areas runs them all, as the runner does without arguments.
    const parts = [...lines.join("\n").matchAll(/^ {10}- browser: (\w+)$(?:\n {12}areas: (.+)$)?/gm)].map(
      ([, browser, named]) => ({ browser, areas: named?.split(" ") ?? areas }),
    );
    expect(parts.length, "the parts read here, against the items of the matrix").toBe(
      lines.filter((line) => line.startsWith("          - ")).length,
    );
    /** How many checks the runner has for these areas, or for all of them. */
    const count = (browser: string, only: string[]) => {
      const env = { ...process.env, BROWSER: browser, ONLY: "", NEW: "" };
      const args = [path.join(ROOT, "scripts/features/run.mjs"), "--list", ...only];
      const dir = mkdtempSync(path.join(tmpdir(), "features-"));
      const list = openSync(path.join(dir, "list"), "w");
      try {
        // Into a file: the runner exits on its last line, the count, and a pipe that is full by then drops it.
        execFileSync(process.execPath, args, { env, stdio: ["ignore", list, "inherit"] });
        return Number(/^(\d+) checks/m.exec(readFileSync(path.join(dir, "list"), "utf8"))?.[1]);
      } finally {
        closeSync(list);
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect([...new Set(parts.map((part) => part.browser))].sort(), "the browsers").toEqual(["chromium", "firefox", "webkit"]);
    for (const browser of ["chromium", "firefox", "webkit"]) {
      const own = parts.filter((part) => part.browser === browser).map((part) => part.areas);
      expect(own.flat().sort(), `the areas of ${browser}'s parts, each once`).toEqual([...areas].sort());
      const counts = own.map((part) => count(browser, part));
      expect(
        counts.reduce((sum, checks) => sum + checks, 0),
        `${browser}'s parts (${counts.join(" + ")}) against its whole list`,
      ).toBe(count(browser, []));
    }
    const run = steps(lines).find((step) => key(step, "name", 8) === "feature checks") ?? [];
    expect(key(run, "run", 8)).toBe("node scripts/features/run.mjs ${{ matrix.areas }}");
    expect(key(run, "BROWSER", 10)).toBe("${{ matrix.browser }}");
    // Each count starts a node process of its own.
  }, 30_000);

  it("runs every vitest shard and divides the suite by the number of shards", () => {
    const lines = job("web-test");
    const start = lines.indexOf("      matrix:");
    const end = lines.findIndex((line, i) => i > start && !line.startsWith("       "));
    const matrix = lines.slice(start + 1, end).map((line) => line.trim());
    // strategy.job-total counts every combination, so shard is the only key.
    expect(matrix, "web-test's matrix").toEqual([expect.stringMatching(/^shard: \[[\d, ]+\]$/)]);
    const shards = matrix[0].slice("shard: [".length, -1).split(",").map(Number);
    expect(shards, "shard numbers, 1 to the count").toEqual(Array.from(shards, (_, i) => i + 1));
    const divisor = lines
      .map((line) => line.match(/--shard=\$\{\{ matrix\.shard \}\}\/(\$\{\{ strategy\.job-total \}\}|\d+)/)?.[1])
      .find(Boolean);
    expect(
      divisor === "${{ strategy.job-total }}" ? shards.length : Number(divisor),
      `vitest's --shard divisor (${divisor}) against the matrix's ${shards.length} shards`,
    ).toBe(shards.length);
  });

  it("skips in cargo test only the corpus test the corpus shards run", () => {
    // Every line whose first non-blank character is not `#`, in any job or key:
    // a new step's --skip without --exact on its line fails.
    const skipping = WORKFLOW.flatMap((line, i) =>
      !line.trimStart().startsWith("#") && line.includes("--skip") ? [{ line, at: `line ${i + 1}: ${line.trim()}` }] : [],
    );
    expect(skipping, "lines of check.yml that pass --skip").not.toEqual([]);
    const live = liveTests(read("emulator/tests/c_corpus.rs"));
    for (const { line, at } of skipping) {
      // Without --exact, libtest skips every test in every binary whose name
      // contains the filter; with it, only tests named exactly that.
      // shortcut: --exact counts anywhere on the line, a trailing comment
      // included; revisit if a skip line ever carries a comment.
      // shortcut: a name is read only as word characters and `:` straight
      // after `--skip ` or `--skip=`, so a quoted name, a ${{ }} expression or
      // extra spaces are not checked against c_corpus.rs; revisit if a skip
      // takes one of those forms.
      expect(line, `${at} needs --exact on the same line`).toMatch(/--exact\b/);
      for (const [, skip] of line.matchAll(/--skip[= ]([\w:]+)/g)) {
        expect(live, `${at} skips ${skip}, which is not one of these c_corpus.rs tests`).toContain(skip);
      }
    }
  });
});

describe("refresh-stars.yml", () => {
  it("runs on the weekly schedule and by hand, not on a star", () => {
    const lines = read(".github/workflows/refresh-stars.yml").split(/\r?\n/);
    const from = lines.indexOf("on:") + 1;
    const to = lines.findIndex((line, i) => i >= from && /^\S/.test(line));
    const triggers = lines.slice(from, to).flatMap((line) => line.match(/^ {2}([\w-]+):/)?.[1] ?? []);
    expect(triggers, "the events under on:").toEqual(["schedule", "workflow_dispatch"]);
  });
});

describe("dependabot.yml", () => {
  it("watches both npm lockfiles the deploy installs from", () => {
    // vercel.json's install command runs npm ci at the root, then in web/.
    const watched = [
      ...read(".github/dependabot.yml").matchAll(/^ {2}- package-ecosystem: npm\r?\n {4}directory: (\S+)$/gm),
    ].map(([, directory]) => directory);
    expect(watched.sort(), "the npm entries' directories").toEqual(["/", "/web"]);
    for (const directory of watched) {
      expect(existsSync(path.join(ROOT, directory, "package-lock.json")), `${directory} has a package-lock.json`).toBe(true);
    }
  });
});

#!/usr/bin/env node
/*
 * Brotli budget for the JavaScript each route's document loads.
 *
 * size-limit can only glob file names, and webpack renumbers the shared
 * chunks whenever the module graph moves, which once left the xterm budget
 * measuring nothing. This reads the build's own manifests instead: the root
 * set from build-manifest.json, and each route's set from
 * app-build-manifest.json, or from the prerendered page's <script src> tags
 * when the build emits no such manifest.
 *
 * It also holds every DOMPurify in the built chunks to the `overrides` pin in
 * web/package.json (checkDompurify below).
 *
 *   node scripts/bundle-budget.js
 *
 * Exits 0 when every route is inside its limit and every DOMPurify is at the
 * pin or newer, 1 otherwise.
 */

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const WEB_DIR = path.join(__dirname, "..", "web");
const NEXT_DIR = path.join(WEB_DIR, ".next");

/**
 * One budget per prerendered page. `page` is the app-build-manifest key and
 * `document` the prerendered HTML used when that manifest is absent. Each
 * limit is the measured brotli size plus ten percent; a limit far above the
 * measurement can never fire, so it is a bug.
 */
const ROUTES = [
  {
    name: "landing document js (every chunk / loads)",
    page: "/page",
    document: "index.html",
    // 211.26 kB brotli measured (2026-10-28). Raised 62 B (2026-11-18) for the
    // real-time request and the unmount stop: 211,936 -> 211,998 B locally,
    // 211.97 -> 212.02 kB in CI. Raised 125 B (2026-11-18) for the window-size
    // request, the largest growth measured: +96 to +125 B by checkout path
    // (212,000 -> 212,125 B at one), 212.05 -> 212.16 kB in CI. Raised 223 B
    // (2026-11-22) for gdb's n and s in the hub: 211,999 -> 212,222 B locally.
    // Raised 1,087 B (2026-12-22) for next 16.5.3, 1,065 of it in Next's own
    // router, React and link chunks: 212,222 -> 213,309 B locally. Raised 856 B
    // (2026-12-23) for the presses kept before React answers, the words for a
    // register a library call wiped, the save on leaving and a list's focus:
    // 213,309 -> 214,165 B locally. Raised 500 B (2026-12-24) for asking again
    // for a part, a style sheet or the emulator that did not load: 214,691 B
    // locally with it. Raised 371 B (2026-12-23) for recent programs that hold
    // every file and the rule for a full store, and 1,717 B (2026-12-24) for
    // long files stored once, room worked out before the write, and the other
    // tab's program: 216,730 B locally with all of it. Raised 150 B
    // (2026-12-24) for the seams that let the playground put two tabs' writes
    // together and tell when an example is all gone: 216,893 B locally.
    // Raised 870 B (2026-12-25) for the table of what the machine is doing,
    // input that comes while a program runs and a bookmark restored in one run:
    // 216,982 -> 217,852 B locally. Raised 50 B more for the same (2026-12-25):
    // CI's build grew by more, 217.05 -> 217.97 kB. Raised 249 B (2026-12-25)
    // for the warning about a text after a `;`: 217,852 -> 218,101 B locally.
    // Raised 253 B (2026-12-25) for a check that ends when its program changes:
    // 218,101 -> 218,354 B locally, 218.09 -> 218.33 kB in CI. Raised 123 B
    // (2026-12-26) for a student's files kept as bytes: 218,463 -> 218,586 B
    // locally. Raised 68 B (2026-12-27) for a backspace that takes a whole
    // letter, in the file of the console's plain text, and a count of gdb's
    // instruction steps, which the hub's run keeps: 218,586 -> 218,654 B
    // locally. Raised 423 B (2026-12-27) for a save that brings its program
    // back: the hub assembles it again and holds its console.
    // 218,646 -> 219,069 B locally. Raised 688 B (2026-12-27) for the files
    // programs write: what a snapshot carries of them, how they go back on the
    // machine, and which had no room there: 219,093 -> 219,781 B locally. Raised
    // 73 B (2026-12-27) for the lines of a terminal program, which the hub
    // counts in the editor's files: 219,795 -> 219,868 B locally. Raised
    // 1,100 B (2026-12-31) for the hub's two functions that record a run and go
    // to a step of it, and the line of what a student does meanwhile:
    // 219.84 -> 220.94 kB locally. Raised 5,312 B (2026-12-31) for the sheet: the
    // page's own run, the build that follows the typing, the timeline and the
    // drawing beside the code, less the demo's walk: 220,065 -> 226,301 B locally.
    // Raised 2,235 B (2027-01-01) for the line of presses that the newest one
    // wins, and what is pressed and typed before the editor is there: 226.30 -> 228.53 kB locally.
    // Raised 60 B (2027-01-01) for the width of the values at the rows' ends: 228.61 kB locally.
    // Raised 425 B more (2027-01-01) for the signs on the run buttons, and the run's
    // report in a file of its own.
    // Raised 410 B (2027-01-02) for the rows of a sheet with lines folded away:
    // 229,052 -> 229,456 B locally. Raised 80 B more (2027-01-02) for the rows of a
    // box between two lines, and a marker that jumps with its line: 229,535 B locally.
    // Raised 390 B (2027-01-02) for a console that is followed in every browser, the
    // height that the registers ask for, and a page that draws its column again only
    // where that changed: 229,535 -> 229,925 B locally.
    limit: 229_955,
  },
  {
    name: "playground document js (every chunk /playground loads)",
    page: "/playground/page",
    document: "playground.html",
    // 225.12 kB brotli measured (2026-10-28). Raised 125 B (2026-11-18) for the
    // window-size request, the largest growth measured: +96 to +125 B by
    // checkout path (225,939 -> 226,064 B at one), 225.99 -> 226.10 kB in CI.
    // Raised 223 B (2026-11-22) for gdb's n and s in the hub: 226,028 ->
    // 226,251 B locally. Raised 1,087 B (2026-12-22) for next 16.5.3, as above:
    // 226,256 -> 227,343 B locally. Raised 850 B (2026-12-23) for the same
    // four as above: 227,343 -> 228,193 B locally. Raised 500 B (2026-12-24)
    // for asking again, as above: 228,695 B locally with it. Raised 533 B
    // (2026-12-23) and 1,728 B (2026-12-24) for the same recent programs as
    // above: 230,902 B locally with all of it. Raised 160 B (2026-12-24) for
    // the same seams as above: 231,065 B locally. Raised 80 B (2026-12-24) for
    // the one place that ends a line at its comment and a watch's size after
    // `.fill`: 228.73 -> 228.81 kB in CI. Raised 1,424 B (2026-12-24) for the
    // code that puts two tabs' writes together, which now comes with the page
    // and not after it (1,204 B less then), to name its first write too:
    // 231,075 -> 232,499 B locally, and 232,527 B with both. Raised 870 B
    // (2026-12-25) for the same three as above: 232,527 -> 233,397 B locally.
    // Raised 261 B (2026-12-25) for the same warning as above: 233,397 ->
    // 233,658 B locally. Raised 240 B (2026-12-25) for the end of a check, as
    // above: 233,658 -> 233,898 B locally, 233.63 -> 233.87 kB in CI. Raised
    // 123 B (2026-12-26) for the same files as above: 234,007 -> 234,130 B
    // locally. Raised 68 B (2026-12-27) for the same two: 234,130 -> 234,198 B
    // locally. Raised 431 B (2026-12-27) for the same save as above:
    // 234,191 -> 234,622 B locally. Raised 699 B (2026-12-27) for the same files
    // programs write as above: 234,652 -> 235,351 B locally. Raised 70 B
    // (2026-12-27) for the same lines as above: 235,375 -> 235,445 B locally.
    // Raised 1,110 B (2026-12-31) for the same two functions and their line as
    // above: 235.41 -> 236.52 kB locally. Raised 4,733 B (2026-12-31) for the same
    // sheet as above: 235,356 -> 241,317 B locally. Raised 2,240 B (2027-01-01)
    // for the same two as above: 241.32 -> 243.55 kB locally.
    // Raised 60 B (2027-01-01) for the same width: 243.63 kB locally.
    // Raised 410 B (2027-01-02) for the same rows: 243,388 -> 243,792 B locally.
    // Raised 230 B (2027-01-02) for the same column: 244,278 B locally.
    limit: 244_310,
  },
];

// The same compression @size-limit/file applies, so the two tools' numbers
// match.
function brotliBytes(file) {
  return zlib.brotliCompressSync(fs.readFileSync(file), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Print bytes the way size-limit does, so both halves of `npm run size` read alike. */
function format(bytes) {
  return `${(bytes / 1000).toFixed(2)} kB`;
}

/** The chunks every App Router document loads, whatever route it serves. */
function rootChunks() {
  const manifest = readJson(path.join(NEXT_DIR, "build-manifest.json"));
  return [...(manifest.rootMainFiles || []), ...(manifest.polyfillFiles || [])];
}

/** The chunks one route adds on top of the root set. */
function routeChunks(route) {
  const appManifest = path.join(NEXT_DIR, "app-build-manifest.json");
  if (fs.existsSync(appManifest)) {
    const pages = readJson(appManifest).pages || {};
    const entry = pages[route.page];
    if (entry) return entry;
  }
  const html = fs.readFileSync(path.join(NEXT_DIR, "server/app", route.document), "utf8");
  const tags = html.match(/<script src="\/_next\/(static\/chunks\/[^"]+\.js)"/g) || [];
  return tags.map((tag) => tag.replace(/^<script src="\/_next\//, "").replace(/"$/, ""));
}

function measure(route) {
  const files = [...new Set([...rootChunks(), ...routeChunks(route)])].sort();
  if (files.length === 0) {
    throw new Error(`${route.name}: no chunks found, so the budget would pass on nothing`);
  }
  let total = 0;
  for (const file of files) {
    const abs = path.join(NEXT_DIR, file);
    if (!fs.existsSync(abs)) {
      throw new Error(`${route.name}: the build names ${file}, which does not exist`);
    }
    total += brotliBytes(abs);
  }
  return { files: files.length, total };
}

// Minified, DOMPurify reads `n.version="3.4.17",n.removed=[]`; its own
// purify.min.js quotes the version in backticks, so any quote mark counts.
// React and xterm also assign a bare `version`, so the `removed` after it
// marks DOMPurify.
const DOMPURIFY_VERSION = /\.version=(["'`])(\d+)\.(\d+)\.(\d+)\1,[\w$]+\.removed=\[\]/g;

/** Every DOMPurify version a built chunk states, each as [major, minor, patch]. */
function dompurifyVersions(text) {
  return [...text.matchAll(DOMPURIFY_VERSION)].map((match) => match.slice(2, 5).map(Number));
}

/** True when `version` ([major, minor, patch]) comes before `pin`. */
function isOlder(version, pin) {
  for (let i = 0; i < 3; i++) {
    if (version[i] !== pin[i]) return version[i] < pin[i];
  }
  return false;
}

/**
 * monaco-editor bundles its own DOMPurify, which `overrides` cannot reach, so
 * next.config.mjs swaps it for the installed copy. A Monaco update that moves
 * that file would quietly ship the old copy again; this fails the job instead.
 * Returns the failure messages, empty when every copy is at the pin or newer.
 */
function checkDompurify() {
  const pinned = readJson(path.join(WEB_DIR, "package.json")).overrides?.dompurify;
  const exact = /^(\d+)\.(\d+)\.(\d+)$/.exec(pinned || "");
  if (!exact) throw new Error(`overrides.dompurify in web/package.json is "${pinned}", not an exact x.y.z version`);
  const pin = exact.slice(1).map(Number);

  const chunksDir = path.join(NEXT_DIR, "static", "chunks");
  const copies = [];
  for (const file of fs.readdirSync(chunksDir, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const text = fs.readFileSync(path.join(chunksDir, file), "utf8");
    for (const version of dompurifyVersions(text)) copies.push({ file, version });
  }

  console.log("  dompurify in the built chunks");
  console.log(`  Pinned:     ${pinned} (overrides in web/package.json)`);
  if (copies.length === 0) {
    return [
      "found no DOMPurify version in .next/static/chunks, so this check would pass on nothing. " +
        "If the editor still bundles DOMPurify, the minifier now writes it differently: " +
        "update DOMPURIFY_VERSION in scripts/bundle-budget.js to match the built chunk. " +
        "If the editor no longer uses DOMPurify, remove this check and the replacement in next.config.mjs.",
    ];
  }
  const failures = [];
  for (const { file, version } of copies) {
    const tooOld = isOlder(version, pin);
    console.log(`  Found:      ${version.join(".")} in ${file}${tooOld ? " (older than the pin)" : ""}`);
    if (tooOld) {
      failures.push(
        `${file} ships DOMPurify ${version.join(".")}, older than the ${pinned} pinned in web/package.json. ` +
          "monaco-editor bundles its own copy at esm/vs/base/browser/dompurify/dompurify.js, and " +
          "next.config.mjs replaces that file with the installed dompurify. After a monaco-editor update, " +
          "check that the file still has that path and update the replacement in next.config.mjs to match.",
      );
    }
  }
  return failures;
}

function main() {
  if (!fs.existsSync(NEXT_DIR)) {
    console.error("bundle-budget: no web/.next: run `npm run build` in web/ first");
    process.exit(1);
  }

  let failed = false;
  for (const route of ROUTES) {
    const { files, total } = measure(route);
    const over = total - route.limit;
    console.log(`\n  ${route.name}`);
    if (over > 0) {
      failed = true;
      console.log(`  Budget exceeded by ${format(over)}`);
    }
    console.log(`  Size limit: ${format(route.limit)}`);
    console.log(`  Size:       ${format(total)} across ${files} chunks, brotlied`);
  }
  console.log("");

  const dompurify = checkDompurify();
  console.log("");
  for (const message of dompurify) console.error(`bundle-budget: ${message}`);

  if (failed || dompurify.length > 0) process.exit(1);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`bundle-budget: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = { dompurifyVersions };

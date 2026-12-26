# Deploying

The site deploys on Vercel. `vercel.json` at the repository root names the
framework, the install and build commands, and the output folder
(`web/.next`), so the Vercel project needs no other settings.

## First deploy

1. On Vercel, import the repository. Leave the root directory blank.
2. Add no environment variables; the site needs none.
3. Deploy. The first build is slow because it installs the Rust toolchain.
   Later builds reuse Vercel's cache.

## What the build does

The install command runs `npm ci` at the root, which installs the root
`package.json` (it exists only so Vercel detects Next.js) from the committed
root `package-lock.json`, and then runs `npm ci` in `web/`. Both installs fail
rather than resolve anything their lockfile does not name. The build command is
[`scripts/vercel-build.sh`](../scripts/vercel-build.sh). It:

1. Installs the Rust toolchain pinned at the top of the script, with the
   `wasm32-unknown-unknown` target. The script downloads the release's
   manifest and its `rustc`, `cargo` and two `rust-std` archives, and rustup
   installs from that local copy. Vercel's build image has rustup; where it is
   missing, the script installs a pinned rustup first. The pin means
   production is built by the same compiler the release was tested with, so
   change it only together with a full rebuild and test run.
2. Downloads the pinned wasm-pack unless that exact version is already there,
   and the wasm-bindgen CLI and `wasm-opt` that wasm-pack runs.
3. Builds the emulator twice from `emulator/`: `--target web` into
   `web/lib/wasm/` for the site, and `--target nodejs` into
   `web/lib/wasm-node/`. The second copy never ships, but `next build`
   type-checks the test files, and some of them import it. Both builds pass
   `--mode no-install`, so wasm-pack uses the checked wasm-bindgen and
   `wasm-opt` and downloads nothing, and cargo's `--locked`, so they fail
   rather than build with a dependency `emulator/Cargo.lock` does not name.
   `cargo fetch --locked` runs first, because wasm-pack's own `cargo metadata`
   call would otherwise rewrite a stale lockfile before the build checks it.
4. Picks one build id, `PLAYGROUND_BUILD_ID`, and exports it, so both builds
   in the next steps share it. An id containing "ad" is drawn again, because
   ad blockers block file names that contain it.
5. Runs `npm run build` in `web/`, which is `next build --webpack` followed by
   `scripts/write-precache-list.js`. That script writes `web/public/sw.js`, the
   service worker with this build's file list. The `--webpack` flag matters:
   the emulator loads through webpack's `asyncWebAssembly`, and the
   playground's default program is a `?raw` import that only a webpack rule in
   `web/next.config.mjs` can read.
6. Runs `next build --webpack` a second time. Vercel collects `web/public/`
   during the build, so the worker the first build wrote after it finished
   would never ship. The second build has the same id, and
   `web/next.config.mjs` puts the pages in one order, so it produces the same
   files and ships that worker.
7. Runs `node ../scripts/write-precache-list.js --check`, which fails the
   deploy if the worker's file list does not match the files the second build
   made, and names the files that only one of the two has.

Every file the script downloads must match a sha256 written in the script
before anything runs it; on a mismatch `sha256sum` prints `FAILED` and the
build stops. Each hash is the publisher's: the `.sha256` files beside the Rust
downloads, the checksum files of the wasm-bindgen and binaryen releases, and
the GitHub release digest for wasm-pack. A version bump changes the version
and its hashes together. The wasm-bindgen version must be the one in
`emulator/Cargo.lock`, and a test fails when the two differ.

CI pins the same versions in more than one workflow: `check.yml` and
`browser.yml` set both Rust and wasm-pack, and `bounds.yml` and `corpus.yml`
set Rust. `.github/scripts/check-pins.js`, run in CI's `web-static` job,
fails when any of them differs from the pins in `scripts/vercel-build.sh`, so
a pull request tests the compiler that ships. A Rust bump changes the script
and all four workflows together; a wasm-pack bump changes the script,
`check.yml`, and `browser.yml`.

Every job in `.github/workflows/` runs on `ubuntu-latest` except the two in
`corpus.yml`, which stay on `ubuntu-24.04`: the C corpus references come from
that image's gcc, and a newer image brings a newer gcc. `check-pins.js` does
not check the runner.

## Addresses

`vercel.json` sends every request to one of Vercel's production addresses
(`aarch64-playground.vercel.app` and the project's two team aliases) to the
same path on `aarch64-playground.com` with a permanent redirect, so links and
search results settle on one address. `www` redirects to the bare domain in
Vercel's domain settings.

## Headers

`vercel.json` gives content-hashed files (`/_next/static/`, `/icons/`, `.wasm`)
a one-year immutable cache and the example programs and the manifest one hour.
Browsers check `/sw.js` again on every load, and each build writes its file
list into it, so a new service worker installs on a student's next visit and
takes over once their open tabs of the old build are closed. It
also serves `.wasm` as `application/wasm`. The security headers, and why each
one is there, are in [security.md](security.md).

## The star count

The GitHub star count in the site's menu is read once per build, so every page
stays a static file, and the count moves only with a new production build: a
release, every Monday at 07:17 UTC, and a manual run of
`.github/workflows/refresh-stars.yml`. That workflow starts the Monday and
manual builds through a Vercel deploy hook. The hook's address is a repository
secret named `VERCEL_DEPLOY_HOOK_URL`; without it the workflow fails and the
count stays as it was. Each of these builds becomes the newest production
deployment, which matters for rollback (see [Releasing](#releasing)).

## When a deploy goes wrong

- **A file name followed by `FAILED`**, or a `curl` error: a download failed
  or did not match its pinned hash, and the build stopped before running it.
  A failed download usually works on a redeploy. A hash that keeps failing
  means the file changed upstream; check it against the publisher's checksum
  before changing the pin.
- **`public/sw.js does not list the files of build`**: the script's second
  build made other files than its first, and the lines after it name them. The
  site keeps its last deployment. The same commit should build the same files
  every time, so look for what differs between two runs of `npm run build`.
- **The playground says "failed to load emulator"**: open the browser's
  network tab and find the `.wasm` request. A 404 means the build ran before
  `web/lib/wasm/` existed; run `npm run build` in `web/` locally and look for a
  `.wasm` file under `web/.next/static/media/`. A response whose type is not
  `application/wasm` means the `vercel.json` header rule did not match.

## Releasing

A release is its own pull request that bumps every version together:
`web/package.json` and `web/package-lock.json`, the root `package.json` and
`package-lock.json`, `emulator/Cargo.toml` with `emulator/Cargo.lock`, and
`CITATION.cff`
(`version` and `date-released`). Before it, run the dependency audit on what
ships, from the repository root:

```bash
node scripts/audit-deps.js --omit=dev
```

It fails on any advisory of moderate severity or higher; CI runs the same
check on every pull request. Check the release before it goes live (below),
then tag the merged commit `v<version>` and publish the GitHub release.

### Read the programs on the course server

CI fails a pull request into `main` when a program the site ships has not been
read on the course server in its current text, or differs there in a way the
README does not list. So once the release's programs are final, and again after
any later change to a lesson, an exercise, an example, or the reference, also
one that takes a program out, build the emulator for Node from that tree and
write the record:

```bash
wasm-pack build emulator --target nodejs --out-dir ../web/lib/wasm-node
PARITY_HOST=<user@host> node scripts/parity-sweep.js --record
```

It needs `npm ci` in `web/` and a login on the course server that takes an ssh
key without asking. It takes about six minutes. Commit
`scripts/server-record.json` with the release. The command ends with an error
and names the program when one differs in a way the README does not list. That
program needs a fix, or an entry in the README's list and in the script's
`LISTED`, and then the command again.

When the server does not answer, the command says so and still writes the
record: programs that have not changed keep their line, the lines of programs
that are gone are dropped, and the others are marked `not yet read`. CI accepts
that only while the root `package.json` names a pre-release, such as
`2.11.0-rc.1`, so the final version waits until the command has reached the
server. A record that is broken, such as one with the marks of a merge in it,
is not written over: restore the last good one from git, then run the command.
[TESTING.md](TESTING.md#the-server-record) says what the record holds.

### During a term

While a course is using the site, the live site gets fixes only, so a program
behaves in the last week as it did in the first. A fix is for a wrong answer, a
crash, lost work, or a security hole. New work stays on the `integration`
branch until the term is over. Vercel builds a preview of that branch after
each push, and the preview is the place to try the new work: open it from the
branch's newest deployment in the project's **Deployments** list, in a browser
signed in to Vercel.

### Check a release before it goes live

Vercel's steps below come from its docs on
[promoting deployments](https://vercel.com/docs/deployments/promoting-a-deployment)
and [Instant Rollback](https://vercel.com/docs/instant-rollback).

1. Check the preview. The release pull request gets a preview deployment,
   built by the same `scripts/vercel-build.sh`. Open it from the pull
   request's Vercel check and try what the release changes.
2. Stage the production build. By default, a merge into `main` goes live as
   soon as it builds. To check it first, turn off **Auto-assign Custom
   Production Domains** before the merge. The toggle is in the project's
   **Settings**, under **Environments**, **Production**, **Branch Tracking**.
   The merge then builds a staged production deployment. It has its own URL,
   and <https://aarch64-playground.com> still serves the previous release.
3. Check the staged deployment at its URL, from the project's
   **Deployments** list. Vercel Authentication guards every deployment URL
   except the custom domains, so use a browser signed in to Vercel, or
   `vercel curl / --deployment <url>`.
4. Promote it:

   ```bash
   vercel promote <deployment-url>
   ```

   The **Promote** item in the deployment's menu does the same. Promoting
   does not rebuild, so production serves the bytes you checked.
5. If something is wrong, roll back:

   ```bash
   vercel rollback
   vercel rollback status
   ```

   **Instant Rollback** on the production deployment's tile does the same.
   On the Hobby plan, a rollback reaches only the production deployment that
   served just before the current one. Naming an older one fails. A rollback
   turns off the auto-assignment of production domains, so later builds of
   `main` stay staged until you promote one with `vercel promote`, which turns
   it back on.

The star count limits how far back a rollback reaches. With auto-assignment
on, every build `refresh-stars.yml` starts (Monday at 07:17 UTC, or a manual
run) goes live and becomes the current deployment. After the first
such build, the deployment before it is the new release itself, so the
previous release is out of a rollback's reach. From then on, the way back is
a pull request that reverts the release on `main`. With auto-assignment off,
those builds stay staged and the star count changes only when one is
promoted. A staged build never served production, so it is not a rollback
target, and the previous release stays one until the next promote.

"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import dynamic from "next/dynamic";
import type { ShareState } from "@/lib/playground/share";
import { parseDeepLink } from "@/lib/hooks/use-deep-link";
import {
  fetchExample,
  loadBundleDecoder,
  resolveBoot,
  resolveHandoff,
  type HandoffPayload,
  type LaunchMode,
  type PlaygroundBoot,
} from "@/lib/playground/playground-handoff";
import { isEmbedAddress, loadSavedProgram, type SavedProgram } from "@/lib/playground/auto-save";
import { canReplaceSaved } from "@/lib/playground/room-to-file";
import { followOtherTabs } from "@/lib/playground/two-tabs";
import { useTheme } from "@/lib/hooks/use-theme";
import type { Action } from "@/lib/playground/commands";
import type { Shortcut } from "@/components/playground/ShortcutsHelp";
import {
  EmbeddablePlayground,
  type EmbeddableChrome,
  type EmbeddablePlaygroundHandle,
  type EmbeddableState,
} from "@/components/playground/EmbeddablePlayground";
import { SiteNav } from "@/components/chrome/SiteNav";
import { useStarCount } from "@/components/chrome/StarCount";
// The cold-load default program is the distance example: a loop over an
// array, a call to a subroutine with its own frame, and printf, in under 300
// steps. Import its single source (the same file the example loader serves
// and the corpus verifier checks against fixtures) so the default can never
// drift from it.
import DEFAULT_SOURCE from "@/public/examples/cpsc355/distance.s?raw";

// The three page-level modals mount only when opened. The emulator surface
// itself lives in EmbeddablePlayground, which owns the single hub.
const CommandPalette = dynamic(
  () => import("@/components/playground/CommandPalette").then((m) => m.CommandPalette),
  { ssr: false },
);
const ShortcutsHelp = dynamic(
  () => import("@/components/playground/ShortcutsHelp").then((m) => m.ShortcutsHelp),
  { ssr: false },
);
const ShareDialog = dynamic(
  () => import("@/components/playground/ShareDialog").then((m) => m.ShareDialog),
  { ssr: false },
);

// The help has no scroll box, so every row stays one or two lines: the list
// has to fit a 620px-tall window with its heading and close button on screen.
const SHORTCUTS: Shortcut[] = [
  { keys: "F6", description: "assemble" },
  { keys: "Ctrl+Enter", description: "assemble and run, even from the editor" },
  { keys: "F10", description: "step" },
  { keys: "Shift+F10", description: "step back" },
  { keys: "Ctrl+F10", description: "step over: run the call on this line in one go" },
  { keys: "Ctrl+Shift+F10", description: "step out: run until this function returns" },
  { keys: "Ctrl+F9", description: "run to the caret's line" },
  { keys: "F5", description: "run / pause" },
  { keys: "Shift+F5", description: "reset" },
  { keys: "F9", description: "set or clear a breakpoint on the caret's line" },
  { keys: "Ctrl+K", description: "open command palette" },
  { keys: "Ctrl+Shift+F", description: "format the source" },
  { keys: "Ctrl+S", description: "nothing to save: your code saves as you type" },
  { keys: "Ctrl+/", description: "toggle line comment" },
  { keys: "Shift+Alt+A", description: "toggle block comment" },
  { keys: "Ctrl+Space", description: "in the editor, list names that finish the word" },
  { keys: "Tab", description: "in the editor, indent" },
  { keys: "Esc, then Tab", description: "leave the editor and move to the next control" },
  { keys: "Ctrl+M, then Tab", description: "leave the terminal and move to the next control" },
  { keys: "Ctrl+M", description: "make Tab move focus out of the editor instead of indenting (press again to undo)" },
  { keys: "Ctrl+Wheel", description: "zoom the panel under the pointer" },
  { keys: "?", description: "show this help" },
];

// A key typed into an editing surface belongs to that surface. Monaco's is a
// textarea in some browsers and a plain focusable div (EditContext) in
// others, so it is recognised by where it sits, not by its element type.
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable ||
    target.closest(".monaco-editor") !== null
  );
}

// `?embed=1` is a client-only URL flag. Reading it through useSyncExternalStore
// keeps the first hydration render matching the server (chrome="full") and
// switches to embed afterwards without a mismatch, and without a
// setState-in-effect.
function subscribeEmbedParam(): () => void {
  return () => {};
}

/**
 * Apply a `?run=` override to an example payload. Absent leaves the
 * example's own default in place, which is the regression contract for
 * every `?example=` link ever shared. The override rides only the example
 * branch: a share or bundle payload is not an example delivery, and a
 * `?run=` with no `?example=` has no program to own.
 */
function withRun(payload: HandoffPayload, run: LaunchMode | undefined): HandoffPayload {
  return run ? { ...payload, launch: run } : payload;
}

// Precedence: a diagnostic bundle link, a share hash, the autosave, then the
// default. This runs during render, so after a client-side navigation it sees
// the PREVIOUS route's URL; the effect below re-reads the committed URL and
// delivers what this pass missed. Theme, embed and examples wait for mount.
// The saved program goes along as it was read here: the playground renders in
// a later task, and another window can save in between.
function initialBoot(): PlaygroundBoot & { saved?: SavedProgram } {
  if (typeof window === "undefined") {
    return {
      source: DEFAULT_SOURCE,
      args: "",
      fromShare: false,
      fromBundle: false,
    };
  }
  const saved = loadSavedProgram();
  // Files beside an empty main.asm are a program too, and the example has a main of its own.
  const fresh = saved.files.length > 0 ? "" : DEFAULT_SOURCE;
  const boot = resolveBoot(window.location.search, window.location.hash, saved.body, fresh);
  // No room to keep the saved program: it opens itself, and the pass after
  // mount brings the link's in as it would to an open page, which asks first.
  const opensLater = boot.fromShare && !isEmbedAddress() && !canReplaceSaved(boot);
  return { ...(opensLater ? resolveBoot("", "", saved.body, fresh) : boot), saved };
}

/** Stands before the playground in the page, so that its layout effect comes first: the playground's own already
 *  writes, and the other windows have to hear of that. */
function FollowOtherTabs() {
  useLayoutEffect(() => {
    if (!isEmbedAddress()) followOtherTabs();
  }, []);
  return null;
}

export default function Home() {
  const playgroundRef = useRef<EmbeddablePlaygroundHandle>(null);
  const [boot] = useState(initialBoot);
  const isEmbed = useSyncExternalStore(
    subscribeEmbedParam,
    isEmbedAddress,
    () => false,
  );
  const chrome: EmbeddableChrome = isEmbed ? "embed" : "full";
  // The route's server layout looked the count up and put it here; null keeps
  // the icon-only link this bar has always rendered.
  const stars = useStarCount();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteActions, setPaletteActions] = useState<Action[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareState, setShareState] = useState<ShareState>({ source: "" });
  const [, toggleTheme, setTheme] = useTheme();
  // The outcome slice mirrors the hub for the F5 run/pause decision and the
  // future outcome checker; the page never holds the hub itself.
  const outcomeRef = useRef<EmbeddableState | null>(null);

  const onStateChange = useCallback((state: EmbeddableState) => {
    outcomeRef.current = state;
  }, []);

  const openCommandPalette = useCallback(() => {
    setPaletteActions(playgroundRef.current?.getCommands() ?? []);
    setPaletteOpen(true);
  }, []);
  const openShortcutsHelp = useCallback(() => setHelpOpen(true), []);
  const openShareDialog = useCallback(() => {
    const files = playgroundRef.current?.getFiles() ?? [];
    const checks = playgroundRef.current?.getChecks() ?? [];
    setShareState({
      source: playgroundRef.current?.getSource() ?? "",
      files: files.length > 0 ? files : undefined,
      args: playgroundRef.current?.getArgs() || undefined,
      cursor: playgroundRef.current?.getCursor(),
      checks: checks.length > 0 ? checks : undefined,
    });
    setShareOpen(true);
  }, []);

  // After mount: a pinned theme, plus any program the render-time boot missed.
  // Effects run after the router commits the URL, so this pass sees the real
  // destination even on a client-side navigation. Examples always arrive here
  // (they need a fetch); a failed or oversize fetch keeps the booted buffer.
  // The delivery URL this pass already handled. `boot` is captured once, so
  // without it a second pass over a NEW hash would ask resolveHandoff about
  // a payload the FIRST one consumed and be told there is nothing to do.
  const deliveredUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const dl = parseDeepLink(window.location.search);
    if (dl.theme) setTheme(dl.theme);
    // Boot failures go through EmbeddablePlaygroundHandle.notifyError: this
    // page's react-hot-toast is a separate module instance in production and
    // never reaches the mounted Toaster. Deferred so the handle is registered
    // even if this effect runs first.
    // On screen before the next key, as in the example menu.
    const load = (payload: HandoffPayload) => flushSync(() => playgroundRef.current?.loadProgram(payload));
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const toastSoon = (message: string) => {
      // 1.5s: past the first paint, so the notice lands when the student
      // is already looking at a settled page rather than racing the boot.
      timers.push(setTimeout(() => playgroundRef.current?.notifyError(message), 1500));
    };
    // A share link that failed to decode fell back to the autosave, and only
    // the absent share banner would say so.
    if (boot.shareError) {
      toastSoon(
        boot.shareError === "too-large"
          ? "that share link is too large to load, so your own code is still here"
          : "that share link is damaged, usually a partial copy. your own code is still here; ask the sender for the link again",
      );
    }
    // A bundle failure is reported by this delivery pass, not the check above:
    // the boot render has no decoder, which loads only for a URL carrying a
    // bundle. The URL is pinned before the await so this pass delivers the URL
    // it started for; otherwise the change handler below would deliver a newer
    // one a second time.
    const bootSearch = window.location.search;
    const bootHash = window.location.hash;
    void (async () => {
      const decode = await loadBundleDecoder(bootSearch, bootHash);
      const handoff = resolveHandoff(boot, bootSearch, bootHash, decode);
      if (handoff?.kind === "share-error") {
        toastSoon(
          handoff.reason === "too-large"
            ? "that share link is too large to load"
            : "that share link is damaged, usually a partial copy. ask the sender for the link again",
        );
      } else if (handoff?.kind === "bundle-error") {
        toastSoon(
          handoff.reason === "too-large"
            ? "that diagnostic-bundle link is too large to load, so your own code is still here"
            : "that diagnostic-bundle link is damaged, usually a partial copy. your own code is still here; ask the sender for the link again",
        );
      } else if (handoff?.kind === "example") {
        // fetchExample's failures are already student-readable ("invalid
        // example name", "failed to load example: 404"); swallowing them
        // shipped the wrong buffer to a whole class off one typo'd link.
        void fetchExample(handoff.stem)
          .then((payload) => load(withRun(payload, dl.run)))
          .catch((e: unknown) => {
            toastSoon(e instanceof Error ? e.message : "could not load that example");
          });
      } else if (handoff) {
        load(handoff.payload);
      }
    })();
    deliveredUrlRef.current = window.location.search + window.location.hash;

    // A URL that changes without remounting this page (the back button, or a
    // second share link pasted into the address bar of an open tab) never
    // re-ran the pass above, so nothing arrived. Re-deliver from the new URL,
    // telling resolveHandoff that this one has consumed nothing yet.
    const onUrlChange = () => {
      const url = window.location.search + window.location.hash;
      if (url === deliveredUrlRef.current) return;
      deliveredUrlRef.current = url;
      const search = window.location.search;
      const hash = window.location.hash;
      void (async () => {
        const decode = await loadBundleDecoder(search, hash);
        const next = resolveHandoff(
          { fromShare: false, fromBundle: false },
          search,
          hash,
          decode,
        );
        if (next?.kind === "share-error" || next?.kind === "bundle-error") {
          toastSoon(
            next.reason === "too-large"
              ? "that link is too large to load"
              : "that link is damaged, usually a partial copy. ask the sender for it again",
          );
        } else if (next?.kind === "example") {
          // The run override rides the URL, so this pass re-reads it from
          // the URL it is delivering, not from the mount-time parse.
          const run = parseDeepLink(search).run;
          void fetchExample(next.stem)
            .then((payload) => load(withRun(payload, run)))
            .catch((e: unknown) => {
              toastSoon(e instanceof Error ? e.message : "could not load that example");
            });
        } else if (next) {
          load(next.payload);
        }
      })();
    };
    window.addEventListener("hashchange", onUrlChange);
    window.addEventListener("popstate", onUrlChange);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener("hashchange", onUrlChange);
      window.removeEventListener("popstate", onUrlChange);
    };
  }, [setTheme, boot]);

  // Global shortcuts, single owner. Every execution key delegates to the
  // component through the imperative handle; palette / help toggle page state.
  // Controls renders the same actions as visible buttons but no longer binds
  // keys, so a keypress fires exactly once. Embed chrome, which omits Controls,
  // still gets the shortcuts from here.
  useEffect(() => {
    // The editor reads Ctrl+K as the first half of its two-key commands and
    // keeps it, so the palette key is taken on the way down, before any
    // element sees it.
    const onPaletteKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      e.stopPropagation();
      setPaletteActions(playgroundRef.current?.getCommands() ?? []);
      setPaletteOpen((v) => !v);
    };
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === "s") {
        // The buffer autosaves continuously; intercept Ctrl+S so it does not
        // open the browser's save-page dialog. The help entry documents this.
        e.preventDefault();
      } else if (e.key === "?" && !isTypingTarget(e.target)) {
        e.preventDefault();
        setHelpOpen((v) => !v);
      } else if (meta && e.key === "Enter") {
        // Inside the editor Monaco takes this chord first and the editor
        // calls the same action; this branch covers everywhere else.
        e.preventDefault();
        playgroundRef.current?.assembleAndRun();
      } else if (e.key === "F6") {
        e.preventDefault();
        playgroundRef.current?.assemble();
      } else if (meta && e.key === "F10") {
        // Ahead of the plain F10 and F9 branches, which would take these.
        e.preventDefault();
        playgroundRef.current?.runUntil(e.shiftKey ? "out" : "over");
      } else if (meta && e.key === "F9") {
        e.preventDefault();
        playgroundRef.current?.runUntil("cursor");
      } else if (e.key === "F10" && e.shiftKey) {
        e.preventDefault();
        playgroundRef.current?.stepBack();
      } else if (e.key === "F10") {
        e.preventDefault();
        playgroundRef.current?.step();
      } else if (e.key === "F5" && !e.shiftKey) {
        e.preventDefault();
        if (outcomeRef.current?.isRunning) playgroundRef.current?.pause();
        else playgroundRef.current?.run();
      } else if (e.key === "F5" && e.shiftKey) {
        e.preventDefault();
        playgroundRef.current?.reset();
      } else if (e.key === "F9" || (meta && e.key === "F8")) {
        // Inside the editor its own F9 takes the key; this is everywhere else.
        e.preventDefault();
        playgroundRef.current?.toggleBreakpoint();
      }
    };
    window.addEventListener("keydown", onPaletteKey, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onPaletteKey, true);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <>
      {/* A phone on its side puts its notch at a side edge, so the side
          insets are kept clear of controls and code. */}
      <div className="playground-shell flex flex-col h-dvh min-h-0 pl-[var(--safe-left)] pr-[var(--safe-right)]">
        {/* The phone playground's own top bar replaces the site bar (see
            .playground-site-nav in globals.css). */}
        {!isEmbed && (
          <div className="playground-site-nav">
            <SiteNav stars={stars} />
          </div>
        )}
        {/* This route's single main landmark and the root skip link's target.
            The emulator component itself is a labeled section, so every page
            that composes it (hero, lessons, exercises, reference) keeps one
            main of its own, and this route has one too. */}
        <main id="main" tabIndex={-1} className="flex-1 min-h-0 flex flex-col">
          <FollowOtherTabs />
          <EmbeddablePlayground
            ref={playgroundRef}
            chrome={chrome}
            className={isEmbed ? "p-3 md:p-[18px]" : undefined}
            startSource={boot.source}
            startFiles={boot.fromShare ? boot.files ?? [] : undefined}
            startSaved={boot.saved}
            startArgs={boot.args}
            startStdin={boot.stdin}
            startCursor={boot.cursor}
            startChecks={boot.fromShare ? boot.checks : undefined}
            fromShare={boot.fromShare}
            onStateChange={onStateChange}
            onOpenCommandPalette={openCommandPalette}
            onOpenShortcutsHelp={openShortcutsHelp}
            onOpenShareDialog={openShareDialog}
            onToggleTheme={toggleTheme}
          />
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        actions={paletteActions}
      />
      <ShortcutsHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        shortcuts={SHORTCUTS}
      />
      <ShareDialog
        open={shareOpen}
        state={shareState}
        onClose={() => setShareOpen(false)}
      />
    </>
  );
}

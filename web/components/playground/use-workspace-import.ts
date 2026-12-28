"use client";

import { useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { decodeLaunch, type HandoffPayload } from "@/lib/playground/playground-handoff";
import type { useLaunchMode } from "@/lib/playground/use-launch-mode";
import { describeTarget, type ImportTarget } from "@/lib/hooks/use-import-target";
import { definesMain, type SourceFile } from "@/lib/playground/file-map";
import {
  leavesBehind,
  readRecents,
  type NextProgram,
  type OpenProgram,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { isWithin } from "@/lib/playground/saved-work";
import { canReplace } from "@/lib/playground/room-to-file";
import { saveArgs, savedArgs } from "@/components/playground/ArgsInput";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { useToast } from "@/components/ui/Toast";

/** What a new tab starts with. */
export const fileStub = (name: string) => `// ${name}\n`;

// Whether a file coming in writes over code that differs from it, in main.asm
// or in a helper tab. A tab still holding its new stub (`name`) has nothing to
// lose. An import asks every time; a drop asks as a program load does.
function replacesCode(current: string | undefined, incoming: string, name?: string): boolean {
  return (
    current !== undefined &&
    current.trim() !== "" &&
    current !== incoming &&
    (name === undefined || current !== fileStub(name))
  );
}

/** The files with this one among them, in the place of its name or as a new one. */
const withFile = (files: SourceFile[], { name, body }: SourceFile): SourceFile[] =>
  files.some((f) => f.name === name)
    ? files.map((f) => (f.name === name ? { name, body } : f))
    : [...files, { name, body }];

const NO_ROOM = "The browser's storage for this site is full, so no copy can be saved.";
const NO_COPY = `${NO_ROOM} To keep it, press Cancel and export it first.`;

function confirmImport(what: string, replaced: string[], edited: boolean, fits: boolean): boolean {
  const edits = edited ? ", including your edits" : "";
  return window.confirm(
    `Import ${what}? It replaces the code in ${replaced.join(", ")}${edits}.${fits ? "" : ` ${NO_COPY}`}`,
  );
}

/** What a load is about to cost: the file with the student's edits, how many checks, and whether a copy fits. */
type Cost = { edited: string | false; checks: number; fits: boolean };

// What a load asks. Checks are saved nowhere, so losing them is said outright.
function loadQuestion(label: string, { edited, checks, fits }: Cost): string {
  const what = checks === 1 ? "your check" : `your ${checks} checks`;
  const kept = fits ? `The current code stays under "recent" if you want it back.` : NO_COPY;
  const gone =
    "Checks are not saved anywhere, so you cannot get them back. " +
    `Press OK to load it, or Cancel to keep your ${checks === 1 ? "check" : "checks"}.`;
  const code = fits ? `your edits in ${edited}` : "the current code";
  if (checks === 0) return `Load ${label}? It replaces ${code}. ${kept}`;
  if (!edited && fits) return `Load ${label}? It removes ${what}. ${gone}`;
  return `Load ${label}? It replaces ${code} and removes ${what}. ${kept} ${gone}`;
}

const mayLoad = (label: string, cost: Cost): boolean =>
  (!cost.edited && cost.checks === 0 && cost.fits) || window.confirm(loadQuestion(label, cost));

/** An example nobody changed is still the site's. */
const payloadOf = ({ body, files, args = savedArgs(body), launch, stem, site }: OpenProgram) => ({
  source: body,
  files,
  args,
  launch: decodeLaunch(launch),
  stem,
  site,
  kept: !site,
});

/** Everything that takes the place of code in the workspace: it is filed
 *  under recent first, and the student is asked when it holds their edits,
 *  when there is no room for the copy, or when their checks would go. */
export function useWorkspaceImport({
  source,
  sourceRef,
  setSource,
  extraFiles,
  extraFilesRef,
  setExtraFiles,
  activeFile,
  checks,
  setChecks,
  openProgram,
  fileProgram,
  withTheirs,
  setArgsText,
  toast,
  onPhone,
  resetLaunch,
  loadProgram,
}: Pick<
  FullChromeSurfaceProps,
  | "source"
  | "sourceRef"
  | "setSource"
  | "extraFiles"
  | "extraFilesRef"
  | "setExtraFiles"
  | "activeFile"
  | "checks"
  | "setChecks"
  | "openProgram"
  | "fileProgram"
  | "withTheirs"
  | "setArgsText"
  | "loadProgram"
> & {
  toast: ReturnType<typeof useToast>;
  onPhone: boolean;
  resetLaunch: ReturnType<typeof useLaunchMode>["reset"];
}) {
  // The main buffer as the last program load or import left it: anything
  // else in there is the student's own edit.
  const loadedSourceRef = useRef(source);
  // Every main.asm that came in whole, which is how far back an undo can go.
  const loadedSourcesRef = useRef(new Set([source]));
  const noteLoaded = useCallback((text: string) => {
    loadedSourceRef.current = text;
    loadedSourcesRef.current.add(text);
  }, []);
  // The helper tabs as the last load or import left them, by name.
  const loadedFilesRef = useRef(new Map(extraFiles.map((f) => [f.name, f.body])));
  // The checks a program brought with it: any other list is the student's.
  const loadedChecksRef = useRef(checks);
  // Whether a buffer holds anything the student typed since it was loaded.
  const isEdited = useCallback(
    (name: string, body: string) =>
      body !== (name === "main.asm" ? loadedSourceRef.current : loadedFilesRef.current.get(name)),
    [],
  );
  const fits = useCallback(
    (next: NextProgram, open = openProgram()) => canReplace(open, next, withTheirs),
    [openProgram, withTheirs],
  );

  const handleImport = useCallback(
    (target: ImportTarget, body: string) => {
      const tab = target.kind === "extra" ? extraFiles[target.index] : undefined;
      const current = target.kind === "main" ? source : tab?.body;
      const name = describeTarget(target, extraFiles);
      const files = extraFiles.map((f) => (f === tab ? { ...f, body } : f));
      if (replacesCode(current, body, tab?.name)) {
        const next = { source: tab ? source : body, files };
        if (!confirmImport("this file", [name], isEdited(name, current ?? ""), fits(next))) return;
        fileProgram(openProgram(), next);
      }
      resetLaunch();
      switch (target.kind) {
        case "main":
          setSource(body);
          noteLoaded(body);
          toast.show("imported into main.asm");
          return;
        case "extra":
          loadedFilesRef.current.set(name, body);
          setExtraFiles(files);
          toast.show(`imported into ${name}`);
          return;
      }
    },
    [source, extraFiles, setExtraFiles, setSource, toast, resetLaunch, isEdited, openProgram, fileProgram, fits, noteLoaded],
  );

  // Multi-select import: the program replaces the main buffer; every other
  // file becomes (or refreshes) a named tab, so a whole multi-file program
  // lands in one gesture. The program is a file named main.asm / main.s, or
  // else the first that defines main, since a student's files are never
  // called main.
  const handleImportMany = useCallback(
    (files: SourceFile[]) => {
      // As they are now: the student may have typed while these were read.
      const source = sourceRef.current;
      const extraFiles = extraFilesRef.current;
      let mainIdx = files.findIndex((f) => /^main\.(asm|s)$/i.test(f.name));
      if (mainIdx < 0) mainIdx = files.findIndex((f) => definesMain(f.body));
      const currentOf = (name: string) =>
        name === "main.asm" ? source : extraFiles.find((x) => x.name === name)?.body;
      const replaced = files.flatMap((f, i) => {
        const name = i === mainIdx ? "main.asm" : f.name;
        return replacesCode(currentOf(name), f.body, i === mainIdx ? undefined : f.name)
          ? [name]
          : [];
      });
      const rest = files.filter((_, i) => i !== mainIdx);
      const next = { source: files[mainIdx]?.body ?? source, files: rest.reduce(withFile, extraFiles) };
      const what = files.length === 1 ? files[0].name : `${files.length} files`;
      if (replaced.length > 0) {
        const edited = replaced.some((name) => isEdited(name, currentOf(name) ?? ""));
        if (!confirmImport(what, replaced, edited, fits(next))) return;
        fileProgram(openProgram(), next);
      }
      resetLaunch();
      if (mainIdx >= 0) noteLoaded(next.source);
      for (const { name, body } of rest) loadedFilesRef.current.set(name, body);
      // On screen before the next key, as a program load is.
      flushSync(() => {
        if (mainIdx >= 0) setSource(next.source);
        setExtraFiles(next.files, mainIdx < 0);
      });
      toast.show(`imported ${what}`);
    },
    [sourceRef, extraFilesRef, setExtraFiles, setSource, toast, resetLaunch, isEdited, openProgram, fileProgram, fits, noteLoaded],
  );

  // A file dropped on the editor takes the place of the text of the file that
  // was open then; the other files stay, with what was typed since.
  const handleDrop = useCallback(
    (body: string, label: string) => {
      const tab = extraFiles[activeFile]?.name;
      const name = tab ?? "main.asm";
      const [main, open] = [sourceRef.current, extraFilesRef.current];
      const current = tab ? open.find((f) => f.name === tab)?.body : main;
      const files = tab ? withFile(open, { name: tab, body }) : open;
      if (replacesCode(current, body, tab)) {
        const next = { source: tab ? main : body, files };
        const edited = isEdited(name, current ?? "") && name;
        if (!mayLoad(label, { edited, checks: 0, fits: fits(next) })) return;
        fileProgram(openProgram(), next);
      }
      if (tab) {
        loadedFilesRef.current.set(name, body);
        setExtraFiles(files);
      } else {
        noteLoaded(body);
        setSource(body);
      }
    },
    [sourceRef, extraFiles, extraFilesRef, activeFile, setExtraFiles, setSource, openProgram, fileProgram, isEdited, fits, noteLoaded],
  );

  // A helper file goes with its tab, so the program that had it is filed
  // first. One in the list that has all of it moves up instead: closing ten
  // tabs in a row must not fill the list. False when there is no room and the
  // student keeps the file.
  const fileBeforeRemoving = useCallback(
    (tab: SourceFile): boolean => {
      const { name, body } = tab;
      if (body.trim() === "" || body === fileStub(name)) return true;
      const open = openProgram();
      const files = extraFiles.filter((f) => f !== tab);
      const next = { source, files, site: openProgram(files).site };
      const filed = readRecents().find((e) => e.kept && isWithin(open, e)) ?? open;
      const room = fits(next, filed);
      if (!room && !window.confirm(`Remove ${name}? ${NO_ROOM} To keep it, press Cancel and export the program first.`)) {
        return false;
      }
      fileProgram(filed, next);
      if (room) toast.show(`removed ${name}. the program with it is under "recent"`, onPhone);
      return true;
    },
    [source, extraFiles, openProgram, fileProgram, fits, toast, onPhone],
  );

  // Ctrl+Z on a program as it was loaded brings back the main.asm before it.
  // The list may have given up its own copy of the loaded one to make room. It
  // takes only the room there is now. False when that is too little and the
  // list has `text`: then the saved program can stay the loaded one's copy.
  const fileBeforeUndo = useCallback(
    (text: string): boolean => {
      const open = openProgram();
      if (open.site || !loadedSourcesRef.current.has(source)) return true;
      const isListed = (body: string) => readRecents().some((e) => e.kept && e.body === body);
      return isListed(source) || fileProgram(open) || !isListed(text);
    },
    [source, openProgram, fileProgram],
  );

  // A load replacing edits made since the last load or import asks first.
  // The replaced program also goes to recents, so the question is only about
  // work the student may not know is kept there; an untouched example is
  // swapped without asking. Every load replaces the checks, so any checks ask too.
  // False when the student says no, so a caller can leave its own step undone.
  const loadProgramWithConfirm = useCallback(
    (payload: HandoffPayload): boolean => {
      const edited =
        source.trim() !== "" && source !== loadedSourceRef.current && source !== payload.source;
      const cost = { edited: edited && "main.asm", checks: checks.length, fits: fits(payload) };
      if (!mayLoad(payload.label ?? "this program", cost)) return false;
      // On screen before the next key: one typed into the code that is going
      // would put that code back, beside the new program's files.
      flushSync(() => loadProgram(payload));
      return true;
    },
    [source, checks, loadProgram, fits],
  );

  // A link, Back to one, or a save replaces edits without asking, since
  // recents has them. Only what would be gone for good asks: a program there
  // is no room to keep, and checks the student wrote that no save holds.
  const mayOpen = useCallback(
    (payload: HandoffPayload, areHeld = false) =>
      mayLoad(payload.label ?? "this program", {
        edited: false,
        checks: areHeld || checks === loadedChecksRef.current ? 0 : checks.length,
        fits: fits(payload),
      }),
    [checks, fits],
  );

  // Everything the entry holds comes back. The args box restores what it last
  // saw with this main.asm, which another entry may share, so this entry's
  // args are written there first.
  const restoreArgs = useCallback(
    (body: string, args: string) => {
      saveArgs(body, args);
      setArgsText(args);
    },
    [setArgsText],
  );
  const openRecent = useCallback(
    (entry: RecentEntry) => {
      const payload = payloadOf(entry);
      if (loadProgramWithConfirm(payload)) restoreArgs(payload.source, payload.args);
    },
    [loadProgramWithConfirm, restoreArgs],
  );
  // The program of a save, with the checks it had there. The checks stay out of
  // the load itself, which would bring their tab forward.
  const openSaved = useCallback(
    (program: OpenProgram, name: string, itsChecks: ProgramCheck[], areHeld: boolean): boolean => {
      const payload = { ...payloadOf(program), label: name };
      if (!mayOpen(payload, areHeld)) return false;
      const open = openProgram();
      // Not where the student let the code go for want of room.
      if (!open.site && leavesBehind(open, payload) && fits(payload, open)) {
        toast.show(`went back to ${name}. the code that was here is under "recent"`, onPhone);
      }
      loadProgram(payload, true);
      setChecks(itsChecks);
      return true;
    },
    [mayOpen, openProgram, fits, loadProgram, setChecks, toast, onPhone],
  );
  return {
    noteLoaded,
    loadedFilesRef,
    loadedChecksRef,
    handleImport,
    handleImportMany,
    handleDrop,
    fileBeforeRemoving,
    fileBeforeUndo,
    loadProgramWithConfirm,
    mayOpen,
    openRecent,
    openSaved,
    restoreArgs,
  };
}

"use client";

import { useCallback, useRef } from "react";
import { decodeLaunch, type HandoffPayload } from "@/lib/playground/playground-handoff";
import type { useLaunchMode } from "@/lib/playground/use-launch-mode";
import { describeTarget, type ImportTarget } from "@/lib/hooks/use-import-target";
import { definesMain, type SourceFile } from "@/lib/playground/file-map";
import { leavesBehind, readRecents, type RecentEntry } from "@/lib/playground/recent-programs";
import { canFile } from "@/lib/playground/room-to-file";
import { saveArgs, savedArgs } from "@/components/playground/ArgsInput";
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

function confirmImport(what: string, replaced: string[], edited: boolean): boolean {
  return (
    replaced.length === 0 ||
    window.confirm(
      `Import ${what}? It replaces the code in ${replaced.join(", ")}${edited ? ", including your edits" : ""}.`,
    )
  );
}

const NO_ROOM = "The browser's storage for this site is full, so no copy can be saved.";

/** What a load is about to cost: the file with the student's edits, how many checks, and whether a copy fits. */
type Cost = { edited: string | false; checks: number; fits: boolean };

// What a load asks. Checks are saved nowhere, so losing them is said outright.
function loadQuestion(label: string, { edited, checks, fits }: Cost): string {
  const what = checks === 1 ? "your check" : `your ${checks} checks`;
  const kept = fits
    ? `The current code stays under "recent" if you want it back.`
    : `${NO_ROOM} To keep it, press Cancel and export it first.`;
  const gone = "Checks are not saved anywhere, so you cannot get them back.";
  const code = fits ? `your edits in ${edited}` : "the current code";
  if (checks === 0) return `Load ${label}? It replaces ${code}. ${kept}`;
  if (!edited && fits) return `Load ${label}? It removes ${what}. ${gone}`;
  return `Load ${label}? It replaces ${code} and removes ${what}. ${kept} ${gone}`;
}

const mayLoad = (label: string, cost: Cost): boolean =>
  (!cost.edited && cost.checks === 0 && cost.fits) || window.confirm(loadQuestion(label, cost));

/** Everything that takes the place of code in the workspace: it is filed
 *  under recent first, and the student is asked when it holds their edits,
 *  when there is no room for the copy, or when their checks would go. */
export function useWorkspaceImport({
  source,
  setSource,
  extraFiles,
  setExtraFiles,
  activeFile,
  checks,
  recent,
  openProgram,
  fileProgram,
  setArgsText,
  toast,
  resetLaunch,
  loadProgram,
}: Pick<
  FullChromeSurfaceProps,
  | "source"
  | "setSource"
  | "extraFiles"
  | "setExtraFiles"
  | "activeFile"
  | "checks"
  | "recent"
  | "openProgram"
  | "fileProgram"
  | "setArgsText"
  | "loadProgram"
> & {
  toast: ReturnType<typeof useToast>;
  resetLaunch: ReturnType<typeof useLaunchMode>["reset"];
}) {
  // The main buffer as the last program load or import left it: anything
  // else in there is the student's own edit.
  const loadedSourceRef = useRef(source);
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

  const handleImport = useCallback(
    (target: ImportTarget, body: string) => {
      const tab = target.kind === "extra" ? extraFiles[target.index] : undefined;
      const current = target.kind === "main" ? source : tab?.body;
      const name = describeTarget(target, extraFiles);
      const replaced = replacesCode(current, body, tab?.name) ? [name] : [];
      if (!confirmImport("this file", replaced, isEdited(name, current ?? ""))) return;
      if (replaced.length > 0) fileProgram(openProgram(), "replaced");
      resetLaunch();
      switch (target.kind) {
        case "main":
          setSource(body);
          loadedSourceRef.current = body;
          toast.show("imported into main.asm");
          return;
        case "extra": {
          const idx = target.index;
          loadedFilesRef.current.set(name, body);
          setExtraFiles(
            extraFiles.map((f, i) => (i === idx ? { ...f, body } : f)),
          );
          toast.show(`imported into ${name}`);
          return;
        }
      }
    },
    [source, extraFiles, setExtraFiles, setSource, toast, resetLaunch, isEdited, openProgram, fileProgram],
  );

  // Multi-select import: the program replaces the main buffer; every other
  // file becomes (or refreshes) a named tab, so a whole multi-file program
  // lands in one gesture. The program is a file named main.asm / main.s, or
  // else the first that defines main, since a student's files are never
  // called main.
  const handleImportMany = useCallback(
    (files: { name: string; body: string }[]) => {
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
      const edited = replaced.some((name) => isEdited(name, currentOf(name) ?? ""));
      const what = files.length === 1 ? files[0].name : `${files.length} files`;
      if (!confirmImport(what, replaced, edited)) return;
      if (replaced.length > 0) fileProgram(openProgram(), "replaced");
      resetLaunch();
      if (mainIdx >= 0) {
        setSource(files[mainIdx].body);
        loadedSourceRef.current = files[mainIdx].body;
      }
      const rest = files.filter((_, i) => i !== mainIdx);
      const next = [...extraFiles];
      for (const f of rest) {
        loadedFilesRef.current.set(f.name, f.body);
        const at = next.findIndex((x) => x.name === f.name);
        if (at >= 0) next[at] = { name: f.name, body: f.body };
        else next.push({ name: f.name, body: f.body });
      }
      setExtraFiles(next, mainIdx < 0);
      toast.show(`imported ${what}`);
    },
    [source, extraFiles, setExtraFiles, setSource, toast, resetLaunch, isEdited, openProgram, fileProgram],
  );

  // A file dropped on the editor takes the place of the open file's text; the
  // other files stay.
  const handleDrop = useCallback(
    (body: string, label: string) => {
      const tab: SourceFile | undefined = extraFiles[activeFile];
      const current = tab?.body ?? source;
      const name = tab?.name ?? "main.asm";
      const replaces = replacesCode(current, body, tab?.name);
      const edited = replaces && isEdited(name, current) && name;
      const fits = !replaces || canFile(openProgram());
      if (!mayLoad(label, { edited, checks: 0, fits })) return;
      if (replaces) fileProgram(openProgram(), "replaced");
      if (tab) {
        loadedFilesRef.current.set(name, body);
        setExtraFiles(extraFiles.map((f) => (f === tab ? { ...f, body } : f)));
      } else {
        loadedSourceRef.current = body;
        setSource(body);
      }
    },
    [source, extraFiles, activeFile, setExtraFiles, setSource, openProgram, fileProgram, isEdited],
  );

  // A helper file goes with its tab, so the program that had it is filed
  // first, unless an entry has all of it already: closing ten tabs in a row must
  // not fill the list. False when there is no room and the student keeps the file.
  const fileBeforeRemoving = useCallback(
    ({ name, body }: SourceFile): boolean => {
      if (body.trim() === "" || body === fileStub(name)) return true;
      const open = openProgram();
      const filed = readRecents().some((e) => !leavesBehind(open, { source: e.body, files: e.files }));
      const fits = filed || canFile(open);
      if (!fits && !window.confirm(`Remove ${name}? ${NO_ROOM} To keep it, press Cancel and export the program first.`)) {
        return false;
      }
      if (!filed) fileProgram(open, "replaced");
      if (fits) toast.show(`removed ${name}. the program with it is under "recent"`);
      return true;
    },
    [openProgram, fileProgram, toast],
  );

  const fitsBefore = useCallback(
    (payload: HandoffPayload) => {
      const open = openProgram();
      return !leavesBehind(open, payload) || canFile(open);
    },
    [openProgram],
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
      const cost = { edited: edited && "main.asm", checks: checks.length, fits: fitsBefore(payload) };
      if (!mayLoad(payload.label ?? "this program", cost)) return false;
      loadProgram(payload);
      return true;
    },
    [source, checks, loadProgram, fitsBefore],
  );

  // A link, or Back to one, replaces edits without asking, since recents has
  // them. Only what would be gone for good asks: a program there is no room to
  // keep, and checks the student wrote.
  const mayOpen = useCallback(
    (payload: HandoffPayload) =>
      mayLoad(payload.label ?? "this program", {
        edited: false,
        checks: checks === loadedChecksRef.current ? 0 : checks.length,
        fits: fitsBefore(payload),
      }),
    [checks, fitsBefore],
  );

  // Everything the entry holds comes back. The args box restores what it last
  // saw with this main.asm, which another entry may share, so this entry's
  // args are written there first.
  const openRecent = useCallback(
    ({ name, body, files, args = savedArgs(body), launch, stem }: RecentEntry) => {
      const payload = { source: body, files, args, launch: decodeLaunch(launch), stem };
      if (!loadProgramWithConfirm(payload)) return;
      saveArgs(body, args);
      setArgsText(args);
      // Back on top: filing the program it replaced may have pushed it out.
      recent.push(name, body, { files, args, launch, stem }, "replaced");
    },
    [loadProgramWithConfirm, setArgsText, recent],
  );
  return {
    loadedSourceRef,
    loadedFilesRef,
    loadedChecksRef,
    handleImport,
    handleImportMany,
    handleDrop,
    fileBeforeRemoving,
    loadProgramWithConfirm,
    mayOpen,
    openRecent,
  };
}

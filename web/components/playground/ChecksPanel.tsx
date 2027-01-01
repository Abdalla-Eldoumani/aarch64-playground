"use client";

import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { display } from "@/lib/content/exercise-checker";
import { HEADLESS_STEP_BUDGET } from "@/lib/emulator/headless-run";
import { formatSteps } from "@/lib/emulator/format-steps";
import { DOUBLE_PRESS_MS } from "@/lib/hooks/use-focus-trap";
import { runChecks, type ChecksRun } from "@/lib/playground/check-runner";
import type { Workspace } from "@/lib/playground/file-map";
import {
  MAX_CHECKS,
  MAX_NAME_CHARS,
  exitStatus,
  gradeCheck,
  type CheckVerdict,
  type OutputDifference,
  type ProgramCheck,
} from "@/lib/playground/program-checks";
import { MAX_ARGS_CHARS, MAX_STDIN_BYTES, validateStdin } from "@/lib/playground/upload-guard";
import { CheckSquare } from "@/components/ui/CheckSquare";

export interface ChecksPanelProps {
  checks: ProgramCheck[];
  onChange: Dispatch<SetStateAction<ProgramCheck[]>>;
  /** The workspace on screen; a run reads it at the moment it starts. */
  workspace: Workspace;
  /** The working set's files, read when a run starts. */
  workingFiles: () => Record<string, Uint8Array>;
}

type Report =
  | Extract<ChecksRun, { kind: "assemble-error" }>
  /** `ran` is the list as it stood, so an edited check stops showing a stale result. */
  | { kind: "ran"; ran: ProgramCheck[]; verdicts: CheckVerdict[] };

const FIELD = "field field-code field-low";
const LABEL = "mb-0.5 block text-label text-soft";
const CAP_NOTE = "mt-0.5 text-label text-pencil";

/** A share link drops every check when one field is over this. */
const CAP_KIB = MAX_STDIN_BYTES / 1024;

/** Characters shown ahead of the first difference, so the reader sees what led to it. */
const LEAD_CHARS = 40;

function checkName(check: ProgramCheck, index: number): string {
  return check.name.trim() || `check ${index + 1}`;
}

function blankCheck(index: number): ProgramCheck {
  return { name: `check ${index + 1}`, stdin: "", args: "", stdout: "" };
}

/** What a check gives the program and wants back, in a line beside its name. */
function summary(check: ProgramCheck): string {
  const first = (text: string) => text.trim().split("\n")[0];
  const parts = [
    check.args.trim() && `args ${check.args.trim()}`,
    check.stdin.trim() && `input ${first(check.stdin)}`,
    check.stdout.trim() && `prints ${first(check.stdout)}`,
    check.exitCode !== undefined && `returns ${check.exitCode}`,
  ];
  return parts.filter(Boolean).join(", ");
}

/** The words beside a check that say how its run went. */
function verdictLine(check: ProgramCheck, verdict: CheckVerdict): string {
  switch (verdict.miss) {
    case null:
      return verdict.loose ? "passes, ignoring trailing whitespace" : "passes";
    case "fault":
      return `crashed: ${verdict.error}`;
    case "step-limit":
      return `did not finish within ${formatSteps(HEADLESS_STEP_BUDGET)}`;
    case "stdout":
      return "wrong output";
    case "exit":
      return `exit code ${verdict.exitCode ?? "none"}, expected ${check.exitCode}`;
    default: {
      const exhaustive: never = verdict.miss;
      return exhaustive;
    }
  }
}

/** A line as the reader sees it: quoted, so leading spaces and an empty line show, and clipped around `column`. */
function shown(line: string | null, column: number): string {
  if (line === null) return "(no line)";
  const from = Math.max(0, column - LEAD_CHARS);
  return display(from > 0 ? `...${line.slice(from)}` : line);
}

function Difference({ difference }: { difference: OutputDifference }) {
  return (
    <div className="text-label">
      <div className="text-soft">first difference, line {difference.line}</div>
      <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2">
        <span className="text-soft">expected</span>
        <span className="break-all font-mono">{shown(difference.expected, difference.column)}</span>
        <span className="text-soft">actual</span>
        <span className="break-all font-mono text-pencil">{shown(difference.actual, difference.column)}</span>
      </div>
    </div>
  );
}

/**
 * The program's own test cases: each one gives stdin and arguments and says
 * what the program must print, and optionally exit with. Every run happens
 * on a separate machine, so the program being debugged is left alone.
 */
export function ChecksPanel({ checks, onChange, workspace, workingFiles }: ChecksPanelProps) {
  const id = useId();
  const [open, setOpen] = useState<number | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState<"checks" | "fill" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // A fill ends after the list may have changed, and must know if its check still stands.
  const latest = useRef(checks);
  useEffect(() => {
    latest.current = checks;
  });
  const addRef = useRef<HTMLButtonElement>(null);
  const editRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const removedAt = useRef(Number.NEGATIVE_INFINITY);

  const update = (index: number, patch: Partial<ProgramCheck>) => {
    onChange(checks.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  };

  const add = () => {
    onChange([...checks, blankCheck(checks.length)]);
    setOpen(checks.length);
  };

  const remove = (index: number, clicks: number) => {
    // The next check's remove button slides into this one's place, so a double
    // press would remove it too; a touch's second tap can still say 1.
    if (clicks > 1 || performance.now() - removedAt.current < DOUBLE_PRESS_MS) return;
    removedAt.current = performance.now();
    // Committed now, so the row the focus moves to already shows its new check.
    flushSync(() => {
      onChange(checks.filter((_, i) => i !== index));
      // Results are matched to checks by position, so a removal drops them.
      setReport(null);
      setOpen(null);
    });
    const left = checks.length - 1;
    (left === 0 ? addRef.current : editRefs.current[Math.min(index, left - 1)])?.focus();
  };

  const runAll = async () => {
    setBusy("checks");
    setNote(null);
    const ran = checks;
    try {
      const result = await runChecks(workspace, ran, workingFiles());
      setReport(
        result.kind === "assemble-error"
          ? result
          : { kind: "ran", ran, verdicts: ran.map((c, i) => gradeCheck(c, result.outcomes[i])) },
      );
    } catch {
      setNote("the emulator did not load, so nothing ran. reload the page and try again");
    } finally {
      setBusy(null);
    }
  };

  const fill = async (index: number) => {
    const target = checks[index];
    setBusy("fill");
    setNote(null);
    try {
      const result = await runChecks(workspace, [target], workingFiles());
      if (result.kind === "assemble-error") {
        setReport(result);
        return;
      }
      const outcome = result.outcomes[0];
      if (validateStdin(outcome.stdout) !== null) {
        setNote(
          `the program printed over ${CAP_KIB} KiB, too long for a share link to carry, so nothing was filled`,
        );
      } else if (!latest.current.includes(target)) {
        setNote("the check changed while the program ran, so nothing was filled");
      } else {
        // Against the list as it is now, so changes to other checks during the run stay.
        onChange((now) => now.map((c) => (c === target ? { ...c, stdout: outcome.stdout } : c)));
        // As $? shows it, so the note never names a code the exit field refuses.
        const exitCode = exitStatus(outcome.exitCode);
        setNote(
          outcome.error !== null || !outcome.finished
            ? "filled with what the program printed before it stopped early"
            : `filled with the program's output (it exited with ${exitCode ?? "no code"})`,
        );
      }
    } catch {
      setNote("the emulator did not load, so nothing ran. reload the page and try again");
    } finally {
      setBusy(null);
    }
  };

  // The rows and the count read the same verdicts. Matched by identity: an edit
  // makes a new check, and a check added since the run was never in it.
  const verdicts = checks.map((check, i) =>
    report?.kind === "ran" && report.ran[i] === check ? report.verdicts[i] : null,
  );
  const current = verdicts.filter((v) => v !== null);
  const ranCount = current.length;
  const passCount = current.filter((v) => v.pass).length;
  const status =
    busy === "checks"
      ? `running ${checks.length} ${checks.length === 1 ? "check" : "checks"}`
      : note ??
        (report?.kind === "assemble-error"
          ? "the program does not assemble, so no check ran"
          : ranCount > 0
            ? `${passCount} of ${ranCount} ${ranCount === 1 ? "check passes" : "checks pass"}`
            : "");

  return (
    <div className="tab-body">
      <h2 className="sr-only">Checks</h2>
      <div className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <button
          type="button"
          className="btn btn-filled"
          onClick={() => void runAll()}
          disabled={busy !== null || checks.length === 0}
        >
          Run checks
        </button>
        <button
          ref={addRef}
          type="button"
          className="btn btn-paper"
          onClick={add}
          disabled={checks.length >= MAX_CHECKS}
        >
          Add check
        </button>
        <p role="status" className="ml-1 min-w-0">
          {status}
        </p>
        {status === "" && (
          <p className="min-w-0 text-soft">A check gives the program some input and says what it should print.</p>
        )}
      </div>
      {report?.kind === "assemble-error" && (
        <p className="mb-2 break-words border-l-2 border-pencil pl-2 font-mono text-label text-pencil">
          {report.message}
        </p>
      )}
      {checks.length === 0 && (
        <p className="max-w-[80ch] text-soft">
          No checks yet. Add one, then run checks to test the program on all of them at once. Checks last
          until you load another program or close the page; a share link carries them with the program.
        </p>
      )}
      <ul>
        {checks.map((check, index) => {
          const verdict = verdicts[index];
          const editing = open === index;
          const base = `${id}-${index}`;
          const name = checkName(check, index);
          // Only the open check's fields are measured: each measure encodes the whole text.
          const stdinOver = editing && validateStdin(check.stdin) !== null;
          const stdoutOver = editing && validateStdin(check.stdout) !== null;
          return (
            <li key={index}>
              <div className="flex min-h-8 items-center gap-2">
                {verdict && <CheckSquare pass={verdict.pass} />}
                <b className="min-w-0 max-w-[150px] flex-[0_1_auto] truncate font-semibold [@container(width>=560px)]:w-[150px]">
                  {name}
                </b>
                <span className="min-w-0 flex-1 truncate text-soft">{summary(check)}</span>
                {verdict && (
                  <span className={`min-w-0 ${verdict.pass ? "font-pen text-body text-pen" : "text-pencil"}`}>
                    {verdictLine(check, verdict)}
                  </span>
                )}
                <button
                  ref={(node) => {
                    editRefs.current[index] = node;
                  }}
                  type="button"
                  className="tab touch-target"
                  aria-expanded={editing}
                  aria-controls={`${base}-fields`}
                  aria-label={`${editing ? "close" : "edit"} ${name}`}
                  onClick={() => setOpen(editing ? null : index)}
                >
                  {editing ? "Close" : "Edit"}
                </button>
                <button
                  type="button"
                  className="tab touch-target"
                  aria-label={`remove ${name}`}
                  onClick={(e) => remove(index, e.detail)}
                >
                  Remove
                </button>
              </div>
              {verdict && (verdict.difference || (verdict.exitCode !== null && verdict.miss !== "exit")) && (
                <div className="pb-1 pl-[30px]">
                  {verdict.exitCode !== null && verdict.miss !== "exit" && (
                    <div className="text-label text-soft">exit code {verdict.exitCode}</div>
                  )}
                  {verdict.difference && <Difference difference={verdict.difference} />}
                </div>
              )}
              {editing && (
                <div id={`${base}-fields`} className="grid max-w-[560px] gap-2 pb-3 pt-1">
                  <div>
                    <label htmlFor={`${base}-name`} className={LABEL}>name</label>
                    <input
                      id={`${base}-name`}
                      type="text"
                      value={check.name}
                      maxLength={MAX_NAME_CHARS}
                      onChange={(e) => update(index, { name: e.target.value })}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      className={FIELD}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${base}-args`} className={LABEL}>args (after the program name)</label>
                    <input
                      id={`${base}-args`}
                      type="text"
                      value={check.args}
                      maxLength={MAX_ARGS_CHARS}
                      onChange={(e) => update(index, { args: e.target.value })}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      className={FIELD}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${base}-stdin`} className={LABEL}>stdin</label>
                    <textarea
                      id={`${base}-stdin`}
                      value={check.stdin}
                      rows={2}
                      onChange={(e) => update(index, { stdin: e.target.value })}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      aria-describedby={stdinOver ? `${base}-stdin-cap` : undefined}
                      className={FIELD}
                    />
                    {stdinOver && (
                      <p id={`${base}-stdin-cap`} className={CAP_NOTE}>
                        over {CAP_KIB} KiB, too long for a share link to carry
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor={`${base}-stdout`} className={LABEL}>expected output</label>
                    <textarea
                      id={`${base}-stdout`}
                      value={check.stdout}
                      rows={3}
                      onChange={(e) => update(index, { stdout: e.target.value })}
                      spellCheck={false}
                      autoCorrect="off"
                      autoCapitalize="off"
                      aria-describedby={stdoutOver ? `${base}-stdout-cap` : undefined}
                      className={FIELD}
                    />
                    {stdoutOver && (
                      <p id={`${base}-stdout-cap`} className={CAP_NOTE}>
                        over {CAP_KIB} KiB, too long for a share link to carry
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="w-36">
                      <label htmlFor={`${base}-exit`} className={LABEL}>exit code (optional)</label>
                      <input
                        id={`${base}-exit`}
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={255}
                        value={check.exitCode ?? ""}
                        onChange={(e) => {
                          const text = e.target.value;
                          const code = Number(text);
                          if (text === "") update(index, { exitCode: undefined });
                          else if (Number.isInteger(code) && code >= 0 && code <= 255) {
                            update(index, { exitCode: code });
                          }
                        }}
                        className={FIELD}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-paper ml-auto"
                      disabled={busy !== null}
                      onClick={() => void fill(index)}
                    >
                      Fill expected output from a run
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

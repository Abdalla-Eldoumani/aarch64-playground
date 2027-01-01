"use client";

import { useEffect } from "react";
import { useToast } from "@/components/ui/Toast";
import { argsKey } from "@/lib/playground/recent-programs";
import {
  safeGetItem,
  safeRemoveItem,
  safeSetItem,
} from "@/lib/playground/safe-storage";
import { validateArgs } from "@/lib/playground/upload-guard";

export interface ArgsInputProps {
  /** The current source, which keys the per-program persistence. */
  source: string;
  /** Raw text from the input. Parent calls `parseArgs` before passing to assemble. */
  value: string;
  onChange: (next: string) => void;
}

/** The args last used with this main.asm. */
export function savedArgs(source: string): string {
  return safeGetItem(argsKey(source)) ?? "";
}

/** An emptied args box drops its key rather than storing "". */
export function saveArgs(source: string, value: string): void {
  if (value) safeSetItem(argsKey(source), value);
  else safeRemoveItem(argsKey(source));
}

/**
 * Compact text input beside the run buttons for command-line arguments.
 * The value gets parsed shell-style (`hello "two words"` -> two args)
 * and threaded into the next assemble call so `main(int argc, char **argv)`
 * sees them. Last-used args persist per-program in localStorage so a
 * student returning to command-line-args keeps their `hello world` typed in.
 */
export function ArgsInput({ source, value, onChange }: ArgsInputProps) {
  const toast = useToast();

  // Validate the args ingress before propagating. An over-cap value is
  // rejected and the previous (in-bounds) value is kept.
  const handleChange = (next: string) => {
    const error = validateArgs(next);
    if (error) {
      toast.error(error);
      // A rejected over-cap input goes to the console as well as the toast, per
      // the input-validation policy.
      console.warn(`rejected over-cap args: ${error}`);
      return;
    }
    onChange(next);
  };

  // Restore whatever args were last typed for this program.
  useEffect(() => {
    const saved = savedArgs(source);
    if (saved && saved !== value) {
      onChange(saved);
    }
    // Run only when the program changes; we don't want to clobber the
    // user's in-progress typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // Debounced so storage is written once typing pauses, not on every keystroke.
  useEffect(() => {
    const id = setTimeout(() => saveArgs(source, value), 250);
    return () => clearTimeout(id);
  }, [source, value]);

  return (
    // The word shows at every width, and the empty box shows nothing: a sample
    // value there read as arguments the program would get.
    <label className="inline-flex flex-none items-center gap-2 text-body font-medium text-soft">
      <span>args</span>
      <input
        type="text"
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="args (command-line arguments)"
        className="field field-code field-low w-[106px] text-code max-[1420px]:w-[78px] max-[1180px]:w-[90px] min-[861px]:min-h-8 min-[861px]:border min-[861px]:border-edge"
      />
    </label>
  );
}

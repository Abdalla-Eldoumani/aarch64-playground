"use client";

import { useEffect } from "react";
import { useToast } from "@/components/ui/Toast";
import { hashString } from "@/lib/playground/recent-programs";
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

const STORE_KEY_PREFIX = "aarch64-playground:args:";

/** The args last used with this main.asm. */
export function savedArgs(source: string): string {
  return safeGetItem(STORE_KEY_PREFIX + hashString(source)) ?? "";
}

/** An emptied args box drops its key rather than storing "". */
export function saveArgs(source: string, value: string): void {
  const key = STORE_KEY_PREFIX + hashString(source);
  if (value) safeSetItem(key, value);
  else safeRemoveItem(key);
}

/**
 * Compact text input rendered in the header for command-line arguments.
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
    <label className="inline-flex items-center gap-1 text-[12px] text-[var(--text-secondary)]">
      <span>args</span>
      <input
        type="text"
        value={value}
        onChange={(e) => handleChange(e.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-label="args (command-line arguments)"
        className="touch-target bg-[var(--bg-raised)] border border-[var(--border)] rounded px-2 py-2 sm:py-0.5 min-h-[36px] sm:min-h-0 font-mono text-[12px] text-[var(--text-primary)] w-24 sm:w-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cyan)]"
      />
    </label>
  );
}

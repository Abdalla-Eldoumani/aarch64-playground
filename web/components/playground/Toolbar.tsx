"use client";

import { DiagnosticBundle } from "@/components/playground/DiagnosticBundle";
import { ShortcutChip } from "@/components/ui/ShortcutChip";
import type { DiagnosticBundle as DiagnosticBundleData } from "@/lib/playground/diagnostic-bundle";

export interface ToolbarProps {
  /** share and tools. */
  onShare: () => void;
  onTutorials: () => void;
  /** Gathers the diagnostic snapshot when its dialog opens; kept in the parent
   *  so the toolbar holds no emulator-hub state. */
  buildDiagnostic: () => Promise<DiagnosticBundleData>;
  /** Opens the keyboard shortcut list. */
  onOpenShortcuts: () => void;
  /** Starts the interface walkthrough from its own button. Only the phone's
   *  menu passes it: there the tutorials panel is a third tap away. */
  onWalkthrough?: () => void;
  /** Opens the standalone command-palette modal. A visible labeled control so
   *  discovery never depends on the Ctrl+K shortcut. */
  onOpenCommandPalette: () => void;
  className?: string;
}

const TOOL = "btn btn-quiet";

/**
 * Every tool is a visible, named button, so none depends on a shortcut. It
 * sits at the end of the tools row, and in the phone's menu sheet.
 */
export function Toolbar({
  onShare,
  onTutorials,
  buildDiagnostic,
  onOpenShortcuts,
  onWalkthrough,
  onOpenCommandPalette,
  className = "",
}: ToolbarProps) {
  return (
    <div role="group" aria-label="share and tools" className={`flex flex-wrap items-center gap-0.5 ${className}`}>
      <button type="button" onClick={onShare} aria-label="share program" data-walkthrough="share" className={TOOL}>
        Share
      </button>
      <DiagnosticBundle build={buildDiagnostic} />
      <button type="button" onClick={onTutorials} data-walkthrough="tutorials" className={TOOL}>
        Tutorials
      </button>
      {onWalkthrough && (
        <button type="button" onClick={onWalkthrough} className={TOOL}>
          Walkthrough
        </button>
      )}
      <button
        type="button"
        onClick={onOpenCommandPalette}
        // The accessible name matches the visible label (WCAG label-in-name);
        // the title still spells out what the button opens.
        aria-label="commands"
        title="open the command palette (Ctrl+K)"
        aria-keyshortcuts="Control+K"
        data-walkthrough="commands"
        className={TOOL}
      >
        Commands
        <ShortcutChip keys="Ctrl K" />
      </button>
      {/* No F keys on a touch screen, so no shortcut list either. */}
      <button
        type="button"
        onClick={onOpenShortcuts}
        aria-label="keyboard shortcuts"
        title="keyboard shortcuts (?)"
        className={`${TOOL} [@media(pointer:coarse)]:hidden`}
      >
        ?
      </button>
    </div>
  );
}

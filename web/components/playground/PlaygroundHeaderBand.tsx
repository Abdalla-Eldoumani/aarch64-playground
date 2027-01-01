"use client";

import { useState, type ReactNode } from "react";
import { ExampleLoader } from "@/components/playground/ExampleLoader";
import { ImportExport } from "@/components/playground/ImportExport";
import { RecentPrograms } from "@/components/playground/RecentPrograms";
import { Toolbar } from "@/components/playground/Toolbar";
import { MoreSheet } from "@/components/playground/MoreSheet";
import { Wordmark } from "@/components/ui/Wordmark";
import { MenuIcon } from "@/components/chrome/SiteIcons";
import type { RecentEntry } from "@/lib/playground/recent-programs";
import type { DiagnosticBundle } from "@/lib/playground/diagnostic-bundle";
import type { SourceFile } from "@/lib/playground/file-map";
import type { ImportTarget } from "@/lib/hooks/use-import-target";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";

export interface PlaygroundHeaderBandProps {
  /** Program delivery: the example dropdown hands a whole payload over,
   *  never a bare text swap. */
  onLoadProgram: (payload: HandoffPayload) => void;
  /** The example the program on screen came from, by its stem. */
  example: string | null;
  source: string;
  files: SourceFile[];
  /** Where the next single-file import lands; the shell computes it from the
   *  active tab. */
  importTarget: ImportTarget;
  onImport: (target: ImportTarget, body: string) => void;
  onImportMany: (files: { name: string; body: string }[]) => void;
  recent: { entries: RecentEntry[]; open: (entry: RecentEntry) => void; clear: () => void };
  /** Where the program runs, and its arguments: in the phone's menu, and beside
   *  the run buttons on a wider screen. */
  runSetup: ReactNode;
  onShare: () => void;
  onTutorials: () => void;
  /** Gathered by the shell, which owns the hub the snapshot reads. */
  buildDiagnostic: () => Promise<DiagnosticBundle>;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
  /** Starts the interface walkthrough; the phone's menu offers it directly. */
  onWalkthrough: () => void;
  /** The phone bar: home, examples, and a menu sheet with everything else. */
  compact?: boolean;
}

/**
 * The playground's tools. It holds no state of its own: every control
 * reports to the shell, which owns the workspace and the machine.
 */
export function PlaygroundHeaderBand({
  onLoadProgram,
  example,
  source,
  files,
  importTarget,
  onImport,
  onImportMany,
  recent,
  runSetup,
  onShare,
  onTutorials,
  buildDiagnostic,
  onOpenCommandPalette,
  onOpenShortcuts,
  onWalkthrough,
  compact = false,
}: PlaygroundHeaderBandProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  // An action that opens a dialog of its own, or replaces the program, first
  // puts the sheet away.
  const fromSheet = (action: () => void) => () => {
    setSheetOpen(false);
    action();
  };

  const program = (
    <>
      <ImportExport
        source={source}
        files={files}
        target={importTarget}
        onImport={onImport}
        onImportMany={onImportMany}
      />
      <RecentPrograms
        entries={recent.entries}
        // A recent is a program delivery, not a text swap: the machine
        // resets and the seeds clear, so the previous program's
        // registers, console, stdin, and files cannot show under the
        // recalled source. The displaced program lands in recents.
        onLoad={(entry) => {
          setSheetOpen(false);
          recent.open(entry);
        }}
        onClear={recent.clear}
      />
    </>
  );
  if (compact) {
    return (
      // The phone bar replaces both the site bar and the band, so it carries
      // the top safe area and the home link itself.
      <div className="flex min-h-[calc(50px+var(--safe-top))] items-center gap-2 bg-desk pt-[var(--safe-top)] pl-[max(14px,var(--safe-left))] pr-[max(6px,var(--safe-right))] max-[359px]:gap-1 max-[359px]:pl-2 max-[359px]:pr-0">
        <Wordmark className="shrink-0 min-h-[44px]" />
        <ExampleLoader onLoad={onLoadProgram} fill />
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          aria-label="menu"
          aria-haspopup="dialog"
          data-walkthrough="menu"
          aria-expanded={sheetOpen}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink hover:bg-desk-hover focus-visible:-outline-offset-2"
        >
          <MenuIcon />
        </button>
        <MoreSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          sections={[
            { key: "program", label: "Program", content: <>{program}{runSetup}</> },
            {
              key: "tools",
              label: "Tools",
              content: (
                <Toolbar
                  onShare={fromSheet(onShare)}
                  onTutorials={fromSheet(onTutorials)}
                  buildDiagnostic={buildDiagnostic}
                  onOpenCommandPalette={fromSheet(onOpenCommandPalette)}
                  onOpenShortcuts={fromSheet(onOpenShortcuts)}
                  onWalkthrough={fromSheet(onWalkthrough)}
                />
              ),
            },
          ]}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-10 flex-none items-center [@media(max-height:780px)]:min-h-[38px]">
      <div className="row-room">
        <div className="tool-row">
          <ExampleLoader onLoad={onLoadProgram} current={example} />
          {program}
          <Toolbar
            className="ml-auto"
            onShare={onShare}
            onTutorials={onTutorials}
            buildDiagnostic={buildDiagnostic}
            onOpenCommandPalette={onOpenCommandPalette}
            onOpenShortcuts={onOpenShortcuts}
          />
        </div>
      </div>
    </div>
  );
}

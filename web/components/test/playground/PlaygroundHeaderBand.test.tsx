// The header band off a phone: the program's controls and the tools, in one row
// under the site bar.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/playground",
}));

import { PlaygroundHeaderBand } from "@/components/playground/PlaygroundHeaderBand";

afterEach(() => cleanup());

function band() {
  return render(
    <PlaygroundHeaderBand
      onLoadProgram={vi.fn()}
      source="main: ret"
      files={[]}
      importTarget={{ kind: "main" }}
      onImport={vi.fn()}
      onImportMany={vi.fn()}
      recent={{ entries: [], open: vi.fn(), clear: vi.fn() }}
      example={null}
      runSetup={null}
      onShare={vi.fn()}
      onTutorials={vi.fn()}
      buildDiagnostic={vi.fn(async () => ({ source: "" }))}
      onOpenCommandPalette={vi.fn()}
      onOpenShortcuts={vi.fn()}
      onWalkthrough={vi.fn()}
    />,
  );
}

describe("PlaygroundHeaderBand", () => {
  it("carries the tools under the site bar", () => {
    band();
    expect(screen.getByRole("group", { name: "share and tools" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "open navigation" })).toBeNull();
  });
});

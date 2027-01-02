"use client";

import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";

/** The hero's program with its finished run, ready to be run again. */
export function HeroDemo({ picture }: { picture?: RunPicture }) {
  return (
    // One fixed height at every width, so the page cannot shift as the emulator
    // loads; the frame arranges itself to fit.
    <div className="sheet flex h-[560px] flex-col overflow-hidden">
      <EmbeddablePlayground
        chrome="embed"
        startSource={HERO_PROGRAM}
        picture={picture}
        readOnly
        // A demonstration needs no editing surface, so the landing never loads
        // the editor at all.
        staticEditor
        showStep={false}
        showBack={false}
      />
    </div>
  );
}

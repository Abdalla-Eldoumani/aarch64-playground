"use client";

import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";

/** The hero's program with its finished run, ready to be run again. */
export function HeroDemo({ picture }: { picture?: RunPicture }) {
  return (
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
      fileName="tri.s"
      rows={30}
      className="embed-home"
    />
  );
}

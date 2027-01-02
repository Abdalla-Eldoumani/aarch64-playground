"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { EmbeddablePlayground, type EmbeddablePlaygroundHandle } from "@/components/playground/EmbeddablePlayground";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";

/** The home page's program with its finished run, which the stylesheet uncovers
 *  once, ready to be run again. Its button holds the drawing while that is under
 *  way and lets it go on, then shows it again. Once the reader has run the program
 *  there is no picture, and the button runs that. */
export function HeroDemo({ picture, href }: { picture?: RunPicture; href: string }) {
  const demo = useRef<EmbeddablePlaygroundHandle>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<"going" | "held" | "over">("going");
  const isOver = phase === "over";
  // The animations end together, or are broken off when the picture goes or a phone is
  // turned. What `embed-over` keeps from starting again is there whole from then on.
  useEffect(() => {
    if (isOver) return;
    const onOver = () => setPhase("over");
    void Promise.all(uncovering(button.current).map(({ finished }) => finished)).then(onOver, onOver);
  }, [isOver]);

  const onPress = () => {
    if (isOver && !button.current?.closest(".embed-frame")?.querySelector(".listing-picture")) {
      demo.current?.assembleAndRun();
      return;
    }
    for (const animation of uncovering(button.current)) {
      if (phase === "going") animation.pause();
      else animation.play();
    }
    setPhase(phase === "going" ? "held" : "going");
  };

  const name = phase === "going" ? "Pause" : "Play";
  return (
    <EmbeddablePlayground
      ref={demo}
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
      className={isOver ? "embed-home embed-over" : "embed-home"}
      // With less motion the picture is simply there, and there is nothing to hold.
      lead={
        <button ref={button} type="button" onClick={onPress} aria-label={name.toLowerCase()} className="btn !min-w-[68px] motion-reduce:hidden">
          {name}
        </button>
      }
      tail={
        <Link href={href} prefetch={false} className="btn btn-quiet font-semibold">
          Open this example in the playground
        </Link>
      }
    />
  );
}

/** The animations of the stylesheet that uncover the picture `button` stands over; none once it is gone. */
function uncovering(button: HTMLElement | null) {
  const all = button?.closest(".embed-frame")?.getAnimations?.({ subtree: true }) ?? [];
  return all.filter((animation) => (animation as CSSAnimation).animationName?.startsWith("uncover"));
}

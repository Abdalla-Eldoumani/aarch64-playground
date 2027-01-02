"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { EmbeddablePlayground, type EmbeddablePlaygroundHandle } from "@/components/playground/EmbeddablePlayground";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";

/** The home page's program with its finished run, which the stylesheet uncovers
 *  once, ready to be run again. */
export function HeroDemo({ picture, href }: { picture?: RunPicture; href: string }) {
  const demo = useRef<EmbeddablePlaygroundHandle>(null);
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
      className="embed-home"
      lead={<PauseButton onRun={() => demo.current?.assembleAndRun()} />}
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

/** Holds the drawing while it is uncovered and lets it go on, then shows it again.
 *  Once the reader has run the program there is no picture, and it runs that. */
function PauseButton({ onRun }: { onRun: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [isGoing, setIsGoing] = useState(true);
  // They end together, or are broken off when the picture goes.
  const waitForEnd = useCallback(() => {
    const onOver = () => setIsGoing(false);
    void Promise.all(uncovering(button.current).map(({ finished }) => finished)).then(onOver, onOver);
  }, []);
  useEffect(waitForEnd, [waitForEnd]);

  const onPress = () => {
    const all = uncovering(button.current);
    if (!all.length) return onRun();
    for (const animation of all) {
      if (isGoing) animation.pause();
      else animation.play();
    }
    if (!isGoing) waitForEnd();
    setIsGoing(!isGoing);
  };

  // With less motion the picture is simply there, and there is nothing to hold.
  return (
    <button ref={button} type="button" onClick={onPress} aria-label={isGoing ? "pause" : "play"} className="btn !min-w-[68px] motion-reduce:hidden">
      {isGoing ? "Pause" : "Play"}
    </button>
  );
}

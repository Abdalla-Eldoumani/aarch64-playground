import Link from "next/link";
import { HeroDemo } from "@/components/landing/HeroDemo";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";
import { buildShareHash } from "@/lib/playground/share";

// The demo's program, as a playground link. It is built on the
// server, so the landing ships the finished href and never the codec.
const PLAYGROUND_HREF = `/playground${buildShareHash({ source: HERO_PROGRAM })}`;

/**
 * The landing hero. A server component: only the demo frame (HeroDemo) ships
 * script. `picture` is the finished run of its program.
 */
export function Hero({ picture }: { picture?: RunPicture }) {
  return (
    <section
      aria-labelledby="hero-heading"
      className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-6 pb-8 pt-10"
    >
      <div className="flex max-w-3xl flex-col gap-3">
        <h1 id="hero-heading" className="font-book text-display">
          Look inside the machine
        </h1>
        <p className="text-lead text-soft">
          AArch64 Playground is a hand-written ARMv8 emulator and visual
          debugger that runs in your browser, with nothing to install. Paste a
          program, assemble it, and watch the registers, the stack, and memory
          update as each instruction runs.
        </p>
      </div>

      <HeroDemo picture={picture} />

      <div className="flex flex-wrap items-center gap-4">
        <Link
          href={PLAYGROUND_HREF}
          className="button button-main button-large"
        >
          Open this example in the playground
        </Link>
      </div>
    </section>
  );
}

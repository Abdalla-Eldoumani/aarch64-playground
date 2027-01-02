import { HeroDemo } from "@/components/landing/HeroDemo";
import { HomeLink } from "@/components/landing/HomeLink";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import type { RunPicture } from "@/lib/content/run-pictures";
import { buildShareHash } from "@/lib/playground/share";

// The demo's program, as a playground link. It is built on the
// server, so the landing ships the finished href and never the codec.
const PLAYGROUND_HREF = `/playground${buildShareHash({ source: HERO_PROGRAM })}`;

/**
 * The top of the home page: what the site is, its two ways in, and a program
 * with its run drawn. A server component: only the demo (HeroDemo) ships
 * script. `picture` is the finished run, `firstLesson` the first lesson's slug.
 */
export function Hero({ picture, firstLesson = "" }: { picture?: RunPicture; firstLesson?: string }) {
  return (
    <section aria-labelledby="hero-heading" className="mx-auto max-w-[1440px]">
      <div className="px-[18px] pb-[18px] pt-4 md:px-[52px] md:pb-[22px] md:pt-[30px]">
        <h1 id="hero-heading" className="max-w-[15em] text-balance font-book text-display">
          Run your ARM assembly and see what every line did
        </h1>
        <p className="mb-[22px] mt-3.5 max-w-[36em] text-pretty text-lead">
          Write ARMv8 the way CPSC 355 teaches it, run it here, and read each value next to the line that made it.
          Nothing to install, and nothing to sign in to.
        </p>
        <div className="flex flex-wrap items-center gap-2.5">
          <HomeLink href="/playground" className="btn btn-main btn-large">
            Open the playground
          </HomeLink>
          <HomeLink href={`/learn/${firstLesson}`} prefetch={false} className="btn btn-quiet rounded-[8px] px-4 py-3 text-fact font-semibold">
            Start with lesson 1
          </HomeLink>
        </div>
      </div>
      <div className="p-2 md:px-3.5 md:pb-4 md:pt-3">
        {/* The parts of the program's frame have headings of their own, one level down. */}
        <h2 className="sr-only">An example program</h2>
        <HeroDemo picture={picture} href={PLAYGROUND_HREF} />
      </div>
    </section>
  );
}

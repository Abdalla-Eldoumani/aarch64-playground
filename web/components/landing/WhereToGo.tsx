import type { ReactNode } from "react";
import { HomeLink } from "@/components/landing/HomeLink";
import { CheckSquare } from "@/components/ui/CheckSquare";
import { loadExercise, loadExerciseIndex } from "@/lib/content/exercises";
import { loadLessonDrawings } from "@/lib/content/lesson-drawings";
import { loadLessonIndex } from "@/lib/content/lessons";
import { smallSvg } from "@/lib/run-drawing/small";

/** Lessons whose programs draw four different shapes. */
const DRAWN = ["pretest-loop", "subroutines", "external-data", "vector-registers"];
const GRADED = "sum-to-n";

/** The three places besides the playground, each with a working piece of itself. */
export function WhereToGo() {
  const drawings = loadLessonDrawings();
  const graded = loadExercise(GRADED);
  const inputs = graded && "hiddenCases" in graded ? [graded.stdin, ...(graded.hiddenCases ?? []).slice(0, 3).map(({ stdin }) => stdin)] : [];
  return (
    <section aria-labelledby="routes-heading" className="mx-auto max-w-[1440px] px-[18px] pt-10 md:px-[52px] md:pt-[60px]">
      <h2 id="routes-heading" className="font-book text-section">
        Where to go
      </h2>
      <ul className="sheet -mx-2.5 mt-3 divide-y divide-line md:-mx-[38px] md:mt-4">
        <Place
          name="Learn"
          href="/learn"
          about={`${loadLessonIndex().length} lessons in order, each with programs you can change and run. The drawing beside a lesson is its own program running.`}
        >
          {DRAWN.map((slug) => (
            <span key={slug} className="h-[66px] min-w-0 flex-1" dangerouslySetInnerHTML={{ __html: smallSvg(drawings[slug]) }} />
          ))}
        </Place>
        <Place
          name="Practice"
          href="/practice"
          about={`${loadExerciseIndex().length} exercises. Your program is run on inputs you have not seen, and quizzes, blanks, and frame drawings are graded on the page.`}
        >
          <span className="flex flex-wrap gap-x-3.5 gap-y-1.5">
            {inputs.map((input) => (
              <span key={input} className="inline-flex items-center gap-[7px] whitespace-nowrap font-mono text-code">
                n = {input?.trim().replace("-", "\u2212")} <CheckSquare pass />
              </span>
            ))}
          </span>
        </Place>
        <Place
          name="Reference"
          href="/reference"
          about="Every instruction the emulator runs. Find one by its name, by what it does, or by the C it stands for, then run it on the spot."
        >
          <span className="flex flex-1 flex-wrap items-center justify-between gap-x-2 rounded-[4px] bg-hi px-3.5 py-[5.5px] text-hi-ink">
            <code className="text-body font-semibold">madd x0, x1, x2, x3</code>
            <span className="font-pen text-register">x3 + x1 × x2</span>
          </span>
        </Place>
      </ul>
    </section>
  );
}

/** One line: the name, what is there, and a piece of it. The link lies over all of it, for the press and for the focus. */
function Place({ name, href, about, children }: { name: string; href: string; about: string; children: ReactNode }) {
  return (
    <li className="group relative grid items-center gap-x-9 gap-y-1.5 px-[18px] py-4 first:rounded-t-[8px] last:rounded-b-[8px] hover:bg-hover md:px-[38px] md:py-5 min-[861px]:min-h-[112px] min-[861px]:grid-cols-[130px_minmax(0,1fr)_300px] min-[1241px]:grid-cols-[150px_minmax(0,1fr)_430px]">
      <h3 className="font-book text-place decoration-2 underline-offset-[6px] group-hover:underline">
        <HomeLink
          href={href}
          // Plain false, not the nav's hover wrapper: that one needs state, and this
          // stays a server component. The nav has the hover path.
          prefetch={false}
          className="absolute inset-0 focus-visible:-outline-offset-2 group-first:rounded-t-[8px] group-last:rounded-b-[8px]"
        >
          <span className="sr-only">{name}</span>
        </HomeLink>
        <span aria-hidden="true">{name}</span>
      </h3>
      <p className="max-w-[36em] text-pretty text-fact text-soft">{about}</p>
      <div className="flex min-w-0 items-center gap-2.5 max-[860px]:mt-1.5">{children}</div>
    </li>
  );
}

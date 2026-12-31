import type { Metadata } from "next";
import { loadLessonIndex } from "@/lib/content/lessons";
import { LessonIndex } from "@/components/learn/LessonIndex";
import { pageMetadata } from "@/lib/content/seo";

export const metadata: Metadata = pageMetadata({
  title: "AArch64 assembly lessons",
  description:
    "Lessons in AArch64 assembly, from registers and loops to the stack, subroutines, floating point, and system calls, each with an editor you can run.",
  path: "/learn",
});

// Server page: the server-only loader validates every lesson at build time and
// the already-validated, order-sorted lessons are handed to the client index as
// plain data, so no client component ever imports the loader.
export default function LearnPage() {
  // Narrowed before it crosses the boundary: the index renders five fields,
  // and the lesson bodies it never reads are almost all of the weight.
  const lessons = loadLessonIndex();
  return (
    <section className="sheet page">
      <h1 className="mb-1.5 font-book text-title">
        Lessons
      </h1>
      <p className="max-w-3xl text-lead text-soft">
        Step-by-step lessons that pair a short reading with a live, runnable editor.
      </p>
      <div className="mt-8 max-w-2xl">
        <LessonIndex lessons={lessons} />
      </div>
    </section>
  );
}

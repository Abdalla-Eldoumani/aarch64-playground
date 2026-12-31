// Runs the lessons' programs and makes content/lesson-drawings.json from them.
// `npm run drawings` writes the file; any other run holds the file to them.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadLessonDrawings } from "@/lib/content/lesson-drawings";
import { loadAllLessons } from "@/lib/content/lessons";
import { parseArgs } from "@/lib/playground/args";
import { smallDrawing, type SmallDrawing } from "@/lib/run-drawing/small";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

/** A longer run is a grey block at this size. */
const MOST_STEPS = 500;

describe("the lessons' small drawings", () => {
  it("are each lesson's longest run that still shows its shape, as it goes today", async () => {
    const drawings: Array<[string, SmallDrawing]> = [];
    for (const { slug, body } of loadAllLessons()) {
      let best: SmallDrawing | undefined;
      for (const block of body) {
        if (block.type !== "editor") continue;
        const { run } = await runOf(block.starter, { input: block.stdin, args: parseArgs(block.args ?? "") });
        if (run.count > MOST_STEPS || run.count <= (best?.count ?? 0)) continue;
        best = smallDrawing(Array.from({ length: run.count }, (_, i) => run.line(i)), block.starter);
      }
      expect(best, slug).toBeDefined();
      expect(best!.path.length, slug).toBeLessThanOrEqual(160);
      drawings.push([slug, best!]);
    }
    const lines = drawings.map(([slug, drawing]) => `${JSON.stringify(slug)}:${JSON.stringify(drawing)}`);
    await expect(`{\n${lines.join(",\n")}\n}\n`).toMatchFileSnapshot(path.join(process.cwd(), "content/lesson-drawings.json"));
  }, 60_000);

  it("are read by the lesson's slug", () => {
    expect(loadLessonDrawings()["pretest-loop"]).toMatchObject({ count: 43, path: expect.arrayContaining([[0, 16]]) });
  });
});

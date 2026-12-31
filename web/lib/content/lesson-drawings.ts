/**
 * The small drawing beside each lesson: a program of its own, running.
 * content/lesson-drawings.json is made from the lessons by `npm run drawings`,
 * and a test makes it again and compares. Read when the site is built, as the
 * lessons are.
 */

import fs from "node:fs";
import path from "node:path";
import type { SmallDrawing } from "@/lib/run-drawing/small";

const FILE = path.join(process.cwd(), "content/lesson-drawings.json");

/** By the lesson's slug. */
export function loadLessonDrawings(): Record<string, SmallDrawing> {
  return JSON.parse(fs.readFileSync(FILE, "utf8")) as Record<string, SmallDrawing>;
}

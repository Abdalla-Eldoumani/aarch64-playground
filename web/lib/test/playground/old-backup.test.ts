// Pins how the helper files 2.10.0 set aside become one recent program: with
// the program that uses them, or where "restore N files" used to put them.
import { afterEach, describe, expect, it } from "vitest";
import { programFromBackup } from "@/lib/playground/old-backup";

const KEY = {
  current: "aarch64-playground:auto-save:current",
  files: "aarch64-playground:multi-files",
  backup: "aarch64-playground:multi-files-backup",
  recent: "aarch64-playground:auto-save:recent",
};
const TWICE = { name: "twice.s", body: "        .global twice\ntwice:  add w0, w0, w0\n        ret\n" };
const USES = "// uses it\nmain:   bl      twice\n        ret\n";
const EXAMPLE = "// an example that says twice in a comment\nmain:   ret\n";
const OWN = "// has its own\ntwice:  ret\nmain:   bl twice\n";

const recent = (...bodies: string[]) =>
  JSON.stringify(bodies.map((body, i) => ({ id: `${i}`, name: body, body, savedAt: i })));
function put(values: Partial<Record<keyof typeof KEY, string>>): void {
  for (const [key, value] of Object.entries(values)) {
    window.localStorage.setItem(KEY[key as keyof typeof KEY], value);
  }
}

afterEach(() => window.localStorage.clear());

describe("programFromBackup", () => {
  it.each([undefined, "[]", "not json", '[{"name":"x.s"}]'])("finds nothing in %j", (backup) => {
    put({ current: USES, ...(backup !== undefined && { backup }) });
    expect(programFromBackup()).toBeNull();
  });

  it("joins the files to the recent program that calls into them", () => {
    put({
      current: EXAMPLE,
      files: JSON.stringify([{ name: "example.s", body: "// theirs" }]),
      recent: recent(EXAMPLE, OWN, USES),
      backup: JSON.stringify([TWICE]),
    });
    expect(programFromBackup()).toEqual({ body: USES, args: undefined, files: [TWICE], kept: true });
  });

  it("joins them to the open program, beside its own files, when that is the one", () => {
    const other = { name: "other.s", body: "other: ret" };
    put({
      current: USES,
      files: JSON.stringify([other]),
      recent: recent(EXAMPLE),
      backup: JSON.stringify([TWICE]),
    });
    expect(programFromBackup()?.files).toEqual([other, TWICE]);
  });

  it("falls back to the open program when none calls into them", () => {
    const notes = { name: "notes.s", body: "// only words" };
    put({ current: EXAMPLE, recent: recent(USES), backup: JSON.stringify([notes]) });
    expect(programFromBackup()).toEqual({ body: EXAMPLE, args: undefined, files: [notes], kept: true });
  });
});

/**
 * The recent list as the browser holds it, read and written apart from the
 * code under test: a file of a thousand characters or more is there once,
 * under a number, and every later program that has it names the number.
 */
export type StoredProgram = {
  body: string;
  files: { name: string; body: string }[];
  name?: string;
  kept?: boolean;
  savedAt?: number;
  stem?: string;
  site?: boolean;
  turn?: string;
};
type Held = { name: string; body?: string; id?: number; same?: number };

export function storedList(): StoredProgram[] {
  const raw = JSON.parse(window.localStorage.getItem("aarch64-playground:auto-save:recent") ?? "[]") as (Omit<
    StoredProgram,
    "files"
  > & { files?: Held[] })[];
  const held = raw.flatMap((e) => e.files ?? []);
  const textOf = (f: Held) => f.body ?? held.find((other) => other.id === f.same)?.body ?? "a text that is gone";
  return raw.map((e) => ({ ...e, files: (e.files ?? []).map((f) => ({ name: f.name, body: textOf(f) })) }));
}

export function listText(list: StoredProgram[]): string {
  const held: string[] = [];
  return JSON.stringify(
    list.map(({ files, ...e }) => {
      if (files.length === 0) return e;
      return {
        ...e,
        files: files.map(({ name, body }) => {
          if (body.length < 1000) return { name, body };
          const same = held.indexOf(body);
          if (same >= 0) return { name, same: 1000 + same };
          return { name, body, id: 999 + held.push(body) };
        }),
      };
    }),
  );
}

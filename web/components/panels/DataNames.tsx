"use client";

import { useEffect, useMemo, useState } from "react";
import { dataNames, readData } from "@/lib/emulator/data-names";

export interface DataNamesProps {
  /** The program's text, where the names are written. */
  source: string;
  /** Where a name is in the loaded program. */
  resolveLabel: (name: string) => Promise<number | null>;
  /** Changes identity on every assemble or reset, so names look up again. */
  program: unknown;
  getMemory: (addr: number, len: number) => Uint8Array;
}

/** The program's data by the names it gave it, each with what memory holds there now. */
export function DataNames({ source, resolveLabel, program, getMemory }: DataNamesProps) {
  const names = useMemo(() => dataNames(source), [source]);
  const [found, setFound] = useState<{ program: unknown; at: Map<string, number | null> } | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all(
      names.map(async ({ name }) => [name, await resolveLabel(name).catch(() => null)] as const),
    ).then((entries) => {
      if (live) setFound({ program, at: new Map(entries) });
    });
    return () => {
      live = false;
    };
  }, [names, resolveLabel, program]);

  const at = found !== null && found.program === program ? found.at : null;
  const shown = names.flatMap((entry) => {
    const address = at?.get(entry.name);
    const text = address == null ? "" : readData(entry, address, getMemory);
    return text === "" ? [] : [{ entry, text }];
  });

  return (
    <section aria-label="your data, by name" className="tab-aside">
      <h3 className="mb-0.5 text-label font-semibold text-soft">Your data, by name</h3>
      {(names.length === 0 || (at && shown.length === 0)) && (
        <p className="text-soft">{names.length === 0 ? "None in this program." : "None to show."}</p>
      )}
      <dl>
        {shown.map(({ entry, text }) => (
          <div key={entry.name} className="break-words font-mono text-label leading-[23px]">
            <dt className="mr-2 inline font-semibold">{entry.name}</dt>
            <dd className={`inline ${entry.kind === "numbers" || entry.kind === "floats" ? "text-pen" : ""}`}>
              {text}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

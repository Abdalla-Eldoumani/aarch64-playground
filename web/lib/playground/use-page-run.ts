"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { PageRun, type RunHub } from "@/lib/playground/page-run";

/** The run of the program in `hub`, as the page counts it. The same object for as long as the page has it. */
export function usePageRun(hub: RunHub): PageRun {
  const [run] = useState(() => new PageRun(() => import("@/lib/playground/drawn-program")));
  useLayoutEffect(() => run.sync(hub));
  useEffect(() => () => run.dispose(), [run]);
  return run;
}

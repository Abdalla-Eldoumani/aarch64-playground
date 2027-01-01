"use client";

import { lazy } from "react";
import { fontsSettled } from "@/components/playground/fonts-settled";

/**
 * Monaco, the app's largest module, loaded only where an editable surface
 * renders, so the landing never downloads it. The sheet has a plain copy of the
 * text until it is there (Sheet.tsx), and mounts it in the browser only. Module
 * scope, because a lazy() call per render remounts the editor and loses the undo
 * history. It waits for the fonts: Monaco sets its column width from the font it
 * starts with.
 */
export const Editor = lazy(() =>
  Promise.all([import("@/components/playground/Editor"), fontsSettled()]).then(([m]) => ({ default: m.Editor })),
);

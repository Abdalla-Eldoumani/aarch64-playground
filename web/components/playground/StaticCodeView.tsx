"use client";

import { useRef } from "react";
import { PlainListing, type PlainListingProps } from "@/components/playground/PlainListing";

/** A program that is only read, or whose editor has not come yet. */
export function StaticCodeView(props: Omit<PlainListingProps, "keyLine" | "boxRef" | "isSelecting" | "children">) {
  const boxRef = useRef<HTMLDivElement>(null);
  return <PlainListing {...props} boxRef={boxRef} keyLine={() => props.currentLine ?? 1} />;
}

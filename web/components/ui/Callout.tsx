"use client";

import type { ReactNode } from "react";

export type CalloutType = "note" | "warning" | "pitfall" | "prereq";

export interface CalloutProps {
  type: CalloutType;
  children: ReactNode;
  /** Replaces the variant's opening word, for a box with its own job. */
  label?: string | false;
  className?: string;
}

const LABEL: Record<CalloutType, string> = {
  note: "Note",
  warning: "Careful",
  pitfall: "Careful",
  prereq: "Prerequisite",
};

/**
 * The aside the reference and the lessons share, opened by its own word in
 * bold; the two that warn have it in pencil. It renders React children only,
 * never an HTML string, so content cannot inject markup.
 */
export function Callout({ type, children, label, className = "" }: CalloutProps) {
  const warns = type === "warning" || type === "pitfall";
  return (
    <div className={`note ${className}`}>
      <b className={warns ? "text-pencil" : undefined}>{label || LABEL[type]}</b>
      {children}
    </div>
  );
}

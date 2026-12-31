"use client";

import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "paper" | "filled";

// The looks are in globals.css (.button), where a link that has to look like a
// button takes them too.
const VARIANTS: Record<ButtonVariant, string> = {
  primary: "button button-main",
  secondary: "button",
  ghost: "button button-quiet",
  paper: "button button-paper",
  filled: "button button-filled",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * `primary` (the default) is the one main button of a place, in the marker:
   * Run, Check. `secondary` is any other button on the desk, and `ghost` one in
   * a row of tools, with no box until the pointer is on it. On paper a button is
   * `paper`, or `filled` where one of several is the answer.
   */
  variant?: ButtonVariant;
}

/**
 * The base action button every screen draws from. Forwards all native button
 * attributes (onClick, disabled, aria-*, type), so callers treat it as a styled
 * `<button>`. Defaults `type` to "button" to avoid accidental form submits.
 */
export function Button({
  variant = "primary",
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  return <button type={type} className={`${VARIANTS[variant]} ${className}`} {...rest} />;
}

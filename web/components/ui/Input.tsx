"use client";

import type { InputHTMLAttributes } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /**
   * Set the value in the listing's face, for fields that carry data (hex,
   * register names, argv) so figures align. Defaults to false.
   */
  mono?: boolean;
}

/**
 * The base text input every form draws from. Forwards all native input
 * attributes (value, onChange, placeholder, aria-*, type), so callers treat it
 * as a styled `<input>`; `aria-invalid` turns its edge to pencil. Defaults
 * `type` to "text".
 */
export function Input({ mono = false, className = "", type = "text", ...rest }: InputProps) {
  return <input type={type} className={`field ${mono ? "field-code" : ""} ${className}`} {...rest} />;
}

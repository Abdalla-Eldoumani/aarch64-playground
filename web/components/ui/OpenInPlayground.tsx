"use client";

import Link from "next/link";

/**
 * The "Open in playground" hand-off, styled as a button on paper. `href` is a
 * `/playground#...` deep link the caller builds with buildShareHash.
 */
export function OpenInPlayground({
  href,
  className = "",
}: {
  href: string;
  className?: string;
}) {
  return (
    <Link href={href} className={`button button-paper whitespace-nowrap ${className}`}>
      Open in playground
    </Link>
  );
}

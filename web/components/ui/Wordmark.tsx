import Link from "next/link";

/** The site's name in the book face, and the way home. Its line is taller than
 *  its letters, so the outline drawn inside it clears their tails. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/"
      className={`-mx-1 inline-flex items-center whitespace-nowrap rounded-[4px] px-1 font-book text-wordmark leading-7 text-ink focus-visible:-outline-offset-2 [@media(pointer:coarse)]:min-h-[44px] ${className}`}
    >
      AArch64 Playground
      <span className="sr-only"> home</span>
    </Link>
  );
}

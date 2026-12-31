import Link from "next/link";

/** The site's name in the book face, and the way home. */
export function Wordmark({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/"
      className={`inline-flex items-center whitespace-nowrap rounded-[4px] font-book text-wordmark text-ink [@media(pointer:coarse)]:min-h-[44px] ${className}`}
    >
      AArch64 Playground
      <span className="sr-only"> home</span>
    </Link>
  );
}

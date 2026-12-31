import Link from "next/link";

interface NotFoundProps {
  title?: string;
  message?: string;
  returnHref?: string;
  returnLabel?: string;
}

/**
 * The hex address and the `b` line show the 404 as a branch to a target that
 * does not exist, in the assembly voice the rest of the site uses.
 */
export function NotFound({
  title = "Page not found",
  message = "the address you requested is not mapped",
  returnHref = "/playground",
  returnLabel = "return to playground",
}: NotFoundProps) {
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex flex-col items-center justify-center flex-1 min-h-0 gap-6 px-6 py-12 text-center"
      role="main"
    >
      <h1 className="font-book text-title">{title}</h1>

      <p className="max-w-md text-lead text-soft">{message}</p>

      <p className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-sunken)] px-4 py-3 font-mono text-xs text-[var(--text-secondary)]">
        b 0x404 · branch target does not exist
      </p>

      <Link
        href={returnHref}
        className="button button-main button-large"
      >
        {returnLabel}
      </Link>
    </main>
  );
}

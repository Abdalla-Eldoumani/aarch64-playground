import type { ThemeId } from "@/lib/theme/themes";

/**
 * A theme drawn as the sheet of paper it is: its colour and ruling, lines of a
 * program, the marker, and the path the pen draws beside them. Without `theme`
 * it is the page's own, which the pre-paint script set before hydration.
 */
export function SheetSample({ theme, className }: { theme?: ThemeId; className: string }) {
  return (
    <span
      aria-hidden="true"
      data-theme={theme}
      className={`sheet-sample ruled ${className}`}
    >
      <svg viewBox="0 0 44 52" className="block h-full w-full" preserveAspectRatio="none">
        <path d="M5 9h15v2H5zM5 16h11v2H5zM5 37h13v2H5z" className="fill-ink" />
        <path d="M0 20h44v8H0z" className="fill-hi" />
        <path
          d="M22.8 9.9 25 15l2.2-4.4 2.2 5.9 2.2-5.1 2.2 6.6 2.2 6.6"
          className="fill-none stroke-pen"
          strokeWidth={1.7}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

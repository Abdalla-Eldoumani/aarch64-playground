import type { ThemeId } from "@/lib/theme/themes";

/**
 * A theme drawn as the sheet of paper it is: its colour and ruling, lines of a
 * program, the marker, and the path the pen draws beside them. Without `theme`
 * it is the page's own, which the pre-paint script set before hydration.
 * `small` is the one on a button: half the size, so it is drawn with fewer and
 * heavier strokes, not shrunk.
 */
export function SheetSample({ theme, small = false }: { theme?: ThemeId; small?: boolean }) {
  return (
    <span
      aria-hidden="true"
      data-theme={theme}
      className={`sheet-sample ruled [--row:7px] ${small ? "h-[26px] w-[22px]" : "h-[52px] w-11"}`}
    >
      <svg viewBox={small ? "0 0 22 26" : "0 0 44 52"} className="block h-full w-full" focusable={false}>
        <path d={small ? "M5 4h9v2H5zM5 20h8v2H5z" : "M5 9h15v2H5zM5 16h11v2H5zM5 37h13v2H5z"} className="fill-ink" />
        <path d={small ? "M0 10h22v6H0z" : "M0 20h44v8H0z"} className="fill-hi" />
        <path
          d={
            small
              ? "m11.4 8 1.4 3.2 1.3-2.8 1.4 3.7 1.4-3.2 1.3 4.1 1.4 4.1"
              : "M22.8 9.9 25 15l2.2-4.4 2.2 5.9 2.2-5.1 2.2 6.6 2.2 6.6"
          }
          className="fill-none stroke-pen"
          strokeWidth={small ? 1.1 : 1.7}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

import type { ThemeId } from "@/lib/theme/themes";

/**
 * A theme drawn as the sheet of paper it is: its colour and ruling, lines of a
 * program, the marker, and the path the pen draws beside them. Without `theme`
 * it is the page's own, which the pre-paint script set before hydration.
 * `small` is the one on a button: half the size, so it is drawn with fewer and
 * heavier strokes, not shrunk. `large` is as wide as what holds it.
 */
export function SheetSample({ theme, small = false, large = false }: { theme?: ThemeId; small?: boolean; large?: boolean }) {
  if (large) {
    return (
      <span aria-hidden="true" data-theme={theme} className="sheet-sample ruled h-[84px] w-full max-w-[110px] [--row:12px] md:h-[104px]">
        <svg className="block h-[104px] w-full" focusable={false}>
          <path d="M0 36h110v13H0z" className="fill-hi" />
          <g className="fill-ink">
            <rect x="9" y="16" width="34%" height="3" />
            <rect x="9" y="29" width="26%" height="3" />
            <rect x="9" y="66" width="30%" height="3" />
          </g>
          <svg x="48%" y="8" width="46%" height="88" viewBox="0 0 24 30" className="fill-none stroke-pen">
            <path d="M3 4 6 11 9 5l3 8 3-7 3 9 3 9" strokeWidth={1.1} strokeLinejoin="round" strokeLinecap="round" />
          </svg>
        </svg>
      </span>
    );
  }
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
              : "m22.8 15.9 2.7 6.4 2.8-5.5 2.7 7.4 2.8-6.5 2.7 8.3 2.8 8.2"
          }
          className="fill-none stroke-pen"
          strokeWidth={small ? 1.1 : 1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

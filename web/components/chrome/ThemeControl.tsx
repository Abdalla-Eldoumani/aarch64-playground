"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { useTheme, type Theme } from "@/lib/hooks/use-theme";
import { THEMES } from "@/lib/theme/themes";
import { SheetSample } from "@/components/ui/SheetSample";

// The server cannot see the stored or OS theme, so its HTML checks no sheet
// and names no theme rather than a guess that the page's own colours may
// contradict until hydration.
function subscribe(): () => void {
  return () => {};
}
function hydratedOnClient(): boolean {
  return true;
}
function hydratedOnServer(): boolean {
  return false;
}

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

const sentence = (name: string) => name[0].toUpperCase() + name.slice(1);

/**
 * The themes as one radiogroup (WAI-ARIA radio pattern: one tab stop, every
 * arrow steps through the themes in order, wrapping, across rows too; Home
 * and End jump to the ends), two rows of small sheets. The frame around the
 * checked one is a shape, not only a colour.
 */
function ThemeRadios({
  theme,
  setTheme,
  hydrated,
  className,
  id,
  open,
  labelledBy,
}: {
  theme: Theme;
  setTheme: (next: Theme) => void;
  hydrated: boolean;
  className: string;
  id?: string;
  /** Set only for the site bar's picker, which opens and closes. */
  open?: boolean;
  /** Set only for the home page's large sheets, which stand under a heading. */
  labelledBy?: string;
}) {
  const at = THEMES.findIndex((t) => t.id === theme);
  // The site bar's picker gives the longest name its line, down to 375px. From a
  // tablet up it has the room to say which sheet each one is, too.
  const bar = open !== undefined;
  const large = labelledBy !== undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = THEMES.length - 1;
    const next =
      e.key in STEP
        ? (at + STEP[e.key] + THEMES.length) % THEMES.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? last
            : -1;
    if (next < 0) return;
    e.preventDefault();
    setTheme(THEMES[next].id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div
      id={id}
      role="radiogroup"
      aria-label={large ? undefined : "theme"}
      aria-labelledby={labelledBy}
      data-open={open}
      inert={open === false}
      onKeyDown={onKeyDown}
      className={`grid ${bar ? "grid-cols-[repeat(5,auto)] gap-0.5 md:gap-1" : large ? "grid-cols-5 min-[1101px]:grid-cols-10" : "grid-cols-5 gap-1"} ${className}`}
    >
      {/* Closed, there is nothing to draw: ten sheets on every page of the
          site, for the few times the picker opens. */}
      {open === false
        ? null
        : THEMES.map(({ id: themeId, name, sheet }, index) => {
            const checked = hydrated && themeId === theme;
            return (
              <button
                key={themeId}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-label={name}
                // Before hydration nothing is checked, so the first sheet holds
                // the group's one tab stop.
                tabIndex={checked || (!hydrated && index === 0) ? 0 : -1}
                onClick={() => setTheme(themeId)}
                // A border, so the outline stays free for keyboard focus.
                className={`flex flex-col rounded-[8px] border-2 text-ink hover:bg-hover ${large ? "min-w-0 items-start p-1 text-left max-[359px]:px-0.5 md:px-2.5 md:py-2" : "px-0.5 py-[5px]"} ${large ? "" : bar ? "items-start text-left md:whitespace-nowrap md:px-2.5 md:py-2" : "items-center text-center"} ${
                  checked ? "border-ink bg-hover forced-colors:border-[Highlight]" : "border-transparent forced-colors:border-[Canvas]"
                }`}
              >
                <SheetSample theme={themeId} large={large} />
                <span className={`mt-2 font-semibold leading-[1.3] ${large ? "text-button max-[359px]:text-value" : bar ? "text-button" : "text-value"}`}>{sentence(name)}</span>
                {bar || large ? <span className="hidden text-value leading-[1.3] text-soft md:block">{sheet}</span> : null}
              </button>
            );
          })}
    </div>
  );
}

/**
 * Drives the shared useTheme hook, so there is no second theme store.
 * `comfortable` (the phone menus) shows the ten sheets where it stands, and
 * so does `papers` (the home page), larger.
 * `compact` (the site bar) is one button showing the page's theme that opens
 * them over the page, so nothing in the bar moves. Choosing keeps them open,
 * so a reader can try several.
 */
export function ThemeControl({
  size = "compact",
  className = "",
  labelledBy,
}: {
  size?: "compact" | "comfortable" | "papers";
  className?: string;
  /** With `papers`: the id of the heading over them. */
  labelledBy?: string;
}) {
  const [theme, , setTheme] = useTheme();
  const hydrated = useSyncExternalStore(subscribe, hydratedOnClient, hydratedOnServer);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pickerId = useId();

  // Opening hands focus to the checked sheet, so arrows work at once; a press
  // anywhere else closes the picker.
  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  if (size !== "compact") {
    const isLarge = size === "papers";
    return (
      <ThemeRadios
        theme={theme}
        setTheme={setTheme}
        hydrated={hydrated}
        className={isLarge ? "-mx-1.5 md:-mx-2.5" : className}
        labelledBy={isLarge ? labelledBy : undefined}
      />
    );
  }

  const name = THEMES.find((t) => t.id === theme)?.name ?? "";
  return (
    <div
      ref={rootRef}
      // On a phone the picker is as wide as the page, so it hangs from the bar
      // (which is relative) and not from this button.
      className={`inline-flex md:relative ${className}`}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        setOpen(false);
        buttonRef.current?.focus();
      }}
      // Tab past either end closes the picker. A null target is a press, which
      // the pointer listener handles; Safari does not focus a pressed button.
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (open && to && !rootRef.current?.contains(to)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={pickerId}
        aria-label={hydrated ? `theme: ${name}` : "theme"}
        onClick={() => setOpen((o) => !o)}
        className="btn btn-quiet min-h-[36px] px-2.5 max-md:focus-visible:-outline-offset-2 md:pl-2"
      >
        <SheetSample small />
        {/* The server cannot know the name, so its place is held. A phone has
            the sheet alone, and so has a tablet on its end, whose bar has no
            room for the longest name. */}
        <span className="hidden min-w-8 whitespace-nowrap text-left font-semibold min-[860px]:inline">{hydrated ? sentence(name) : ""}</span>
      </button>
      <ThemeRadios
        id={pickerId}
        theme={theme}
        setTheme={setTheme}
        hydrated={hydrated}
        open={open}
        className={`menu absolute inset-x-2 top-[calc(50px+var(--safe-top))] z-40 p-2 md:absolute md:left-auto md:right-0 md:top-[calc(100%+7px)] md:w-[560px] md:p-2.5 ${open ? "" : "hidden"}`}
      />
    </div>
  );
}

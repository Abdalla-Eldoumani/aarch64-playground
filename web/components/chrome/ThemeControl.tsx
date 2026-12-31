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
const COLUMNS = 5;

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
}: {
  theme: Theme;
  setTheme: (next: Theme) => void;
  hydrated: boolean;
  className: string;
  id?: string;
  /** Set only for the site bar's picker, which opens and closes. */
  open?: boolean;
}) {
  const at = THEMES.findIndex((t) => t.id === theme);
  // The site bar's picker has the room to say which sheet each one is.
  const wide = open !== undefined;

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
      aria-label="theme"
      data-open={open}
      inert={open === false}
      onKeyDown={onKeyDown}
      style={{ gridTemplateColumns: `repeat(${COLUMNS}, ${wide ? "auto" : "minmax(0, 1fr)"})` }}
      className={`grid gap-1 ${className}`}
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
                className={`flex flex-col rounded-[8px] text-ink hover:bg-hover ${wide ? "items-start whitespace-nowrap px-3 py-2.5 text-left" : "items-center px-1 py-[7px] text-center"} ${
                  checked ? "bg-hover outline outline-2 -outline-offset-2 outline-ink" : ""
                }`}
              >
                <SheetSample theme={themeId} className="h-[52px] w-11 [--row:7px]" />
                <span className={`mt-2 font-semibold ${wide ? "text-button" : "text-value"}`}>{sentence(name)}</span>
                {wide ? <span className="text-value text-soft">{sheet}</span> : null}
              </button>
            );
          })}
    </div>
  );
}

/**
 * Drives the shared useTheme hook, so there is no second theme store.
 * `comfortable` (the phone menus) shows the ten sheets where it stands.
 * `compact` (the site bar) is one button showing the page's theme that opens
 * them over the page, so nothing in the bar moves. Choosing keeps them open,
 * so a reader can try several.
 */
export function ThemeControl({
  size = "compact",
  className = "",
}: {
  size?: "compact" | "comfortable";
  className?: string;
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

  if (size === "comfortable") {
    return <ThemeRadios theme={theme} setTheme={setTheme} hydrated={hydrated} className={className} />;
  }

  const name = THEMES.find((t) => t.id === theme)?.name ?? "";
  return (
    <div
      ref={rootRef}
      className={`relative inline-flex ${className}`}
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
        className="button button-quiet pl-2 pr-2.5"
      >
        <SheetSample className="h-[26px] w-[22px] [--row:4px]" />
        {/* The server cannot know the name, so its place is held. */}
        <span className="min-w-[2.5rem] text-left font-semibold">{hydrated ? sentence(name) : ""}</span>
      </button>
      <ThemeRadios
        id={pickerId}
        theme={theme}
        setTheme={setTheme}
        hydrated={hydrated}
        open={open}
        className={`menu absolute right-0 top-[calc(100%+7px)] z-40 w-[560px] p-2.5 ${open ? "" : "hidden"}`}
      />
    </div>
  );
}

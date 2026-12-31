"use client";

import { useState, type ComponentProps } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { REPO_URL, NAV_ROUTES, isActiveRoute } from "@/lib/content/site";
import { formatStarCount } from "@/lib/content/github";
import { Wordmark } from "@/components/ui/Wordmark";
import { GitHubIcon } from "@/components/chrome/SiteIcons";
import { ThemeControl } from "@/components/chrome/ThemeControl";
import { MobileNavDrawer } from "@/components/chrome/MobileNavDrawer";

/**
 * In the App Router `prefetch={false}` also stops hover prefetch, so the link
 * returns to the default on hover or focus. The landing's first load skips
 * four route payloads, and a link a reader aims at still arrives warm.
 */
function HoverPrefetchLink({
  href,
  children,
  ...rest
}: ComponentProps<typeof Link>) {
  const [warm, setWarm] = useState(false);
  return (
    <Link
      href={href}
      prefetch={warm ? null : false}
      onMouseEnter={() => setWarm(true)}
      onFocus={() => setWarm(true)}
      {...rest}
    >
      {children}
    </Link>
  );
}

/**
 * One bar for every page, on the desk. The playground's (`slim`) leaves out the
 * link to the playground. `stars` is optional because only server-rendered
 * mounts know it; null shows the link without a number, the same as a failed
 * lookup.
 */
export function SiteNav({
  variant,
  stars = null,
}: {
  variant: "full" | "slim";
  stars?: number | null;
}) {
  const pathname = usePathname();
  const full = variant === "full";
  const starCount = stars === null ? null : formatStarCount(stars);

  return (
    <nav
      aria-label="primary"
      // Opaque: nothing scrolls under this bar, and a blur behind it held up
      // the first frame of every reading page on a computer without a graphics
      // card. The top padding is the notch's safe area, so no py-* belongs on
      // this bar. The height adds that inset back, so the row under it keeps
      // its full height and the menu toggle lines up with the menu's close
      // button. Above the page, so the theme picker opens over a sheet.
      className="relative z-30 h-[calc(50px+var(--safe-top))] w-full bg-desk pt-[var(--safe-top)] md:h-[calc(52px+var(--safe-top))]"
    >
      <div className="flex h-full w-full items-center gap-0.5 pl-[max(14px,var(--safe-left))] pr-[max(6px,var(--safe-right))] md:pl-5 md:pr-3.5">
        <Wordmark className="mr-auto md:mr-3 lg:mr-[22px]" />

        <ul className="mr-auto hidden items-center gap-0.5 self-stretch md:flex">
          {NAV_ROUTES.map((route) => {
            const active = isActiveRoute(pathname, route.href);
            return (
              <li key={route.href} className="flex self-stretch">
                <HoverPrefetchLink
                  href={route.href}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex items-center px-[13px] text-body font-semibold text-ink hover:bg-desk-hover ${active ? "here" : ""}`}
                >
                  {route.label}
                </HoverPrefetchLink>
              </li>
            );
          })}
        </ul>

        <div className="flex items-center gap-0.5">
          {full ? (
            <Link href="/playground" className="button button-quiet hidden lg:inline-flex">
              Open playground
            </Link>
          ) : null}

          {/* The count rides inside the same anchor, so there is one target.
              What shows is aria-hidden because the label already reads it,
              spelled out and pluralized. */}
          <a
            href={REPO_URL}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={
              stars === null
                ? "source on github"
                : `source on github, ${stars} ${stars === 1 ? "star" : "stars"}`
            }
            className="button button-quiet hidden px-2.5 md:inline-flex"
          >
            <GitHubIcon className="h-[17px] w-[17px]" />
            <span aria-hidden="true" className="hidden lg:inline">
              GitHub
            </span>
            {starCount === null ? null : (
              <span aria-hidden="true" className="text-label tabular-nums text-soft">
                {starCount}
              </span>
            )}
          </a>

          {/* The bar's copy yields under md, exactly where MobileNavDrawer
              (its root is md:hidden) starts carrying the comfortable one, so
              one theme control is reachable at every width and never two. */}
          <div className="hidden md:flex">
            <ThemeControl size="compact" />
          </div>

          <MobileNavDrawer stars={stars} />
        </div>
      </div>
    </nav>
  );
}

import Link from "next/link";
import {
  NAV_ROUTES,
  REPO_URL,
  LICENSE_URL,
  LICENSE_LABEL,
  CREDIBILITY,
} from "@/lib/content/site";
import { SaveOffline } from "@/components/chrome/SaveOffline";

const LINK_CLASS = "flex min-h-[32px] items-center text-body font-semibold underline-offset-4 hover:underline [@media(pointer:coarse)]:min-h-[44px]";

/**
 * The one footer on every page, the landing included, under the dashed line a
 * sheet tears off at. It carries the project's facts, so no page needs a second
 * band above it. A server component, so the only client JS it ships is the
 * save-for-offline control. The author's name lives only in LICENSE, never here.
 */
export function SiteFooter() {
  return (
    <footer className="mx-auto mt-[72px] grid w-full max-w-[1440px] grid-cols-2 gap-4 border-t-2 border-dashed border-edge px-[18px] pb-14 pt-[22px] text-body leading-[1.6] md:px-[52px] min-[861px]:grid-cols-[minmax(0,1fr)_auto_auto] min-[861px]:gap-x-16 min-[861px]:gap-y-5 md:pb-10 md:pt-[26px]">
      <div className="col-span-2 flex max-w-[44em] flex-col gap-1.5 min-[861px]:col-span-1">
        <p>
          <span>{CREDIBILITY.tagline}</span> <span>{CREDIBILITY.disclaimer}</span>
        </p>
        <p>
          The emulator is <span>{CREDIBILITY.engineNote}</span>. <span>{CREDIBILITY.courseContext}</span>
        </p>
        <p>
          <span>{CREDIBILITY.openSource}</span> <span>{CREDIBILITY.privacyNote}</span>
        </p>
      </div>

      <nav aria-label="footer">
        {/* The footer routes are the fallback path, never the intended one:
            nobody needs them warm, and four route prefetches fired from the
            bottom of the landing race the hero for the same connection. */}
        {NAV_ROUTES.map((route) => (
          <Link key={route.href} href={route.href} prefetch={false} className={LINK_CLASS}>
            {route.label}
          </Link>
        ))}
      </nav>

      <div>
        <a href={REPO_URL} target="_blank" rel="noreferrer noopener" className={LINK_CLASS}>
          Repository
        </a>
        <a
          href={LICENSE_URL}
          target="_blank"
          rel="noreferrer noopener"
          aria-label="AGPL-3.0 license"
          className={LINK_CLASS}
        >
          {LICENSE_LABEL}
        </a>
        {/* The one place a tablet or desktop reader finds it: the phone
            menu and the iPhone install tip carry it too. */}
        <SaveOffline keepsRoom />
      </div>
    </footer>
  );
}

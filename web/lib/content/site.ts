// Single source of truth for the site's routes and canonical URLs. The nav, the
// footer, the sitemap, and the robots entry all read from here, so the route list
// and the deployed/repository URLs never drift apart across those surfaces.

export const SITE_URL = "https://aarch64-playground.com";
export const REPO_URL = "https://github.com/Abdalla-Eldoumani/aarch64-playground";

/** The name every title, share card, structured-data entry, and the app manifest print. */
export const SITE_NAME = "AArch64 Playground";

// The home page's search result. The root layout falls back to the same
// pair, so a page without its own copy still reads as the home page.
export const HOME_TITLE = "ARMv8 assembly emulator and debugger";
export const HOME_DESCRIPTION =
  "Write, run, and step through ARMv8 assembly in your browser while the registers, stack, and memory update. A free study tool for CPSC 355.";

// The preview image messaging apps show. Open Graph and Twitter cards do not deep-merge
// across route segments, so every restated card pulls this one image; the url
// stays relative and resolves through metadataBase to the production origin.
export const SHARE_CARD_IMAGE = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "AArch64 Playground, an ARMv8 emulator and debugger in the browser, beside a register file with one register just changed",
} as const;

// The facts the footer states, kept here so the copy has one source. The
// license link is derived from REPO_URL so the repository address has one
// source too.
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
export const LICENSE_LABEL = "AGPL-3.0";

export const CREDIBILITY = {
  tagline:
    "A browser-based AArch64 emulator and visual debugger for studying assembly.",
  courseContext: "A study aid for the CPSC 355 assembly course.",
  disclaimer:
    "Built for CPSC 355. Not officially affiliated with the University of Calgary.",
  openSource: "Open source, free to use and study.",
  engineNote: "a hand-written Rust interpreter compiled to WebAssembly",
  // The host's analytics are cookieless aggregate counts; everything a
  // student writes stays in their browser.
  privacyNote:
    "No accounts. Visits are counted without cookies, and your programs stay in your browser.",
} as const;

export interface NavRoute {
  label: string;
  href: string;
}

// Display labels are capitalized; hrefs stay lowercase. Order is the nav order.
export const NAV_ROUTES: NavRoute[] = [
  { label: "Playground", href: "/playground" },
  { label: "Learn", href: "/learn" },
  { label: "Practice", href: "/practice" },
  { label: "Reference", href: "/reference" },
];

// The active-route rule, shared by the inline nav and the mobile drawer so the
// two can never disagree: an exact match for the path, or (for non-root routes)
// any path nested beneath it, so /learn stays marked while on /learn/loops.
export function isActiveRoute(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

// The fragment /reference gives an instruction's entry: lower case with dots
// as dashes, so b.cond is #b-cond. The entry's id, the fragment it writes, and
// every link into it go through this one rule.
export function referenceId(mnemonic: string): string {
  return mnemonic.toLowerCase().replace(/\./g, "-");
}

// The fragment /reference gives a pitfall card; following it opens the
// pitfalls tab at that card.
export function pitfallFragment(slug: string): string {
  return `pitfall-${slug}`;
}

// The fragment /reference gives a section of the calling-convention guide;
// following it opens that tab at the section.
export function callingConventionFragment(section: string): string {
  return `calling-convention-${section}`;
}

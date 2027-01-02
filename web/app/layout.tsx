import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ToastHost } from "@/components/ui/Toast";
import { OfflineBadge } from "@/components/chrome/OfflineBadge";
import { RegisterSW } from "@/components/chrome/RegisterSW";
import { SiteAnalytics } from "@/components/chrome/SiteAnalytics";
import { HOME_DESCRIPTION, HOME_TITLE, SITE_NAME, SITE_URL } from "@/lib/content/site";
import { composeTitle, pageMetadata } from "@/lib/content/seo";
import { EARLY_PRESS_SCRIPT } from "@/lib/playground/early-press";
import { PRE_PAINT_SCRIPT } from "@/lib/theme/pre-paint";
import { THEME_TOKENS } from "@/lib/theme/tokens";

// Each face is bound to a CSS variable; the Tailwind config names the families
// after them. The files live in app/fonts, each with its OFL licence, so a
// build needs no font download. They are Latin subsets under names of their
// own, which the licence asks of a modified font. A character outside the
// subset (a student's program might print one) takes the fallback face.
const fontBook = localFont({
  src: "./fonts/book-latin-500.woff2",
  weight: "500",
  display: "swap",
  adjustFontFallback: "Times New Roman",
  variable: "--font-book",
});
const fontListing = localFont({
  src: [
    { path: "./fonts/listing-latin-400.woff2", weight: "400" },
    { path: "./fonts/listing-latin-600.woff2", weight: "600" },
  ],
  display: "swap",
  variable: "--font-listing",
});
const fontPen = localFont({
  src: "./fonts/pen-latin-400.woff2",
  weight: "400",
  display: "swap",
  variable: "--font-pen",
});
const fontControls = localFont({
  src: "./fonts/controls-latin.woff2",
  weight: "200 800",
  display: "swap",
  variable: "--font-controls",
});

// The home page's card and canonical, as the fallback for any page that
// states none. Relative urls resolve against metadataBase, so the https
// origin is written once. Structured data lives on the pages it describes.
export const metadata: Metadata = {
  ...pageMetadata({ title: HOME_TITLE, description: HOME_DESCRIPTION, path: "/" }),
  metadataBase: new URL(SITE_URL),
  title: {
    default: composeTitle(HOME_TITLE),
    template: `%s · ${SITE_NAME}`,
  },
  // iOS before 16.4 ignores the web manifest and reads a home-screen app's
  // name and standalone launch from these tags.
  appleWebApp: { capable: true, title: SITE_NAME },
};

export const viewport: Viewport = {
  // `viewport-fit=cover` lets the safe-area CSS vars we read in globals.css
  // receive real values on notched devices; without it they're 0.
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // A soft keyboard shrinks the layout, not just the visible part, so the
  // playground's bottom bars sit above it instead of behind it on Android.
  interactiveWidget: "resizes-content",
  // One entry per OS preference, for a browser that runs no script. The
  // pre-paint script puts the chosen theme's colour in front of both.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_TOKENS.light.desk },
    { media: "(prefers-color-scheme: dark)", color: THEME_TOKENS.dark.desk },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const fontClasses = [fontBook, fontListing, fontPen, fontControls].map((font) => font.variable).join(" ");
  return (
    // suppressHydrationWarning covers exactly one attribute mismatch: the
    // pre-paint script below writes data-theme before React hydrates, so the
    // attribute differs from the server markup by design. The suppression
    // scopes to this element only.
    <html lang="en" className={fontClasses} suppressHydrationWarning>
      <head>
        {/* Runs before first paint so a saved theme never flashes another on
            load; with nothing saved, the OS decides. A fixed script built
            from the theme list, with no user input, which the CSP allows. */}
        <script dangerouslySetInnerHTML={{ __html: PRE_PAINT_SCRIPT }} />
        {/* Keeps the presses made before React answers, for the program they
            were made in to act on (lib/playground/early-press). */}
        <script dangerouslySetInnerHTML={{ __html: EARLY_PRESS_SCRIPT }} />
      </head>
      <body className="flex min-h-dvh flex-col font-controls text-body">
        {/* First focusable element in the document: a keyboard visitor reaches
            the page's own content in one tab instead of walking the nav on
            every route. Every route renders exactly one <main id="main">. */}
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <RegisterSW />
        <OfflineBadge />
        <ToastHost>{children}</ToastHost>
        <SiteAnalytics />
      </body>
    </html>
  );
}

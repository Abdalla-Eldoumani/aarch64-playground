import type { Metadata } from "next";
import { pageMetadata } from "@/lib/content/seo";

// The service worker answers with this page when a page that is not saved on
// the device is opened offline, under that page's own address. It is never
// linked and has no place in the index.
export const metadata: Metadata = {
  ...pageMetadata({
    title: "Not saved on this device",
    description: "This page is not saved for offline use. The playground is.",
  }),
  robots: { index: false },
};

export default function OfflinePage() {
  return (
    <section className="sheet page">
      <h1 className="mb-1.5 font-book text-title">
        Not saved on this device
      </h1>
      <p className="max-w-3xl text-lead text-soft">
        You are offline, and this page has not been saved here. The playground has, so you can keep
        writing and running programs.
      </p>
      <p className="mt-3 max-w-3xl font-book text-prose">
        When you are back online, choose Save every page for offline in the menu or at the foot of
        any page to keep the lessons, practice and the reference too.
      </p>
      {/* A plain link on purpose: offline, the router's data fetch would fail
          and fall back to a full load anyway, which the worker answers. */}
      <a
        href="/playground"
        className="button button-main button-large mt-8"
      >
        Open the playground
      </a>
    </section>
  );
}

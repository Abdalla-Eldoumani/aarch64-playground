import type { Metadata } from "next";
import { Hero } from "@/components/landing/Hero";
import { RoutesRegisterFile } from "@/components/diagrams/RoutesRegisterFile";
import { FeatureCatalog } from "@/components/landing/FeatureCatalog";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import { runPicture } from "@/lib/content/run-pictures";
import { HOME_DESCRIPTION, HOME_TITLE } from "@/lib/content/site";
import { jsonLdGraph, pageMetadata, toJsonLd, websiteNode } from "@/lib/content/seo";
import { PICTURE_STYLE } from "@/lib/run-drawing/svg";

export const metadata: Metadata = {
  ...pageMetadata({ title: HOME_TITLE, description: HOME_DESCRIPTION, path: "/" }),
  // Search Console URL-prefix verification, which reads only the home page;
  // the domain property is verified via DNS separately, so this tag is a
  // second anchor, not the primary.
  verification: { google: "RJmIR859S00gRMvoEXI-3lhiav4ygzIp6oUW6lP54j4" },
};

// Each section sets its own width and spacing, so the page only orders them.
// It ends at the catalog because the footer already carries the project facts.
// A server component, so only the hero's client island, HeroDemo, ships JS.
export default async function LandingPage() {
  return (
    <>
      <style href="run-pictures" precedence="default">{PICTURE_STYLE}</style>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLd(jsonLdGraph(websiteNode(HOME_DESCRIPTION))) }}
      />
      <Hero picture={await runPicture(HERO_PROGRAM)} />
      <RoutesRegisterFile />
      <FeatureCatalog />
    </>
  );
}

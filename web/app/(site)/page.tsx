import type { Metadata } from "next";
import { Hero } from "@/components/landing/Hero";
import { FeatureCatalog } from "@/components/landing/FeatureCatalog";
import { PickYourPaper } from "@/components/landing/PickYourPaper";
import { WhereToGo } from "@/components/landing/WhereToGo";
import { HERO_NOTE, HERO_PROGRAM } from "@/lib/content/landing-content";
import { loadLessonIndex } from "@/lib/content/lessons";
import { runPicture } from "@/lib/content/run-pictures";
import { HOME_DESCRIPTION, HOME_TITLE } from "@/lib/content/site";
import { jsonLdGraph, pageMetadata, toJsonLd, websiteNode } from "@/lib/content/seo";
import { NOTE_STYLE, PICTURE_STYLE } from "@/lib/run-drawing/svg";

export const metadata: Metadata = {
  ...pageMetadata({ title: HOME_TITLE, description: HOME_DESCRIPTION, path: "/" }),
  // Search Console URL-prefix verification, which reads only the home page;
  // the domain property is verified via DNS separately, so this tag is a
  // second anchor, not the primary.
  verification: { google: "RJmIR859S00gRMvoEXI-3lhiav4ygzIp6oUW6lP54j4" },
};

// Each section sets its own width and spacing, so the page only orders them.
// It ends at the catalog because the footer already carries the project facts.
// A server component, so only the demo and the theme picker ship script.
export default async function LandingPage() {
  return (
    <>
      <style href="run-pictures" precedence="default">{PICTURE_STYLE + NOTE_STYLE}</style>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLd(jsonLdGraph(websiteNode(HOME_DESCRIPTION))) }}
      />
      <Hero picture={await runPicture(HERO_PROGRAM, { note: HERO_NOTE })} firstLesson={loadLessonIndex()[0]?.slug} />
      <WhereToGo />
      {/* Two screens down, so not laid out until it is nearly in sight: a phone's first paint is
          quicker for it. Guessed too tall, never too short, or End would stop short of the bottom. */}
      <div style={{ contentVisibility: "auto", containIntrinsicSize: "auto 1400px" }}>
        <PickYourPaper />
        <FeatureCatalog />
      </div>
    </>
  );
}

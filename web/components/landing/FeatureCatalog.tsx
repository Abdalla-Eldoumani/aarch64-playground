import { FEATURES } from "@/lib/content/landing-content";

/** What the site does, one entry of FEATURES each; none of them is a control. */
export function FeatureCatalog() {
  return (
    <section aria-labelledby="features-heading" className="mx-auto max-w-[1440px] px-[18px] pt-10 md:px-[52px] md:pt-[60px]">
      <h2 id="features-heading" className="font-book text-section">
        What it does
      </h2>
      <ul className="mt-3.5">
        {FEATURES.map((feature) => (
          <li
            key={feature.title}
            data-testid="feature-card"
            className="grid gap-x-9 gap-y-1 border-t border-edge py-3 md:grid-cols-[300px_minmax(0,1fr)]"
          >
            <h3 className="text-fact font-semibold">{feature.title}</h3>
            <p className="max-w-[46em] text-pretty text-fact text-soft">{feature.description}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

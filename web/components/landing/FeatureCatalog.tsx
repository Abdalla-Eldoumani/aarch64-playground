import { FEATURES } from "@/lib/content/landing-content";

/** What the site does, one entry of FEATURES each; none of them is a control. */
export function FeatureCatalog() {
  return (
    <section aria-labelledby="features-heading" className="mx-auto w-full max-w-5xl px-6 py-8">
      <h2 id="features-heading" className="mb-4 font-book text-section">
        What it does
      </h2>
      <ul className="grid gap-x-12 gap-y-5 lg:grid-cols-2">
        {FEATURES.map((feature) => (
          <li key={feature.title} data-testid="feature-card">
            <h3 className="text-said font-semibold">{feature.title}</h3>
            <p className="text-body text-soft">{feature.description}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

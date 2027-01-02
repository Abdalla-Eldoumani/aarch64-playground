import { ThemeControl } from "@/components/chrome/ThemeControl";

/** The ten sheets, which change the site as they are pressed. */
export function PickYourPaper() {
  return (
    <section aria-labelledby="papers-heading" className="mx-auto max-w-[1440px] px-[18px] pt-10 md:px-[52px] md:pt-[60px]">
      <h2 id="papers-heading" className="mb-1.5 font-book text-section">
        Pick your paper
      </h2>
      <p className="mb-5 max-w-[44em] text-note leading-[25px] text-soft">
        Ten themes, each on its own sheet. The marker, the pen, and the ruling change with it.
      </p>
      <ThemeControl size="papers" labelledBy="papers-heading" />
    </section>
  );
}

import type { JSX } from "react";

/**
 * A page's contents as fragment links: folded above the page under lg, where
 * open contents would fill a phone's first screen, and a sticky rail beside
 * it from lg up. Both copies render and CSS shows one, so neither layout
 * shifts when the script runs.
 */

export interface PageSection {
  /** The id of the element each link jumps to. */
  id: string;
  label: string;
  /** Shown before the label, as the printer numbers lines, e.g. "01". */
  number: string;
  /** 3 indents the link under the depth-2 entry above it. */
  depth?: 2 | 3;
}

const LINK_CLASS = "touch-target flex items-center rounded-[5px] py-[5px] pl-2.5 pr-2 text-body text-soft hover:bg-hover hover:text-ink";
const TITLE_CLASS = "text-button font-semibold text-soft";

export function OnThisPage({
  sections,
  className = "",
}: {
  sections: PageSection[];
  className?: string;
}): JSX.Element {
  const links = sections.map((section) => (
    <li key={section.id}>
      <a href={`#${section.id}`} className={section.depth === 3 ? `${LINK_CLASS} pl-6` : LINK_CLASS}>
        <span className="mr-2 font-listing text-number text-print">
          {section.number}
        </span>
        {section.label}
      </a>
    </li>
  ));

  return (
    <nav aria-label="On this page" className={`lg:sticky lg:top-24 lg:h-fit ${className}`}>
      <details className="border-y border-line lg:hidden">
        <summary className={`cursor-pointer select-none py-2 ${TITLE_CLASS} [@media(pointer:coarse)]:leading-[28px]`}>
          On this page
        </summary>
        <ul className="-ml-2.5 flex flex-col pb-2">{links}</ul>
      </details>
      {/* The rail scrolls on its own when it is taller than a short
          laptop's window, so its last links never sit out of reach; the
          padding keeps the focus outline inside the scroll box. */}
      <div className="hidden lg:block lg:max-h-[calc(100vh-7rem)] lg:-ml-3.5 lg:overflow-y-auto lg:py-1 lg:pl-3.5 lg:pr-1">
        <p className={`mb-1 ${TITLE_CLASS}`}>On this page</p>
        <ul className="-ml-2.5 flex flex-col">{links}</ul>
      </div>
    </nav>
  );
}

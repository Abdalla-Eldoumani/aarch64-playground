/** Imported by a suite that reads the page right after a press: with reduced
 *  motion the sheet is at its step at once, and no pen draws the way there. */
const real = window.matchMedia;
window.matchMedia = (query) => ({ ...real(query), matches: query.includes("prefers-reduced-motion") });
export {};

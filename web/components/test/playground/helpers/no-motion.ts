/** Imported by a suite that reads the page right after a press: with reduced
 *  motion the sheet is at its step at once, and no pen draws the way there. */
const { matchMedia } = window;
window.matchMedia = (query) => ({ ...matchMedia(query), matches: query.includes("prefers-reduced-motion") });

// Next runs this file before the page starts. It has nothing to export, and TypeScript wants a module.
export {};

// webpack's name for the function behind every import() that fetches a file. Its errors name the file as `request`.
declare let __webpack_chunk_load__: (chunk: string) => Promise<unknown>;

// shortcut: a page left for one that takes longer than these to answer still shows the error page; revisit if a visitor meets one
const PAUSES_MS = [1_000, 3_000, 6_000];

const load = __webpack_chunk_load__;

/** Asks again for a part of the page that did not come, and lets the import
 *  fail only after the last try. A page stays on the screen until the next one
 *  answers, but as soon as it is left Safari and Firefox call off what it
 *  still loads, and Safari refuses it anything new: it turned into the error
 *  page for as long as the next one took. */
__webpack_chunk_load__ = async (chunk) => {
  for (const pause of PAUSES_MS) {
    try {
      return await load(chunk);
    } catch (error) {
      const answer = await fetch((error as { request: string }).request, { method: "HEAD" }).catch(() => null);
      // Gone, as a file of an older version of the site is: only a reload helps, and the error page offers it.
      if (answer?.status === 404) throw error;
      await new Promise((again) => setTimeout(again, pause));
    }
  }
  return load(chunk);
};

// Next runs this file before the page starts. It has nothing to export, and TypeScript wants a module.
export {};

// webpack's name for the function behind every import() that fetches a file. Its errors name the file as `request`.
declare let __webpack_chunk_load__: (chunk: string) => Promise<unknown>;

// shortcut: a page left for one that takes longer than these to answer still shows the error page; revisit if a visitor meets one
const PAUSES_MS = [1_000, 3_000, 6_000];

/** Asks again for a file of the page that did not come, and fails only after
 *  the last try. A page stays on the screen until the next one answers, but as
 *  soon as it is left Safari and Firefox call off what it still loads, and
 *  Safari refuses it anything new: it turned into the error page for as long
 *  as the next one took. */
async function untilItComes(ask: () => Promise<unknown>) {
  for (const pause of PAUSES_MS) {
    try {
      return await ask();
    } catch (error) {
      const answer = await fetch((error as { request: string }).request, { method: "HEAD" }).catch(() => null);
      // Gone, as a file of an older version of the site is: only a reload helps, and the error page offers it.
      if (answer?.status === 404) throw error;
      await new Promise((again) => setTimeout(again, pause));
    }
  }
  return ask();
}

const load = __webpack_chunk_load__;
__webpack_chunk_load__ = (chunk) => untilItComes(() => load(chunk));

// React puts the style sheets of such a part in the page, and when one does not come this event is all that says so:
// the editor stayed without its styles until a reload.
addEventListener("unhandledrejection", (event) => {
  const target: unknown = event.reason?.target;
  if (!(target instanceof HTMLLinkElement)) return;
  event.preventDefault();
  let sheet = target;
  void untilItComes(
    () =>
      new Promise((come, fail) => {
        const next = sheet.cloneNode() as HTMLLinkElement;
        next.onload = come;
        next.onerror = () => fail(Object.assign(new Error(`${next.href} did not load`), { request: next.href }));
        sheet.replaceWith(next);
        sheet = next;
      }),
  );
});

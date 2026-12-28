// shortcut: a page left for one that takes longer than these to answer still shows the error page; revisit if a visitor meets one
const PAUSES_MS = [1_000, 3_000, 6_000];

/** Asks again for a file of the site that did not come, and fails only after
 *  the last try. A page stays on the screen until the next one answers, but as
 *  soon as it is left Safari and Firefox call off what it still loads, and
 *  Safari refuses it anything new: it turned into an error for as long as the
 *  next one took. The error names the file as its `request`, as webpack's do,
 *  or has an empty one when nobody knows the address; an error with none is no
 *  lost file, and fails at once. */
export async function untilItComes<T>(ask: () => Promise<T>): Promise<T> {
  for (const pause of PAUSES_MS) {
    try {
      return await ask();
    } catch (error) {
      const { request } = error as { request?: string };
      if (request === undefined) throw error;
      const answer = request && (await fetch(request, { method: "HEAD" }).catch(() => null));
      // Gone, as a file of an older version of the site is: only a reload helps, and the error offers it.
      if (answer && answer.status === 404) throw error;
      await new Promise((again) => setTimeout(again, pause));
    }
  }
  return ask();
}

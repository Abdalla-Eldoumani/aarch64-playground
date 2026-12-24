// Next runs this file before the page starts.
import { untilItComes } from "@/lib/until-it-comes";

// webpack's name for the function behind every import() that fetches a file.
declare let __webpack_chunk_load__: (chunk: string) => Promise<unknown>;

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

// The editor's worker loads and answers. It is what finds the web addresses in a program, so a link on the screen is
// its answer. The page keeps quiet about a broken worker for ten seconds, and few checks stay that long to hear it.
// One case passes here: when the browser refuses to make a worker at all, the editor finds the links in the page itself.
import { ADD2 } from "../programs.mjs";
import { is } from "../say.mjs";

export default (check) => {
  check("a web address typed in a comment becomes a link", { since: "2.11.0", open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await page.keyboard.type("// https://aarch64-playground.com", { delay: 40 });
    await is(() => where.links(page), ["https://aarch64-playground.com"], "the links in the editor");
  });
};

// How a check says what it wants. Pages settle in their own time, so each of these asks again
// until the answer is right or twelve seconds are up.
import { isDeepStrictEqual } from "node:util";

const show = (v) => (typeof v === "string" ? JSON.stringify(v) : typeof v === "bigint" ? `0x${v.toString(16)}` : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `0x${x.toString(16)}` : x)))?.slice(0, 220);

export async function until(read, good, what, wanted) {
  let last;
  const end = Date.now() + 12000;
  const silence = new Promise((_, stop) => setTimeout(() => stop(new Error("no answer")), 12200));
  silence.catch(() => {});
  do {
    try {
      last = await Promise.race([read(), silence]);
      if (good(last)) return last;
    } catch (error) {
      last = `(${error.message.split("\n")[0]})`;
    }
    await new Promise((done) => setTimeout(done, 60));
  } while (Date.now() < end);
  throw new Error(`${what}: wanted ${wanted}, got ${show(last)}`);
}
/** The answer is exactly this. */
export const is = (read, want, what) => until(read, (got) => isDeepStrictEqual(got, want), what, show(want));
/** The answer holds this text, or matches this pattern. */
export const has = (read, want, what) => until(read, (got) => (want instanceof RegExp ? want.test(got) : got.includes(want)), what, String(want));
/** The answer is true. */
export const holds = (read, what) => until(read, Boolean, what, "yes");
/** A control by its whole name, whatever its capitals. */
export const named = (name) => ({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });

/** A slow connection: the page can be read, typed in and pressed well before its scripts arrive. */
export const slowScripts = (page) =>
  page.route(/\.js(\?|$)/, async (route) => {
    await new Promise((done) => setTimeout(done, 2000));
    await route.continue();
  });

/** A busy computer: from here on the page draws what changed a fifth of a second after it changed. */
export const drawsLate = (page) =>
  page.evaluate(() => {
    const { postMessage } = MessagePort.prototype;
    MessagePort.prototype.postMessage = function (...message) {
      setTimeout(() => postMessage.apply(this, message), 200);
    };
  });

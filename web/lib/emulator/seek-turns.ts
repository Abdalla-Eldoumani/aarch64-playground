/**
 * The order of a page's seeks and of what the student does while one is on its
 * way. All of that is meant for the step they went to, so it waits for the
 * landing. A newer seek makes the moves since the last gift pointless and drops
 * them. The gift is kept, with what waits before it: it is given at the step it
 * was meant for, and the newer seek goes on from there. Another program drops
 * everything.
 */

import type { Missed } from "@/lib/emulator/run-recorder";

/** A gift is what the student gives the program, or keeps of it: input, a file,
 *  a named save. A move is a step or a run. */
type Kind = "gift" | "move" | "seek";

interface Waiting {
  kind: Kind;
  go: () => unknown;
  drop: (why: Missed) => void;
}

type Landing = Promise<number | Missed>;

export class SeekTurns {
  private seeking: Landing | null = null;
  private waiting: Waiting[] = [];
  /** The turn that is taken: one at a time. */
  private taking: object | null = null;

  /** Whether an act can go at once. */
  get isFree(): boolean {
    return !this.seeking && !this.taking;
  }

  /** `go` in its turn. The next one waits for the promise it answers with. */
  wait(kind: Kind, go: () => unknown, drop: (why: Missed) => void = () => {}): void {
    this.waiting.push({ kind, go, drop });
  }

  /** Sends a seek in the place of the one on its way. */
  seek(send: () => Landing): Landing {
    for (let last = this.waiting.at(-1); last && last.kind !== "gift"; last = this.waiting.at(-1)) {
      this.waiting.pop();
      last.drop("newer");
    }
    if (this.waiting.length === 0) return this.send(send);
    return new Promise((answer) => this.wait("seek", () => answer(this.send(send)), answer));
  }

  /** Forgets the steps and runs in the line: the student stopped the program. */
  dropMoves(): void {
    const moves = this.waiting.filter(({ kind }) => kind === "move");
    this.waiting = this.waiting.filter(({ kind }) => kind !== "move");
    for (const { drop } of moves) drop("newer");
  }

  /** Another program is there. */
  clear(): void {
    this.seeking = this.taking = null;
    for (const { drop } of this.waiting.splice(0)) drop("changed");
  }

  private send(send: () => Landing): Landing {
    const sent: Landing = send().finally(() => {
      if (this.seeking !== sent) return;
      this.seeking = null;
      void this.takeTurns();
    });
    return (this.seeking = sent);
  }

  private async takeTurns(): Promise<void> {
    if (this.taking) return;
    const mine = (this.taking = {});
    while (this.taking === mine && !this.seeking) {
      const next = this.waiting.shift();
      if (!next) break;
      await next.go();
    }
    if (this.taking === mine) this.taking = null;
  }
}

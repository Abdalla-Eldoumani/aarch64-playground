/**
 * The one rule for an answer that comes late: the student's newest press wins.
 *
 * A press that says itself where the program is to stand (a jump, Assemble,
 * another program) begins at once. What an older press still waits for is void
 * from then on: after each wait that one asks `isVoid`, and changes nothing any
 * more. A press that goes on from where the program stands (a step, Back, a run)
 * waits for the one before it, which says where that is. A gift to the program
 * (input, a file) or a save of it is not dropped for a newer press: it keeps its
 * place in the line, and the newer press goes on from there.
 *
 * The page has one of these for its presses, with the builds, the recordings and
 * the looks for a step that they wait for. The hub has one for what reaches the
 * machine, where the terminal and the console come in as well.
 */

/** Whether a newer press has made this one void. */
export type IsVoid = () => boolean;

/** Why a press came to nothing: for a newer one, or for another program. */
export type Dropped = "newer" | "changed";

interface Waiting {
  isGift: boolean;
  go: (isVoid: IsVoid) => unknown;
  drop: (why: Dropped) => void;
}

export class Presses {
  /** How many said where the program is to stand, and how many came at all. */
  private begun = 0;
  private made = 0;
  /** The newest of the first kind, while it waits for something. */
  private going: Promise<unknown> | null = null;
  private line: Waiting[] = [];
  /** The turn that is taken: one at a time. */
  private taking: object | null = null;

  /** Nothing is on its way, so a press can go at once. */
  get isFree(): boolean {
    return !this.going && !this.taking;
  }

  /** Nothing waits for the press that is on its way. */
  get isLast(): boolean {
    return this.line.length === 0;
  }

  /** For what begins now: whether a press has made it void since. */
  watch(): IsVoid {
    const { begun } = this;
    return () => this.begun !== begun;
  }

  /** For what no press waits for: whether there has been any press since. */
  watchAll(): IsVoid {
    const { made } = this;
    return () => this.made !== made;
  }

  /** A press that says where the program is to stand, in the place of the one on its way. */
  begin<T>(go: (isVoid: IsVoid) => Promise<T>): Promise<T | Dropped> {
    this.made++;
    for (let last = this.line.at(-1); last && !last.isGift; last = this.line.at(-1)) {
      this.line.pop();
      last.drop("newer");
    }
    if (this.line.length === 0) return this.send(go);
    return new Promise((answer, fail) => {
      this.add({ isGift: false, go: () => this.send(go).then(answer, fail), drop: answer });
    });
  }

  /** A press that goes on from where the program stands. The next one waits for
   *  the promise that `go` answers with. */
  follow(go: (isVoid: IsVoid) => unknown, drop: (why: Dropped) => void = () => {}): void {
    this.made++;
    this.add({ isGift: false, go, drop });
  }

  /** Something for the program as it stands by then, or a save of that. */
  give(go: () => unknown, drop: () => void = () => {}): void {
    this.add({ isGift: true, go, drop });
  }

  /** Forgets the steps and runs in the line: the student stopped the program. */
  stop(): void {
    const moves = this.line.filter(({ isGift }) => !isGift);
    this.line = this.line.filter(({ isGift }) => isGift);
    for (const { drop } of moves) drop("newer");
  }

  /** Another program is there, or none: all that came before is void. */
  clear(): void {
    this.begun++;
    this.made++;
    this.going = this.taking = null;
    for (const { drop } of this.line.splice(0)) drop("changed");
  }

  private add(waiting: Waiting): void {
    this.line.push(waiting);
    void this.takeTurns();
  }

  private send<T>(go: (isVoid: IsVoid) => Promise<T>): Promise<T> {
    this.begun++;
    // The turn of a press that is void now holds nobody up.
    this.taking = null;
    const sent: Promise<T> = go(this.watch()).finally(() => {
      if (this.going !== sent) return;
      this.going = null;
      void this.takeTurns();
    });
    return (this.going = sent);
  }

  private async takeTurns(): Promise<void> {
    if (this.taking) return;
    const mine = (this.taking = {});
    while (this.taking === mine && !this.going) {
      const next = this.line.shift();
      if (!next) break;
      const going = next.go(this.watch());
      if (going instanceof Promise) await going.catch((error: unknown) => console.error("a press failed", error));
    }
    if (this.taking === mine) this.taking = null;
  }
}

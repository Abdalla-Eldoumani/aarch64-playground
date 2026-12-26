import { describe, expect, it } from "vitest";
import { serverLast } from "@/lib/emulator/mistake";

describe("the order a student reads a message in", () => {
  it("has the server's words last, and nothing after a refusal the server does not make", () => {
    expect(serverLast("unknown mnemonic `mvo' -- `mvo w0,0'\nDid you mean `mov`?")).toBe(
      "Did you mean `mov`?\nunknown mnemonic `mvo' -- `mvo w0,0'",
    );
    expect(serverLast("Write `.text` above.")).toBe("Write `.text` above.");
  });

  it("puts the shell's word for a signal under what happened, and leaves any other fault alone", () => {
    expect(serverLast("Bus error\nsp is 0x7fffffe8")).toBe("sp is 0x7fffffe8\nBus error");
    expect(serverLast("Segmentation fault\nfirst\nsecond")).toBe("first\nsecond\nSegmentation fault");
    expect(serverLast("memory fault: the program tried to read 0x8")).toBe("memory fault: the program tried to read 0x8");
    expect(serverLast("Bus error")).toBe("Bus error");
    const paused = "paused after 1,000,000 steps without finishing.\nmain's ret on line 13 went back into main";
    expect(serverLast(paused)).toBe(paused);
  });
});

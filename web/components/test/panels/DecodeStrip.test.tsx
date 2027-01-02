import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DecodeStrip } from "@/components/panels/DecodeStrip";

afterEach(() => cleanup());

describe("DecodeStrip", () => {
  it("labels the instruction as the one the next step runs", () => {
    render(<DecodeStrip source="    mov x0, 1\n" currentLine={null} />);
    expect(screen.getByText("Next instruction")).toBeTruthy();
    expect(screen.queryByText("current instruction")).toBeNull();
  });

  it("outlines the destination it will write without the ink of a written register", () => {
    // movz x19, 42: Rd is the destination field.
    render(<DecodeStrip source={"main:\n    mov x19, 42\n"} currentLine={2} encodingHex="0xd2800553" />);
    const row = screen.getByRole("img", { name: /instruction encoding/ });
    const written = Array.from(row.children).filter((cell) => cell.hasAttribute("data-written"));
    // The mark is what the stylesheet dashes the edge of; the bits and the
    // name under them keep the ink that every field has.
    expect(written.map((cell) => cell.textContent)).toEqual(["10011Rd x19"]);
    expect(written[0].getAttribute("title")).toBe("Rd, bits 4 to 0: x19, which this instruction writes");
    for (const part of written[0].children) expect(part.className).toBe("");
  });

  it("explains the line the CPU is on in words", () => {
    const source = "main:\n    mov x0, 1\n    svc 0\n";
    render(<DecodeStrip source={source} currentLine={2} />);
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text.toLowerCase()).toContain("mov");
    expect(text.toLowerCase()).toContain("copy register");
  });

  it("shows the register each m4 name stands for inside the explanation", () => {
    const source = [
      "define(score1_r, w19)",
      ".text",
      "main:",
      "    mov score1_r, 5",
    ].join("\n");
    render(<DecodeStrip source={source} currentLine={4} />);
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text).toContain("(score1_r = w19)");
  });

  it("leaves register names to the field row, but keeps them for a screen reader", () => {
    // movz x19, #5 = 0xd28000b3: the Rd box already reads x19.
    const source = ["define(count_r, x19)", ".text", "main:", "    mov count_r, 5"].join("\n");
    render(<DecodeStrip source={source} currentLine={4} encodingHex="0xd28000b3" />);
    const strip = screen.getByLabelText("next instruction");
    expect(screen.getByRole("img", { name: /instruction encoding/ }).textContent).toContain("x19");
    expect(strip.querySelector("code")?.textContent).toBe("mov count_r, 5");
    const unseen = strip.querySelector(".sr-only");
    expect(unseen?.textContent).toContain("(count_r = x19)");
    unseen?.remove();
    expect(strip.textContent).not.toContain("count_r = x19");
  });

  it("keeps an m4 constant in sight, since no box spells it out", () => {
    // add x0, x1, #16 = 0x91004020.
    const source = ["define(size_c, 16)", "main:", "    add x0, x1, size_c"].join("\n");
    render(<DecodeStrip source={source} currentLine={3} encodingHex="0x91004020" />);
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text).toContain("(size_c = 16)");
  });

  it("shows the step prompt when no line is active", () => {
    render(<DecodeStrip source="    mov x0, 1\n" currentLine={null} />);
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text.toLowerCase()).toContain("step the program");
  });

  it("renders the encoding's bit fields and names the destination register", () => {
    // movz x19, 42: machine word taken from the emulator's disassembly.
    render(
      <DecodeStrip source="main:\n    mov x19, 42\n" currentLine={2} encodingHex="0xd2800553" />,
    );
    const row = screen.getByRole("img", { name: /instruction encoding/ });
    const text = row.textContent ?? "";
    // Field labels and the decoded destination register are visible.
    expect(text).toContain("imm16");
    expect(text).toContain("Rd");
    expect(text).toContain("x19");
    expect(text).toContain("42");
    // The header shows the raw hex.
    expect(screen.getByText("0xd2800553")).toBeTruthy();
  });

  it("shows the Rd field as its own five bits", () => {
    // Same movz x19, 42 word: Rd is the five bits 10011.
    render(
      <DecodeStrip source="main:
    mov x19, 42
" currentLine={2} encodingHex="0xd2800553" />,
    );
    const row = screen.getByRole("img", { name: /instruction encoding/ });
    const value = Array.from(row.querySelectorAll("b")).find((bits) => bits.textContent === "10011");
    expect(value).toBeTruthy();
  });

  it("names a field of five bits or more, and the rest in its tooltip", () => {
    // b.le, a branch on a condition: 0x54ffffcd.
    render(<DecodeStrip source={"again:\n    b.le again\n"} currentLine={2} encodingHex="0x54ffffcd" />);
    const row = screen.getByRole("img", { name: /instruction encoding/ });
    const cells = Array.from(row.children, (cell) => [cell.textContent, cell.getAttribute("title")]);
    expect(cells.at(-1)).toEqual(["1101", "cond, bits 3 to 0: le"]);
    expect(cells.some(([text]) => text === "1111111111111111110imm19 again")).toBe(true);
  });

  it("joins the neighbours that only choose the instruction, with each of them in the tooltip", () => {
    // add w19, w19, 2: 0x11000a73. Its width stays apart.
    render(<DecodeStrip source={"    add w19, w19, 2\n"} currentLine={1} encodingHex="0x11000a73" />);
    const row = screen.getByRole("img", { name: /instruction encoding/ });
    const cells = Array.from(row.children, (cell) => [cell.textContent, cell.getAttribute("title")]);
    expect(cells.slice(0, 2)).toEqual([
      ["0", "sf, bit 31"],
      ["00100010op ", "op, bits 30 to 23: op 0 (add), S 0, 100010"],
    ]);
  });

  it("lists every part with its name when the machine code is pressed, for a finger and the keys", () => {
    render(<DecodeStrip source={"again:\n    b.le again\n"} currentLine={2} encodingHex="0x54ffffcd" />);
    const code = screen.getByRole("button", { name: "0x54ffffcd" });
    expect(code.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list")).toBeNull();
    fireEvent.click(code);
    expect(code.getAttribute("aria-expanded")).toBe("true");
    const parts = within(screen.getByRole("list", { name: "what each part says" })).getAllByRole("listitem");
    expect(parts.map((part) => part.textContent)).toEqual([
      "op, bits 31 to 24: 0101010, 0",
      "imm19, bits 23 to 5: again",
      "op, bit 4: 0",
      "cond, bits 3 to 0: le",
    ]);
    fireEvent.click(code);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows a meaning's first sentence, and has all of it in the tooltip and among the parts", () => {
    render(<DecodeStrip source={"main:\n    ldr w9, [x29, 16]\n"} currentLine={2} encodingHex="0xb94013a9" />);
    const shown = screen.getByText("Load from memory.");
    const whole = shown.getAttribute("title")!;
    expect(whole.startsWith(`${shown.textContent} `)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "0xb94013a9" }));
    expect(screen.getByRole("list", { name: "what each part says" }).lastElementChild!.textContent).toBe(whole);
  });

  it("shows the line that called while its call waits for input", () => {
    render(<DecodeStrip source={"main:\n    bl scanf\n"} currentLine={2} externalCall={{ name: "scanf", waiting: true }} sessionStarted />);
    expect(screen.getByText("bl scanf")).toBeTruthy();
  });

  it("says a shift of none beside its bits", () => {
    // mov x1, x19, which is orr x1, xzr, x19, lsl 0.
    render(<DecodeStrip source={"main:\n    mov x1, x19\n"} currentLine={2} encodingHex="0xaa1303e1" />);
    expect(screen.getByTitle(/^imm6, bits 15 to 10/).textContent).toBe("000000imm6 0");
  });

  it("keeps what takes several words to the tooltip, where it cannot push the bits onto a second row", () => {
    render(<DecodeStrip source={"main:\n    ror x15, x9, 4\n"} currentLine={2} encodingHex="0x93c9112f" />);
    expect(screen.getByTitle("imms, bits 15 to 10: from bit 4").textContent).toBe("000100imms ");
  });

  it("says the line by its place in the student's files, and how the program ended", () => {
    const { rerender } = render(<DecodeStrip source={"main:\n    ret\n"} currentLine={2} place="sum.s line 4" />);
    expect(screen.getByText("Next, sum.s line 4")).toBeTruthy();
    rerender(<DecodeStrip source={"main:\n    ret\n"} currentLine={null} ended="main returned 0" />);
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text).toBe("The program has endedmain returned 0");
  });

  it("renders no field row before the program is assembled", () => {
    render(<DecodeStrip source="    mov x0, 1\n" currentLine={null} encodingHex={null} />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("DecodeStrip external-call card", () => {
  // The three steps a `bl printf` takes run in the emulator's own code, not
  // the student's, so the strip has no encoding and no line to explain.
  const CALL_SOURCE = "main:\n    ldr x0, =msg\n    bl printf\n";

  it("names the call and says who runs it", () => {
    render(
      <DecodeStrip
        source={CALL_SOURCE}
        currentLine={3}
        externalCall={{ name: "printf", waiting: false }}
        sessionStarted
      />,
    );
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text).toContain("printf");
    expect(text).toContain("external call, handled by the runtime");
    expect(text).toContain(
      "printf runs inside the interpreter, not in your program; it finishes and returns on a later step",
    );
  });

  it("says what it is waiting for in the blocked variant", () => {
    render(
      <DecodeStrip
        source={CALL_SOURCE}
        currentLine={3}
        externalCall={{ name: "scanf", waiting: true }}
        sessionStarted
      />,
    );
    const text = screen.getByLabelText("next instruction").textContent ?? "";
    expect(text).toContain("scanf");
    expect(text).toContain("waiting for input in the console");
    expect(text).not.toContain("returns on a later step");
  });

  it("replaces the bit fields and the explanation while the call runs", () => {
    const { rerender } = render(
      <DecodeStrip
        source={CALL_SOURCE}
        currentLine={3}
        encodingHex="0xd2800553"
        externalCall={{ name: "printf", waiting: false }}
        sessionStarted
      />,
    );
    // No bit-field row: the word under the pc is not the student's code.
    expect(screen.queryByRole("img")).toBeNull();
    const during = screen.getByLabelText("next instruction").textContent ?? "";
    expect(during.toLowerCase()).not.toContain("branch with link");

    // The call returns: the strip goes back to decoding the line.
    rerender(
      <DecodeStrip
        source={CALL_SOURCE}
        currentLine={3}
        encodingHex="0xd2800553"
        externalCall={null}
        sessionStarted
      />,
    );
    expect(screen.getByRole("img", { name: /instruction encoding/ })).toBeTruthy();
    const after = screen.getByLabelText("next instruction").textContent ?? "";
    expect(after).not.toContain("external call");
  });

  it("shows the step prompt only before the program starts", () => {
    const { rerender } = render(
      <DecodeStrip source={CALL_SOURCE} currentLine={null} sessionStarted={false} />,
    );
    expect(
      (screen.getByLabelText("next instruction").textContent ?? "").toLowerCase(),
    ).toContain("step the program");

    // Mid-run with nothing to explain (an address the map cannot name and no
    // call in progress): stay quiet rather than tell the student to step.
    rerender(<DecodeStrip source={CALL_SOURCE} currentLine={null} sessionStarted />);
    expect(
      (screen.getByLabelText("next instruction").textContent ?? "").toLowerCase(),
    ).not.toContain("step the program");
  });
});

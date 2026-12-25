import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Controls } from "@/components/playground/Controls";
import { StepGoals } from "@/components/playground/StepGoals";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const allHandlers = () => ({
  onAssemble: vi.fn(),
  onStep: vi.fn(),
  onStepBack: vi.fn(),
  onRun: vi.fn(),
  onPause: vi.fn(),
  onReset: vi.fn(),
});

describe("Controls", () => {
  it("counts one step in the singular and more in the plural", () => {
    const h = allHandlers();
    const props = {
      ...h,
      canStepBack: true,
      isRunning: false,
      isHalted: false,
      programLoaded: true,
      error: null,
    };
    const { rerender } = render(<Controls {...props} stepCount={1} />);
    expect(screen.getByText("1 step")).toBeTruthy();
    expect(screen.getByLabelText("1 instruction executed")).toBeTruthy();
    rerender(<Controls {...props} stepCount={2} />);
    expect(screen.getByText("2 steps")).toBeTruthy();
  });

  it("keeps the names the browser smoke finds its buttons and step count by", () => {
    // scripts/browser-smoke.mjs reads these in a production build; vitest is
    // where a rename shows first.
    const props = {
      ...allHandlers(),
      canStepBack: false,
      isRunning: false,
      isHalted: false,
      programLoaded: true,
      error: null,
    };
    const { rerender } = render(<Controls {...props} stepCount={1} />);
    expect(document.querySelectorAll('[data-walkthrough="assemble"]')).toHaveLength(1);
    expect(screen.getByRole("button", { name: "run" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "step" })).toBeTruthy();
    expect(screen.getByLabelText("1 instruction executed")).toBeTruthy();
    rerender(<Controls {...props} stepCount={2} />);
    expect(screen.getByLabelText("2 instructions executed")).toBeTruthy();
  });

  it("keeps the error out of the button row", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error="undefined label: mian"
      />,
    );
    const row = screen.getByRole("button", { name: "assemble" }).parentElement!;
    expect(row.querySelectorAll("button")).toHaveLength(5);
    const alert = screen.getByRole("alert");
    expect(row.contains(alert)).toBe(false);
    expect(alert.parentElement).toBe(row.parentElement);
  });

  it("gives a phone the five buttons and no step status or key hints", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        compact
        canStepBack={false}
        isRunning={false}
        isHalted={true}
        programLoaded={true}
        stepCount={12}
        error={null}
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(5);
    // The phone's status line reports steps and the finish instead.
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.querySelector("kbd")).toBeNull();
  });

  it("carries the tools at a short window's row end, without key chips", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        short
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        stepCount={3}
        error={null}
        trailing={<button type="button">share</button>}
      />,
    );
    // The keys stay in each button's title and the shortcut list.
    expect(document.querySelector("kbd")).toBeNull();
    expect(screen.getByRole("button", { name: "assemble" }).getAttribute("title")).toBe("F6");
    expect(screen.getByRole("status", { name: "3 instructions executed" }).textContent).toBe("3 steps");
    const all = screen.getAllByRole("button").map((b) => b.textContent);
    expect(all[all.length - 1]).toBe("share");
  });

  it("keeps the key chips outside a short window", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    expect(document.querySelectorAll("kbd")).toHaveLength(5);
  });

  it("renders the five buttons as assemble, run, step, back, reset", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    const labels = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(labels).toEqual(["assemble", "run", "step", "back", "reset"]);
  });

  it("disables back when canStepBack is false", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    const back = screen.getByRole("button", { name: /^back/ });
    expect(back.hasAttribute("disabled")).toBe(true);
  });

  it("calls onAssemble when assemble is clicked", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^assemble/ }));
    expect(h.onAssemble).toHaveBeenCalled();
  });

  it("toggles between run and pause based on isRunning", () => {
    const h = allHandlers();
    const { rerender } = render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    expect(screen.getByRole("button", { name: /^run/ })).toBeTruthy();
    rerender(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={true}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    expect(screen.getByRole("button", { name: /^pause/ })).toBeTruthy();
  });

  it("renders the halted indicator when isHalted and no error", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={true}
        programLoaded={true}
        error={null}
      />,
    );
    expect(screen.getByText("halted").getAttribute("role")).toBe("status");
  });

  it("shakes once per new error, and only on a new one", () => {
    // The alert is keyed by its message, so a new error remounts it and plays
    // the one-shot shake again, while the same error re-rendered does not.
    const h = allHandlers();
    const withError = (error: string) => (
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error={error}
      />
    );
    const { rerender } = render(withError("boom"));
    const first = screen.getByRole("alert");
    expect(first.textContent).toContain("boom");
    expect(first.className).toContain("anim-error-shake");
    rerender(withError("boom"));
    expect(screen.getByRole("alert")).toBe(first);
    rerender(withError("bang"));
    const second = screen.getByRole("alert");
    expect(second).not.toBe(first);
    expect(second.className).toContain("anim-error-shake");
  });

  it("keeps the last alert's room, unseen and unsaid, while a run goes", () => {
    const h = allHandlers();
    const at = (error: string | null, isRunning: boolean) => (
      <Controls
        {...h}
        canStepBack={false}
        isRunning={isRunning}
        isHalted={false}
        programLoaded={true}
        error={error}
      />
    );
    const pause = "paused after 1,000,000 steps without finishing.";
    const { rerender, container } = render(at(pause, false));
    const said = screen.getByRole("alert");
    rerender(at(null, true));
    expect(screen.queryByRole("alert")).toBeNull();
    const held = container.querySelector('.invisible[aria-hidden="true"]');
    expect(held?.textContent).toContain(pause);
    // The same words at the next pause are a new alert, said and shaken again.
    rerender(at(pause, false));
    const again = screen.getByRole("alert");
    expect(again).not.toBe(said);
    expect(again.className).toContain("anim-error-shake");
    expect(container.querySelector(".invisible")).toBeNull();
    // A run that ends without a stop to say leaves no room behind.
    rerender(at(null, true));
    rerender(at(null, false));
    expect(container.querySelector('[aria-hidden="true"].invisible')).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("surfaces a plain-language recovery hint for a recognized error", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error="unknown instruction 0x12345678: execution probably branched into data rather than code. Check the branch that got here, and the return address if this followed a ret"
      />,
    );
    const alert = screen.getByRole("alert");
    const text = alert.textContent?.toLowerCase() ?? "";
    expect(text).toContain("unknown instruction");
    expect(text).toContain("mnemonic");
  });

  // The fix line follows the card's cause, which the hub hands over beside
  // the error; the card's words are never read for it. While a run goes,
  // the held room keeps the same line.
  it("takes the fix line from the card an error carries", () => {
    const h = allHandlers();
    const fault = "memory fault: the program tried to read 0x0000000000400010, which no section covers.";
    const card = {
      event: "ret at step 16",
      text: "show's ret on line 29 went back into show instead of going back to main at line 38.",
      cause: "unsaved" as const,
    };
    const at = (error: string | null, isRunning: boolean, errorCard: typeof card | null) => (
      <Controls
        {...h}
        canStepBack={false}
        isRunning={isRunning}
        isHalted={false}
        programLoaded={true}
        error={error}
        errorCard={errorCard}
      />
    );
    const { rerender, container } = render(at(`${fault} ${card.text}`, false, card));
    expect(screen.getByRole("alert").textContent).toContain("Save lr before the function's first call");
    rerender(at(null, true, null));
    expect(container.querySelector(".invisible")?.textContent).toContain("Save lr before the function's first call");
    // The same words with no card are the crate's fault, and keep its fix.
    rerender(at(`${fault} ${card.text}`, false, null));
    expect(screen.getByRole("alert").textContent).toContain("Watch the base register");
  });

  // The cards, the crate's own words and the fix lines mark code with paired
  // backticks, which plain text shows as they are.
  it("draws marked code as code, with no backtick left", () => {
    const h = allHandlers();
    const at = (error: string, errorCard: Parameters<typeof Controls>[0]["errorCard"] = null) => (
      <Controls {...h} canStepBack={false} isRunning={false} isHalted={false} programLoaded={true} error={error} errorCard={errorCard} />
    );
    const codeIn = (box: HTMLElement) => [...box.querySelectorAll("code")].map((code) => code.textContent);
    const { rerender } = render(at("line 3: expected a shift modifier like `lsl #3` as the last operand, got `foo`"));
    expect(screen.getByRole("alert").textContent).toContain("expected a shift modifier like lsl #3 as the last operand, got foo");
    expect(codeIn(screen.getByRole("alert").querySelector("p")!)).toEqual(["lsl #3", "foo"]);

    const card = {
      event: "ret at 0x400024 in 0x400020",
      text: "show's ret on line 29 went back into show instead of going back to main at line 38, because show called out with `bl print_n` on line 28 before saving lr, so lr still held that call's return address.",
      cause: "unsaved" as const,
    };
    rerender(at(`paused after 1,000,000 steps without finishing.\n${card.text}`, card));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).not.toContain("`");
    expect(alert.textContent).toContain("called out with bl print_n on line 28");
    // The card's quoted call, then the fix line's four pieces of code.
    expect(codeIn(alert)).toEqual(["bl print_n", "stp fp, lr, [sp, -16]!", "mov fp, sp", "ldp fp, lr, [sp], 16", "ret"]);
  });

  it("leaves GAS's quoting as the server prints it", () => {
    const h = allHandlers();
    const at = (error: string) => (
      <Controls {...h} canStepBack={false} isRunning={false} isHalted={false} programLoaded={true} error={error} />
    );
    const { rerender } = render(at("line 6: unknown mnemonic `mvo' -- `mvo x0, 1'"));
    expect(screen.getByRole("alert").textContent).toContain("unknown mnemonic `mvo' -- `mvo x0, 1'");
    expect(screen.getByRole("alert").querySelector("p")!.querySelector("code")).toBeNull();
    // The quote the linker printed, then the crate's guidance with its own mark.
    rerender(at("line 6: undefined reference to `fact'\nno line defines `fact:`: check the spelling"));
    expect(screen.getByRole("alert").textContent).toContain("undefined reference to `fact'\nno line defines fact:: check the spelling");
    expect(screen.getByRole("alert").querySelector("p")!.querySelector("code")?.textContent).toBe("fact:");
  });

  it.each(["'a'", "'a' x", "x'a'"])("leaves a mark around a typed %s as it is, and draws the next mark as code", (typed) => {
    const h = allHandlers();
    render(
      <Controls {...h} canStepBack={false} isRunning={false} isHalted={false} programLoaded={true}
        error={`line 6: \`${typed}\` is not a shift: write \`lsl #8\``} />,
    );
    const line = screen.getByRole("alert").querySelector("p")!;
    expect(line.textContent).toBe(`line 6: \`${typed}\` is not a shift: write lsl #8`);
    expect([...line.querySelectorAll("code")].map((code) => code.textContent)).toEqual(["lsl #8"]);
  });

  // ld's own words quote with apostrophes: a mark around them would keep its
  // backticks, as GAS's quoting does.
  it("draws the no-main fix line with no backtick left", () => {
    const h = allHandlers();
    render(
      <Controls {...h} canStepBack={false} isRunning={false} isHalted={false} programLoaded={true}
        error={"line 13: `main` is here, but the code that starts a program cannot see it: write `.global main` on the line above `main:`.\nundefined reference to `main'"} />,
    );
    const [what, server] = screen.getByRole("alert").textContent!.split("\n");
    expect(what).toMatch(/^line 13: main is here, .*: write \.global main on the line above main:\.$/);
    expect(what).not.toContain("`");
    expect(server).toBe("undefined reference to `main'");
  });

  // One announcement per event. The hub leaves the card out of a later
  // pause's words and keeps it beside them: it stays in view, and each pause
  // mounts a fresh alert holding the pause's words alone.
  it("says a bad return's card once over a run's pauses, and keeps it in view", () => {
    const h = allHandlers();
    const pause = "paused after 1,000,000 steps without finishing. press run to continue";
    const card = {
      event: "ret at 0x400024 in 0x400020",
      text: "show's ret on line 29 went back into show, because show called out with `bl print_n` on line 28 before saving lr.",
      cause: "unsaved" as const,
    };
    const seen = "show's ret on line 29 went back into show, because show called out with bl print_n on line 28 before saving lr.";
    const at = (error: string | null, isRunning: boolean) => (
      <Controls
        {...h}
        canStepBack={false}
        isRunning={isRunning}
        isHalted={false}
        programLoaded={true}
        error={error}
        errorCard={error ? card : null}
      />
    );
    const { rerender, container } = render(at(`${pause}\n${card.text}`, false));
    expect(screen.getByRole("alert").textContent).toContain(seen);
    expect(screen.getByRole("alert").textContent).toContain("Save lr before the function's first call");

    rerender(at(null, true));
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(at(pause, false));
    const second = screen.getByRole("alert");
    expect(second.textContent).toBe(pause);
    const box = second.closest("div")!;
    expect(box.textContent).toContain(seen);
    expect(box.textContent).toContain("Save lr before the function's first call");

    // While the next run goes, the same room, unseen and unsaid.
    rerender(at(null, true));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(container.querySelector(".invisible")?.textContent).toContain(seen);
    expect(container.querySelector(".invisible")?.textContent).toContain("Save lr before the function's first call");
    rerender(at(pause, false));
    expect(screen.getByRole("alert")).not.toBe(second);
    expect(screen.getByRole("alert").textContent).toBe(pause);
  });

  it("disables step and back until a program is loaded", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error={null}
      />,
    );
    for (const name of [/^step/, /^back/]) {
      const btn = screen.getByRole("button", { name });
      expect(btn.hasAttribute("disabled")).toBe(true);
      fireEvent.click(btn);
    }
    expect(h.onStep).not.toHaveBeenCalled();
    expect(h.onStepBack).not.toHaveBeenCalled();
    // Assemble and reset stay live: they are how a program gets loaded.
    expect(
      screen.getByRole("button", { name: /^assemble/ }).hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.getByRole("button", { name: /^reset/ }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("enables run, step, and back once a program is loaded", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    for (const name of [/^run/, /^step/, /^back/]) {
      expect(
        screen.getByRole("button", { name }).hasAttribute("disabled"),
      ).toBe(false);
    }
    fireEvent.click(screen.getByRole("button", { name: /^step/ }));
    expect(h.onStep).toHaveBeenCalledTimes(1);
  });

  it("keeps run live with nothing loaded, since run assembles first", () => {
    // A run press with nothing assembled assembles and runs, as in a lesson,
    // so the button cannot demand a separate assemble press.
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error={null}
      />,
    );
    const run = screen.getByRole("button", { name: /^run/ });
    expect(run.hasAttribute("disabled")).toBe(false);
    fireEvent.click(run);
    expect(h.onRun).toHaveBeenCalledTimes(1);
    // Step and back are untouched: they still have nothing to execute.
    for (const name of [/^step/, /^back/]) {
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
  });

  it("keeps run live once the program finishes, since run starts it again", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={true}
        programLoaded={true}
        error={null}
      />,
    );
    const run = screen.getByRole("button", { name: /^run/ });
    expect(run.hasAttribute("disabled")).toBe(false);
    fireEvent.click(run);
    expect(h.onRun).toHaveBeenCalledTimes(1);
    // Stepping a finished program has nothing left to execute.
    expect(screen.getByRole("button", { name: /^step/ }).hasAttribute("disabled")).toBe(true);
  });

  it("still disables run while that assemble is in flight", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isAssembling={true}
        isHalted={false}
        programLoaded={false}
        error={null}
      />,
    );
    const run = screen.getByRole("button", { name: /^run/ });
    expect(run.hasAttribute("disabled")).toBe(true);
    fireEvent.click(run);
    expect(h.onRun).not.toHaveBeenCalled();
  });

  it("still disables run while blocked, however run starts", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        blocked={true}
        error={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: /^run/ }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("gives a short window's error a line of its own under the buttons and tools", () => {
    // The tools at the row's end would otherwise wrap under an inline error.
    const h = allHandlers();
    const row = (short: boolean) => (
      <Controls
        {...h}
        short={short}
        canStepBack={false}
        isRunning={false}
        isHalted={false}
        programLoaded={false}
        error="unknown mnemonic `mvo'"
        trailing={<button type="button">share</button>}
      />
    );
    const { rerender } = render(row(true));
    expect(screen.getByRole("alert").className).toContain("sm:basis-full");
    expect(screen.getByRole("alert").className).toContain("sm:order-last");
    rerender(row(false));
    expect(screen.getByRole("alert").className).not.toContain("sm:basis-full");
  });

  it("does not bind keyboard shortcuts (the page is the single owner)", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        error={null}
      />,
    );
    fireEvent.keyDown(window, { key: "F6" });
    fireEvent.keyDown(window, { key: "F10" });
    fireEvent.keyDown(window, { key: "F10", shiftKey: true });
    fireEvent.keyDown(window, { key: "F5" });
    fireEvent.keyDown(window, { key: "F5", shiftKey: true });
    expect(h.onAssemble).not.toHaveBeenCalled();
    expect(h.onStep).not.toHaveBeenCalled();
    expect(h.onStepBack).not.toHaveBeenCalled();
    expect(h.onRun).not.toHaveBeenCalled();
    expect(h.onPause).not.toHaveBeenCalled();
    expect(h.onReset).not.toHaveBeenCalled();
  });
});

describe("Controls while blocked on stdin", () => {
  const renderBlocked = () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        blocked={true}
        error={null}
      />,
    );
    return h;
  };

  it("disables run, step, and back", () => {
    renderBlocked();
    expect(screen.getByRole("button", { name: "run" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "step" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "back" })).toHaveProperty("disabled", true);
  });

  it("keeps assemble and reset live as the two exits", () => {
    const h = renderBlocked();
    const assemble = screen.getByRole("button", { name: "assemble" });
    const reset = screen.getByRole("button", { name: "reset" });
    expect(assemble).toHaveProperty("disabled", false);
    expect(reset).toHaveProperty("disabled", false);
    fireEvent.click(assemble);
    fireEvent.click(reset);
    expect(h.onAssemble).toHaveBeenCalledTimes(1);
    expect(h.onReset).toHaveBeenCalledTimes(1);
  });

  it("re-enables the stepping controls once input arrives", () => {
    const h = allHandlers();
    render(
      <Controls
        {...h}
        canStepBack={true}
        isRunning={false}
        isHalted={false}
        programLoaded={true}
        blocked={false}
        error={null}
      />,
    );
    expect(screen.getByRole("button", { name: "run" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "step" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "back" })).toHaveProperty("disabled", false);
  });
});

describe("Controls' step over, step out and run to cursor", () => {
  const props = (over: Partial<Parameters<typeof Controls>[0]> = {}) => ({
    ...allHandlers(),
    onRunUntil: vi.fn(),
    canStepBack: true,
    isRunning: false,
    isHalted: false,
    programLoaded: true,
    error: null,
    ...over,
  });

  it("sends each goal and names its key", () => {
    const p = props();
    render(<Controls {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "step over" }));
    fireEvent.click(screen.getByRole("button", { name: "step out" }));
    fireEvent.click(screen.getByRole("button", { name: "run to cursor" }));
    expect(vi.mocked(p.onRunUntil).mock.calls).toEqual([["over"], ["out"], ["cursor"]]);
    expect(screen.getByRole("button", { name: "step out" }).getAttribute("aria-keyshortcuts")).toBe(
      "Control+Shift+F10",
    );
  });

  it("disables them where step is disabled", () => {
    for (const over of [{ programLoaded: false }, { isRunning: true }, { isHalted: true }, { blocked: true }]) {
      render(<Controls {...props(over)} />);
      expect(screen.getByRole("button", { name: "step over" })).toHaveProperty("disabled", true);
      cleanup();
    }
  });

  it("keeps them behind an ellipsis on a phone until it opens", () => {
    window.localStorage.clear();
    render(<Controls {...props({ compact: true })} />);
    const more = screen.getByRole("button", { name: "more ways to step" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "step over" })).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    // The ellipsis names the row it opens.
    const goals = document.getElementById(more.getAttribute("aria-controls") ?? "");
    expect(goals?.contains(screen.getByRole("button", { name: "step over" }))).toBe(true);
  });

  // The phone row's ellipsis and a lesson frame's are one remembered choice.
  it("opens and shuts with a lesson frame's ellipsis on the same page", () => {
    render(
      <>
        <StepGoals onRunUntil={vi.fn()} disabled={false} className="" />
        <Controls {...props({ compact: true })} />
      </>,
    );
    const [frame, phone] = screen.getAllByRole("button", { name: "more ways to step" });
    fireEvent.click(frame);
    expect(phone.getAttribute("aria-expanded")).toBe("true");
    expect(window.localStorage.getItem("aarch64-playground:embed-more")).toBe("1");
    fireEvent.click(frame);
    expect(phone.getAttribute("aria-expanded")).toBe("false");
  });

  it("says why the last one stopped, unless an error says more", () => {
    const { rerender } = render(<Controls {...props({ stopReason: "returned to main at line 21" })} />);
    expect(screen.getByRole("status", { name: "" }).textContent).toBe("returned to main at line 21");
    rerender(<Controls {...props({ stopReason: "returned to main at line 21", error: "memory fault" })} />);
    expect(screen.queryByText("returned to main at line 21")).toBeNull();
  });

  // The phone's status line sits above this row and already says
  // "finished · exit 0 · 55 steps"; a wider window has no such line.
  it("leaves a finished program's exit to the phone's status line", () => {
    const stopped = { stopReason: "the program exited with code 3", isHalted: true };
    const { rerender } = render(<Controls {...props(stopped)} />);
    expect(screen.queryByText("the program exited with code 3")).not.toBeNull();
    rerender(<Controls {...props({ ...stopped, compact: true })} />);
    expect(screen.queryByText("the program exited with code 3")).toBeNull();
    // A stop short of the end has no status line saying the same.
    rerender(<Controls {...props({ stopReason: "reached line 43", compact: true })} />);
    expect(screen.queryByText("reached line 43")).not.toBeNull();
  });

  // A live region that arrives with its words already in it often goes
  // unsaid, so the node is there first, empty, and a stop changes its text.
  it("keeps one status for the stop line, empty until a stop has words", () => {
    const { rerender } = render(<Controls {...props()} />);
    const line = screen.getByRole("status");
    expect(line.textContent).toBe("");
    rerender(<Controls {...props({ stopReason: "reached line 43" })} />);
    expect(screen.getByRole("status")).toBe(line);
    expect(line.textContent).toBe("reached line 43");
    // The hub takes the words away at the next step: nothing to say.
    rerender(<Controls {...props()} />);
    expect(screen.getByRole("status")).toBe(line);
    expect(line.textContent).toBe("");
    // What an assemble says is on the screen in the console: said here, and not shown.
    rerender(<Controls {...props({ assembleSaid: "Line 3: the text after ; runs" })} />);
    expect(screen.getByRole("status")).toBe(line);
    expect([line.textContent, line.className]).toEqual(["Line 3: the text after ; runs", "sr-only"]);
    // An error's alert says more, and the status keeps its place for later.
    rerender(<Controls {...props({ stopReason: "reached line 43", error: "memory fault" })} />);
    expect(screen.getByRole("status")).toBe(line);
    expect(line.textContent).toBe("");
  });

  // A repeat comes from the hub with a no-break space flipped on its end,
  // and the line is empty while the run to it goes.
  it("says a repeated stop again, and nothing again on a re-render", () => {
    const stop = "returned to fact at line 27";
    const { rerender } = render(<Controls {...props({ stopReason: stop })} />);
    const line = screen.getByRole("status");
    const changes = new MutationObserver(() => {});
    changes.observe(line, { childList: true, characterData: true, subtree: true });
    rerender(<Controls {...props({ stopReason: stop, canStepBack: false })} />);
    expect(changes.takeRecords()).toEqual([]);
    rerender(<Controls {...props({ isRunning: true })} />);
    expect(line.textContent).toBe("");
    rerender(<Controls {...props({ stopReason: `${stop}\u00a0` })} />);
    expect(line.textContent).toBe(`${stop}\u00a0`);
    expect(changes.takeRecords().length).toBeGreaterThan(0);
    changes.disconnect();
  });

  // The phone's status line sits above this row and says it first.
  it("leaves a read's wait to the phone's status line", () => {
    const stopped = { stopReason: "waiting for input", blocked: true };
    const { rerender } = render(<Controls {...props(stopped)} />);
    expect(screen.getByRole("status").textContent).toBe("waiting for input");
    rerender(<Controls {...props({ ...stopped, compact: true })} />);
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

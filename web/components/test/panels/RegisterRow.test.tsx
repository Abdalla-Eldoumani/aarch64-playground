import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { RegisterRow } from "@/components/panels/RegisterRow";

afterEach(() => {
  cleanup();
});

describe("RegisterRow", () => {
  it("renders the name, alias, and value columns", () => {
    render(<RegisterRow reg={0} name="x0" alias="arg0" value="0x0000000000000001" />);
    expect(screen.getByText("x0")).toBeTruthy();
    expect(screen.getByText("arg0")).toBeTruthy();
    expect(screen.getByText("0x0000000000000001")).toBeTruthy();
  });

  it("keeps the full value one hover away wherever the row wraps", () => {
    render(<RegisterRow reg={9} name="x9" value="81985529216486895" hex="0x0123456789abcdef" />);
    expect(screen.getByText("x9").parentElement!.title).toBe("x9: 0x0123456789abcdef");
  });

  it("drives the write flash and value tint from --changed when changed", () => {
    const { container } = render(<RegisterRow reg={2} name="x2" value="0x2a" changed />);
    // A write puts the whole row on the marker; nothing moves.
    expect(container.firstElementChild!.className).toContain("reg-now");
  });

  it("stays static (no flash class, no tint) when unchanged", () => {
    const { container } = render(<RegisterRow reg={3} name="x3" value="0x0" />);
    expect(container.firstElementChild!.className).not.toContain("reg-now");
  });
});

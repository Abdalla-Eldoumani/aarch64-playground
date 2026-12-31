import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Button } from "@/components/ui/Button";

afterEach(() => {
  cleanup();
});

describe("Button", () => {
  it("defaults type to button and forwards native attributes", () => {
    const onClick = vi.fn();
    render(
      <Button onClick={onClick} disabled aria-label="assemble">
        Assemble
      </Button>,
    );
    const button = screen.getByRole("button", { name: "assemble" }) as HTMLButtonElement;
    expect(button.type).toBe("button");
    expect(button.disabled).toBe(true);
  });

  it("draws its disabled state off the cyan fill instead of fading it", () => {
    // Half-faded colour read as live. Off is a dashed edge with no fill, which
    // the .button rule draws from the attribute (the browser pass checks the
    // paint), so no variant may say anything else about it.
    const css = readFileSync("app/globals.css", "utf8");
    const off = css.match(/\.button:disabled,\s*\.button\[aria-disabled="true"\] \{([^}]*)\}/)?.[1] ?? "";
    expect(off).toContain("1px dashed var(--soft)");
    expect(off).toContain("background: none");
    expect(off).toContain("color: var(--soft)");
    for (const variant of ["primary", "secondary", "ghost", "paper", "filled"] as const) {
      render(<Button variant={variant} disabled>off</Button>);
      const cls = screen.getByRole("button", { name: "off" }).className;
      expect(cls.split(" ")).toContain("button");
      expect(cls).not.toMatch(/opacity|disabled:/);
      cleanup();
    }
  });

  it("fires onClick when pressed", () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>go</Button>);
    fireEvent.click(screen.getByRole("button", { name: "go" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

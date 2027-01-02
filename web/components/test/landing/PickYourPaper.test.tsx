import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PickYourPaper } from "@/components/landing/PickYourPaper";
import { THEMES } from "@/lib/theme/themes";

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("PickYourPaper", () => {
  it("is the theme picker under its own heading, with every sheet's name and kind", () => {
    render(<PickYourPaper />);
    const group = screen.getByRole("radiogroup", { name: "Pick your paper" });
    const sheets = within(group).getAllByRole("radio");
    expect(sheets.map((sheet) => sheet.getAttribute("aria-label"))).toEqual(THEMES.map(({ name }) => name));
    for (const [at, { sheet }] of THEMES.entries()) expect(sheets[at].textContent).toContain(sheet);
  });

  it("puts the site on the sheet that is pressed", () => {
    render(<PickYourPaper />);
    fireEvent.click(screen.getByRole("radio", { name: "ember" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("ember");
    expect(screen.getByRole("radio", { name: "ember" }).getAttribute("aria-checked")).toBe("true");
  });
});

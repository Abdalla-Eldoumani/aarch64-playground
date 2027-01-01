// The layers beside the editor keep up with it: the drawing with its scrolling, and a scrollbar without a change of its
// size while it is measured.
import { useEffect, type ComponentProps } from "react";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RunDrawing } from "@/components/playground/RunDrawing";
import { showScrolled } from "@/components/playground/ScrollBar";

it("paints the run where the text came to, when the sheet got lower in the same moment", () => {
  const paintDrawing = vi.fn();
  const given = { lib: { paintDrawing }, drawn: {} } as unknown as Pick<ComponentProps<typeof RunDrawing>, "lib" | "drawn">;
  const topRef = { current: 0 };
  const scrolledRef = { current: () => {} };
  // As the editor does it, which stands before the drawing.
  const Text = ({ top }: { top: number }) => {
    useEffect(() => {
      topRef.current = top;
      scrolledRef.current();
    }, [top]);
    return null;
  };
  const sheet = (height: number, top: number) => (
    <>
      <Text top={top} />
      <RunDrawing {...given} done={0} isMoving={false} width={200} height={height} page={0} topRef={topRef} scrolledRef={scrolledRef} />
    </>
  );
  const { rerender } = render(sheet(400, 0));
  rerender(sheet(300, 100));
  expect(paintDrawing.mock.lastCall?.[2]).toMatchObject({ height: 300, top: 100 });
});

it("shows and hides a scrollbar after the editor has told of its size, and not meanwhile", async () => {
  const bar = document.createElement("div");
  const frame = () => new Promise(requestAnimationFrame);
  bar.hidden = true;
  showScrolled(bar, 0, 100, 300);
  expect(bar.hidden).toBe(true);
  await frame();
  expect(bar.hidden).toBe(false);
  showScrolled(bar, 0, 100, 300);
  showScrolled(bar, 0, 300, 300);
  await frame();
  expect(bar.hidden).toBe(true);
});

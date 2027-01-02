import { useMemo, type FocusEvent, type KeyboardEvent, type PointerEvent } from "react";
import type { PageRun } from "@/lib/playground/page-run";

const rowOf = (target: EventTarget) => (target instanceof Element ? target.closest<HTMLElement>("[data-reg]") : null);

/**
 * Pointing at a register's row, or standing on it, leaves only that register's
 * marks at full strength in the drawing. The arrow keys go from row to row once
 * the list has the focus, so that it stays one stop of the Tab key.
 */
export function usePointing(run: PageRun) {
  return useMemo(() => {
    const point = ({ target }: PointerEvent | FocusEvent) => {
      const register = parseInt(rowOf(target)?.dataset.reg ?? "", 10);
      run.point(Number.isNaN(register) ? null : register);
    };
    const leave = () => run.point(null);
    const move = (event: KeyboardEvent<HTMLElement>) => {
      const list = (event.target as HTMLElement).closest('[aria-label="register values"]');
      if (!list || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      const rows = [...list.querySelectorAll<HTMLElement>("[data-reg]")];
      const at = rows.indexOf(rowOf(event.target)!);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
      if (to === undefined || rows.length === 0) return;
      event.preventDefault();
      const row = rows[Math.max(0, Math.min(to, rows.length - 1))];
      row.tabIndex = -1;
      row.focus();
    };
    return { onPointerOver: point, onPointerLeave: leave, onFocus: point, onBlur: leave, onKeyDown: move };
  }, [run]);
}

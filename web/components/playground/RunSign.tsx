/** The signs on the run buttons, each on a field of 12 by 12. The playground's row and a frame's have the same. */
export const RUN = "M2.5 1v10l8-5z";
export const STEP = "M2.5 1v10l7-5zM9.4 1H11v10H9.4z";
export const BACK = "M9.5 1v10l-7-5zM1 1h1.6v10H1z";
export const RESET = "M6 2.2V.3L2.8 2.9 6 5.5V3.8a2.9 2.9 0 1 1-2.9 2.9H1.5A4.5 4.5 0 1 0 6 2.2z";
export const OVER = "M1 6.6C1.6 3 4 1.6 6 1.6s3.6 1.1 4.3 3.6l1.3-.5-1.3 3.3-3.2-1.5 1.5-.5C8.2 4.3 7.2 3.3 6 3.3s-2.8.9-3.3 3.6zM4.6 8.6h2.8V11H4.6z";
export const OUT = "M6 .8l3.4 3.8H7v4.2H5V4.6H2.6zM1.5 9.6h9v1.7h-9z";
export const CURSOR = "M1 1h1.7v10H1zM4 5h4V2.6L11.5 6 8 9.4V7H4z";

export function RunSign({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 12 12" className="h-[13px] w-[13px] flex-none fill-current" aria-hidden="true" focusable={false}>
      <path d={path} />
    </svg>
  );
}

import type { ReactNode } from "react";

export interface RegisterRowProps {
  /** As a recording numbers it: xN is N, sp 31, vN 32 + N. The pc has no number. */
  reg: number | "pc";
  /** "x0", "sp" or "pc". */
  name: string;
  /** What it is for or what the program calls it, such as "arg0", "fp" or "k_r". */
  alias?: string;
  value: string;
  /** All its bits, for the tooltip. */
  hex?: string;
  /** What a negative decimal's bits are without a sign, for the tooltip and a reader. */
  unsigned?: string | null;
  /** The last step wrote it. */
  changed?: boolean;
  /** A callee-saved register that a returning call left changed. */
  notPutBack?: boolean;
  /** Names the stack slot that the value points to, in the alias's place. */
  chip?: ReactNode;
}

const NOT_PUT_BACK = "a call changed it and did not put it back";

/** A register's name, with the quiet mark of one that a call left changed. */
export function RegisterName({ name, notPutBack = false }: Pick<RegisterRowProps, "name" | "notPutBack">) {
  return (
    <b
      className={notPutBack ? "underline decoration-pencil decoration-dashed underline-offset-2" : undefined}
      title={notPutBack ? NOT_PUT_BACK : undefined}
    >
      {name}
      {notPutBack && <span className="sr-only">, {NOT_PUT_BACK}</span>}
    </b>
  );
}

/** Room for a register's slot beside its value. A basis of zero claims no
 *  width, so the value never drops onto a line of its own; a size container, so
 *  the slot drops words when it is short. */
export const ChipBox = ({ children, isLast = false }: { children: ReactNode; isLast?: boolean }) => (
  <span className={`flex min-w-0 flex-[1_1_0%] overflow-x-clip [container-type:inline-size] ${isLast ? "justify-end" : ""}`}>{children}</span>
);

/** One register. A value too long for its column takes a line of its own. */
export function RegisterRow({ reg, name, alias, value, hex = value, unsigned, changed, notPutBack, chip }: RegisterRowProps) {
  return (
    <div data-reg={reg} title={`${name}: ${hex}${unsigned ? `, ${unsigned} unsigned` : ""}`} className={`reg ${changed ? "reg-now" : ""}`}>
      <RegisterName name={name} notPutBack={notPutBack} />
      {chip ? <ChipBox>{chip}</ChipBox> : alias && <small>{alias}</small>}
      <span className="reg-value">
        {value}
        {unsigned && <span className="sr-only">, {unsigned} unsigned</span>}
      </span>
    </div>
  );
}

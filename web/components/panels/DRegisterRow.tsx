import { RegisterRow } from "@/components/panels/RegisterRow";
import { fpRegisterText } from "@/lib/emulator/register-format";

/** One floating-point register. Decimal reads the raw bits as a double, or as
 *  a float when an `s` write left them. */
export interface DRegisterRowProps {
  /** Register index 0-31 (d0-d31). */
  index: number;
  /** Raw IEEE-754 bit pattern as "0x…" hex. */
  bitsHex: string;
  /** Show the raw hex instead of the decimal. */
  hexMode?: boolean;
  /** The last write was spelled `dN`: read the bits as a double even when
   *  only the low 32 are set. */
  asDouble?: boolean;
  changed?: boolean;
}

/** AAPCS64 aliases: d0-d7 carry float arguments and results; d8-d15 are
 *  callee-saved. The rest have no conventional alias. */
function fpAlias(index: number): string | undefined {
  if (index <= 7) return `arg${index}`;
  if (index <= 15) return "save";
  return undefined;
}

export function DRegisterRow({ index, bitsHex, hexMode = false, asDouble = false, changed }: DRegisterRowProps) {
  return (
    <RegisterRow
      reg={32 + index}
      name={`d${index}`}
      alias={fpAlias(index)}
      value={hexMode ? bitsHex : fpRegisterText(bitsHex, asDouble)}
      hex={bitsHex}
      changed={changed}
    />
  );
}

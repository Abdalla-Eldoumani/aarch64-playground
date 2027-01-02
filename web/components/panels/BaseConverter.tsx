"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  WIDTHS,
  type Rep,
  type Width,
  bitAt,
  fitsUnsigned,
  flipBit,
  formatHex,
  formatRep,
  parseRep,
  signBit,
  truncate,
} from "@/lib/asm/base-convert";
import {
  FLOAT_LAYOUT,
  type FloatClass,
  type FloatField,
  type FloatParseOutcome,
  type FloatWidth,
  classify,
  exactValue,
  fieldBinary,
  formatFloatField,
  isFloatWidth,
  parseFloatField,
  powerOfTwoForm,
} from "@/lib/asm/ieee754";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";
import { Segmented } from "@/components/ui/Segmented";

const STORE_KEY = "aarch64-playground:base-converter";

/** A part of the converter a link can open straight to. */
export type ConverterView = "octal" | "ieee754";

// The value and width survive tab switches and page moves the same way
// watches do: the student converts mid-step, checks memory, and comes back.
function loadStored(): { width: Width; bits: bigint } {
  const fallback = { width: 32 as Width, bits: 0n };
  const raw = safeGetItem(STORE_KEY);
  if (!raw) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const width = WIDTHS.find((w) => w === (parsed as { width?: unknown }).width);
    const hex = (parsed as { hex?: unknown }).hex;
    if (!width || typeof hex !== "string") return fallback;
    const outcome = parseRep("hex", hex, width);
    if (outcome.kind !== "ok") return fallback;
    return { width, bits: outcome.bits };
  } catch {
    return fallback;
  }
}

// A link to the float reading needs a width that has one. Widening
// zero-extends, so the stored pattern survives the move to 32.
function loadInitial(view?: ConverterView): { width: Width; bits: bigint } {
  const stored = loadStored();
  if (view === "ieee754" && !isFloatWidth(stored.width)) return { ...stored, width: 32 };
  return stored;
}

// `more` is said and not shown, where a field is narrow.
const FIELDS: Array<{ rep: Rep; label: string; more?: string; prefix?: string }> = [
  { rep: "unsigned", label: "unsigned" },
  { rep: "signed", label: "signed", more: " (two's complement)" },
  { rep: "hex", label: "hex", prefix: "0x" },
  { rep: "octal", label: "octal" },
  { rep: "binary", label: "binary" },
];

const FLOAT_FIELDS: Array<{ field: FloatField; label: string; prefix?: string }> = [
  { field: "sign", label: "sign" },
  { field: "exponent", label: "raw exponent" },
  { field: "unbiased", label: "unbiased exponent" },
  { field: "fraction", label: "fraction (hex)", prefix: "0x" },
  { field: "value", label: "value" },
];

// Each class in terms of the fields, so the reading states the rule
// instead of only naming it.
const CLASS_RULE: Record<FloatClass, (bias: number) => string> = {
  zero: () => "raw exponent and fraction all 0; the sign still counts",
  subnormal: (bias) => `raw exponent 0, so 0.fraction × 2^${1 - bias}, no hidden 1`,
  normal: (bias) => `1.fraction × 2^(raw exponent - ${bias})`,
  infinity: () => "raw exponent all 1s, fraction 0",
  "quiet NaN": () => "raw exponent all 1s, top fraction bit 1",
  "signalling NaN": () => "raw exponent all 1s, top fraction bit 0, rest not all 0",
};

// Register names the course maps widths onto; the title makes 32/64 read
// as w and x without widening the buttons.
const WIDTH_TITLES: Record<Width, string> = {
  8: "byte",
  16: "halfword",
  32: "word, a w register",
  64: "doubleword, an x register",
};

const FLOAT_TITLES: Record<FloatWidth, string> = {
  32: "single precision, an s register",
  64: "double precision, a d register",
};

const HINT = "type in any field, or click a bit to flip it";
const EMPTY = "empty; the other fields keep the last value until you type one";

const LABEL = "text-label text-soft";

/** In a low tab the readings share one row, each as wide as its longest number
 *  of 32 bits. */
const LOW_WIDTHS: Partial<Record<Rep, string>> = {
  unsigned: "w-[108px]",
  signed: "w-[117px]",
  hex: "w-[115px]",
  octal: "w-[117px]",
  binary: "w-[360px]",
};

interface Message {
  /** The field it belongs to, or "width" for a width switch. */
  key: string;
  text: string;
  /** An error refuses the text; a note accepts it and says how. */
  tone: "error" | "note";
}

/**
 * The bit pattern is the one value; every field is a view of it. A field keeps
 * its raw text until blur, so bad input gets a message while the last good
 * value stands.
 */
export function BaseConverter({
  className = "",
  isLow = false,
  view,
}: {
  className?: string;
  /** In a tab a few rows high: the bits in one row of the tab's width, every
   *  field right under them, and the words about them after that. */
  isLow?: boolean;
  /** Open at this part, as a link to it would: scrolled to and focused. */
  view?: ConverterView;
}) {
  const uid = useId();
  // Two reads of one blob: each initializer takes the field it owns.
  const [width, setWidth] = useState<Width>(() => loadInitial(view).width);
  const [bits, setBits] = useState<bigint>(() => loadInitial(view).bits);
  const [draft, setDraft] = useState<{ key: string; text: string } | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [focusBit, setFocusBit] = useState<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // storage full or blocked: the widget still works, it just won't persist
    safeSetItem(STORE_KEY, JSON.stringify({ width, hex: formatHex(bits, width) }));
  }, [bits, width]);

  useEffect(() => {
    // Opened from a link: bring the linked part into view and start the
    // keyboard there, the way following a plain #anchor does.
    const target = viewRef.current;
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "start" });
  }, []);

  useEffect(() => {
    // A refusal has to be seen: on a short phone screen the line under a
    // field near the bottom edge starts out of view. "nearest" leaves a
    // line that already shows exactly where it is.
    if (!message || message.key === "width") return;
    document
      .getElementById(`${uid}-${message.key}-message`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [message, uid]);

  const onFieldChange = useCallback(
    (key: string, text: string, outcome: FloatParseOutcome) => {
      setDraft({ key, text });
      if (outcome.kind === "ok" || outcome.kind === "rounded") setBits(outcome.bits);
      if (outcome.kind === "ok") {
        setMessage(null);
      } else if (outcome.kind === "empty") {
        setMessage({ key, text: EMPTY, tone: "error" });
      } else {
        const tone = outcome.kind === "rounded" ? "note" : "error";
        setMessage({ key, text: outcome.message, tone });
      }
    },
    [],
  );

  // Leaving a field snaps it back to the canonical formatting, so any
  // held-input message is resolved and clears with it.
  const onFieldBlur = useCallback(() => {
    setDraft(null);
    setMessage(null);
  }, []);

  const onWidthChange = useCallback(
    (next: Width) => {
      if (next === width) return;
      setDraft(null);
      if (!fitsUnsigned(bits, next)) {
        setBits(truncate(bits, next));
        setMessage({ key: "width", text: `didn't fit in ${next} bits; kept the low ${next}`, tone: "error" });
      } else {
        setMessage(null);
      }
      setFocusBit((f) => (f === null ? null : Math.min(f, next - 1)));
      setWidth(next);
    },
    [bits, width],
  );

  const onBitClick = useCallback(
    (index: number) => {
      setBits((b) => flipBit(b, index, width));
      setDraft(null);
      setMessage(null);
      setFocusBit(index);
    },
    [width],
  );

  // Roving tabindex over the bit grid: one tab stop, arrows walk the bits,
  // Home/End jump to the sign bit and bit 0, Enter/Space flip (native button).
  const tabbableBit = Math.min(focusBit ?? width - 1, width - 1);
  const moveFocus = useCallback((next: number) => {
    setFocusBit(next);
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-bit="${next}"]`)
      ?.focus();
  }, []);

  const onGridKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        moveFocus(Math.min(tabbableBit + 1, width - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        moveFocus(Math.max(tabbableBit - 1, 0));
      } else if (e.key === "Home") {
        e.preventDefault();
        moveFocus(width - 1);
      } else if (e.key === "End") {
        e.preventDefault();
        moveFocus(0);
      }
    },
    [moveFocus, tabbableBit, width],
  );

  const hexChars = formatHex(bits, width);
  const nibbles = Array.from({ length: width / 4 }, (_, g) => ({
    // Nibble 0 is the most significant; its bits run MSB-first left to right.
    indices: [3, 2, 1, 0].map((k) => width - 4 * (g + 1) + k),
    hexDigit: hexChars[g],
  }));
  const sign = signBit(bits, width);
  const widthOf = (rep: Rep) => {
    if (isLow && width <= 32) return LOW_WIDTHS[rep];
    if (rep !== "binary") return width === 64 ? "w-[225px]" : undefined;
    return { 8: undefined, 16: "w-[200px]", 32: "w-[385px]", 64: "w-[757px]" }[width];
  };

  // One labelled input with its own message line underneath, so a refusal
  // shows where the student is typing even when the panel is taller than
  // the screen. The message line is a live region that is always present
  // (empty when quiet), because a region inserted with its text is often
  // not announced.
  function fieldRow(spec: {
    key: string;
    label: string;
    more?: string;
    formatted: string;
    parse: (text: string) => FloatParseOutcome;
    prefix?: string;
    /** As wide as a number needs; a long pattern asks for more. */
    width?: string;
  }) {
    const id = `${uid}-${spec.key}`;
    const own = message?.key === spec.key ? message : null;
    const text = draft?.key === spec.key ? draft.text : spec.formatted;
    return (
      <div className={`flex max-w-full flex-col gap-0.5 ${spec.width ?? "w-[130px]"}`}>
        <label htmlFor={id} className={`${LABEL} ${isLow ? "leading-4" : ""}`}>
          {spec.label}
          {spec.more && <span className="sr-only">{spec.more}</span>}
        </label>
        <div className="flex items-center gap-1">
          {spec.prefix && (
            <span aria-hidden="true" className="font-mono text-label text-soft">
              {spec.prefix}
            </span>
          )}
          <input
            id={id}
            type="text"
            value={text}
            onChange={(e) => onFieldChange(spec.key, e.target.value, spec.parse(e.target.value))}
            onBlur={onFieldBlur}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            aria-invalid={own?.tone === "error" ? true : undefined}
            aria-describedby={`${id}-message`}
            className={`field field-code field-low min-w-0 ${isLow ? "!min-h-[30px] text-code" : "text-body"}`}
          />
        </div>
        <p
          id={`${id}-message`}
          role="status"
          className={`text-label ${own?.tone === "error" ? "text-pencil" : "text-soft"}`}
        >
          {own?.text}
        </p>
      </div>
    );
  }

  function floatReading(w: FloatWidth) {
    const { fractionBits, bias } = FLOAT_LAYOUT[w];
    const parts = fieldBinary(bits, w);
    const kind = classify(bits, w);
    const form = powerOfTwoForm(bits, w);
    const strip = [
      { name: "sign", bits: parts.sign, range: `bit ${w - 1}` },
      { name: "exponent", bits: parts.exponent, range: `bits ${w - 2}-${fractionBits}` },
      { name: "fraction", bits: parts.fraction, range: `bits ${fractionBits - 1}-0` },
    ];
    return (
      <>
        {/* The pattern cut where the hardware cuts it: the same three
            fields the inputs below edit, in binary. */}
        <div className={`flex max-w-[620px] gap-2 text-label ${isLow ? "order-1 w-full" : ""}`}>
          {strip.map((part) => (
            <div
              key={part.name}
              className={`flex flex-col gap-0.5 ${part.name === "fraction" ? "min-w-0 flex-1" : "shrink-0"}`}
            >
              <span className="leading-tight text-soft">
                {part.name}
                <br />
                {part.range}
              </span>
              <span
                className="flex-1 break-all rounded-sm border border-line px-1.5 py-1 font-mono"
              >
                {part.bits}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {FLOAT_FIELDS.map(({ field, label, prefix }) => (
            <div key={field} className="max-w-full">
              {fieldRow({
                key: `float-${field}`,
                label,
                prefix,
                width: field === "value" ? "w-[220px]" : w === 64 && field === "fraction" ? "w-[200px]" : undefined,
                formatted: formatFloatField(field, bits, w),
                parse: (text) => parseFloatField(field, text, bits, w),
              })}
            </div>
          ))}
        </div>

        <dl className={`flex flex-col gap-1.5 text-label ${isLow ? "order-1 w-full" : ""}`}>
          <div>
            <dt className={LABEL}>Class</dt>
            <dd>
              {kind}
              <span className="text-soft">: {CLASS_RULE[kind](bias)}</span>
            </dd>
          </div>
          {form && (
            <div>
              <dt className={LABEL}>Binary scientific</dt>
              <dd className="break-all font-mono">
                {form.significand} × 2^{form.power}
              </dd>
            </div>
          )}
          <div>
            <dt className={LABEL}>Exact value</dt>
            <dd className="break-all font-mono">{exactValue(bits, w)}</dd>
          </div>
        </dl>
      </>
    );
  }

  return (
    <div className={`tab-body ${isLow ? "flex flex-col !py-1" : ""} ${className}`}>
      <h2 className="sr-only">Base converter</h2>
      <div
        ref={gridRef}
        role="group"
        aria-label={`bit pattern, ${width} bits; arrow keys move, enter or space flips`}
        onKeyDown={onGridKeyDown}
        className={
          isLow
            ? "mb-1 flex flex-wrap gap-1.5 [@media(pointer:fine)]:grid [@media(pointer:fine)]:grid-cols-[repeat(4,minmax(0,113px))] [@media(pointer:fine)]:[@container(width>=624px)]:grid-cols-[repeat(8,minmax(0,113px))] [@media(pointer:fine)]:[@container(width>=900px)]:gap-x-3"
            : "mb-1.5 mt-1 flex flex-wrap gap-x-3 gap-y-2 [@media(pointer:coarse)]:gap-x-1.5"
        }
      >
        {nibbles.map((nibble) => (
          <span key={nibble.indices[0]} className="flex flex-col items-center gap-0.5">
            <span className="flex w-full gap-[3px] [@media(pointer:coarse)]:gap-px">
              {nibble.indices.map((i) => {
                const isSign = i === width - 1;
                const on = bitAt(bits, i) === 1;
                return (
                  <button
                    key={i}
                    type="button"
                    data-bit={i}
                    tabIndex={i === tabbableBit ? 0 : -1}
                    aria-pressed={on}
                    aria-label={isSign ? `sign bit ${i}` : `bit ${i}`}
                    title={isSign ? `sign bit ${i}` : `bit ${i}`}
                    onClick={() => onBitClick(i)}
                    onFocus={() => setFocusBit(i)}
                    className={`touch-target ${isLow ? "h-[30px] w-[26px] [@media(pointer:fine)]:w-auto [@media(pointer:fine)]:min-w-0 [@media(pointer:fine)]:flex-1" : "h-[34px] w-[26px]"} rounded-sm border font-mono text-body leading-none ${
                      on ? "border-hi bg-hi font-bold text-hi-ink" : "border-line hover:border-ink hover:bg-hover"
                    } ${isSign ? "border-t-[3px] border-t-ink" : ""}`}
                  >
                    {on ? 1 : 0}
                  </button>
                );
              })}
            </span>
            {/* The hex digit under each nibble: pack four bits, read one digit,
                the by-hand procedure the exams ask for. */}
            <span aria-hidden="true" className="font-mono text-value leading-4 text-soft">
              {nibble.hexDigit}
            </span>
          </span>
        ))}
      </div>

      {/* Where the bits take two lines of a low tab, a number comes first, to have one in sight. */}
      <div
        className={`flex flex-wrap gap-y-1 ${
          isLow
            ? `gap-x-2.5 [@container(width<624px)]:-order-1 ${width === 64 ? "[@media(max-height:780px)]:-order-1" : ""}`
            : "gap-x-4"
        }`}
      >
        <div className="flex flex-col gap-0.5">
          <span aria-hidden="true" className={`${LABEL} ${isLow ? "leading-4" : ""}`}>
            bits
          </span>
          <Segmented
            label="bit width"
            options={WIDTHS.map((w) => ({
              value: String(w),
              label: w,
              ariaLabel: `${w} bits, ${WIDTH_TITLES[w]}`,
              title: WIDTH_TITLES[w],
            }))}
            value={String(width)}
            onChange={(next) => onWidthChange(Number(next) as (typeof WIDTHS)[number])}
            className={`self-start ${isLow ? "[&>button]:min-h-7" : "[&>button]:min-h-8"}`}
          />
        </div>
        {FIELDS.map(({ rep, label, more, prefix }) => (
          <div
            key={rep}
            ref={rep === "octal" && view === "octal" ? viewRef : undefined}
            tabIndex={rep === "octal" && view === "octal" ? -1 : undefined}
            className="max-w-full scroll-mt-24"
          >
            {fieldRow({
              key: rep,
              label,
              more,
              prefix,
              width: widthOf(rep),
              formatted: formatRep(rep, bits, width),
              parse: (text) => parseRep(rep, text, width),
            })}
          </div>
        ))}
      </div>

      <p className={`mt-1 text-label text-soft ${isLow ? "order-1" : ""}`}>
        <span className={sign === 1 ? "font-semibold text-ink" : ""}>sign bit {sign}</span>
        {sign === 1 ? ": the signed reading goes negative" : ": signed and unsigned read the same"}
      </p>

      <p role="status" className={`min-h-[1.25em] text-label ${message?.key === "width" ? "text-pencil" : `text-soft ${isLow ? "order-1" : ""}`}`}>
        {message?.key === "width" ? message.text : HINT}
      </p>

      <div
        ref={view === "ieee754" ? viewRef : undefined}
        tabIndex={view === "ieee754" ? -1 : undefined}
        role="group"
        aria-labelledby={`${uid}-ieee`}
        className={`flex scroll-mt-24 gap-2 ${isLow ? "mt-1 flex-wrap gap-x-2.5" : "mt-2 flex-col border-t border-line pt-2"}`}
      >
        <h3 id={`${uid}-ieee`} className={`${LABEL} font-semibold ${isLow ? "w-[126px] leading-4" : ""}`}>
          IEEE-754 float
          {isFloatWidth(width) && (
            <span>, {FLOAT_TITLES[width]}</span>
          )}
        </h3>
        {isFloatWidth(width) ? (
          floatReading(width)
        ) : (
          <p className="text-soft">
            pick 32 or 64 bits to read this pattern as a float: 32 is a single (an s
            register), 64 a double (a d register)
          </p>
        )}
      </div>
    </div>
  );
}

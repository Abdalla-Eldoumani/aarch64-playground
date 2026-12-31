import type { Missed } from "@/lib/emulator/run-recorder";

/** What a recording or a seek made, where a test takes no miss. */
export function made<T>(answer: T | Missed): T {
  if (typeof answer === "string") throw new Error(`nothing was made: ${answer}`);
  return answer;
}

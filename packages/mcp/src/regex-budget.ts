/**
 * Time-bounded evaluation of caller-supplied regular expressions.
 *
 * propose_sensor (and mem_tried's one-shot sensor) compile a regex the CALLER wrote and run it on
 * text the caller also supplies (`bad_example`, the lesson body). A nested quantifier such as
 * `^(a+)+$` then backtracks exponentially, and because RegExp#test is synchronous it froze the whole
 * MCP server: every other tool call waited behind it (ReDoS, reported by Tongzhao Liu, 2026-12-10).
 *
 * A timer cannot interrupt a running RegExp: its callback only fires once the event loop is free.
 * V8's execution watchdog can. node:vm's `timeout` terminates the script, including the host
 * functions it calls, and throws ERR_SCRIPT_EXECUTION_TIMEOUT. So the regex work runs as a host
 * closure called from a one-line vm script. This bounds SYNCHRONOUS work only: a promise escapes it.
 */
import vm from "node:vm";

/** Total regex time one propose_sensor call may spend validating, across all its checks. */
export const REGEX_VALIDATION_BUDGET_MS = 2_000;
/** Ceiling for one `absent` text test during an AST scan (see `boundedRegexTest`). */
export const ABSENT_TEST_TIMEOUT_MS = 250;
/** Upper bounds on caller-supplied sensor text. Generous: real patterns stay under 200 chars. */
export const MAX_SENSOR_REGEX_LENGTH = 1_000;
export const MAX_SENSOR_EXAMPLE_LENGTH = 20_000;
/** The flags a JavaScript RegExp accepts. Duplicates and u+v are still refused by the constructor. */
export const SENSOR_REGEX_FLAGS = /^[dgimsuvy]{0,8}$/;

const sandbox: { run: (() => unknown) | undefined } = { run: undefined };
const context = vm.createContext(sandbox);
const script = new vm.Script("run()");

export type Bounded<T> = { ok: true; value: T } | { ok: false };

/** Run `fn` synchronously, terminating it after `timeoutMs`. Errors other than the timeout propagate. */
export function runWithin<T>(fn: () => T, timeoutMs: number): Bounded<T> {
  if (timeoutMs <= 0) return { ok: false };
  sandbox.run = fn;
  try {
    return { ok: true, value: script.runInContext(context, { timeout: Math.ceil(timeoutMs) }) as T };
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return { ok: false };
    throw err;
  } finally {
    sandbox.run = undefined;
  }
}

/**
 * A budget shared by every regex check of one validation: each `run` spends the time it took, and
 * a check that would overrun what is left is terminated. Total stall is bounded by `totalMs`.
 */
export function createRegexBudget(totalMs: number = REGEX_VALIDATION_BUDGET_MS): {
  run<T>(fn: () => T): Bounded<T>;
} {
  let remaining = totalMs;
  return {
    run<T>(fn: () => T): Bounded<T> {
      const started = performance.now();
      const out = runWithin(fn, remaining);
      // A timeout spends the whole budget. Subtracting the measured time is not enough: the
      // watchdog can fire a fraction of a millisecond before performance.now() has advanced the
      // full timeout, and that crumb would let the next check run.
      remaining = out.ok ? remaining - (performance.now() - started) : 0;
      return out;
    },
  };
}

/** `re.test(text)` bounded by `timeoutMs`; null when it did not finish in time. */
export function boundedRegexTest(re: RegExp, text: string, timeoutMs: number): boolean | null {
  const out = runWithin(() => re.test(text), timeoutMs);
  return out.ok ? out.value : null;
}

/** Why caller-supplied sensor text is refused before any regex runs, or null when it is acceptable. */
export function sensorInputLimitViolation(input: {
  kind?: string;
  pattern?: string;
  absent?: string;
  bad_example?: string;
  flags?: string;
}): string | null {
  const regexPattern = input.kind === undefined || input.kind === "regex" || input.kind === "command";
  if (regexPattern && (input.pattern?.length ?? 0) > MAX_SENSOR_REGEX_LENGTH) {
    return `\`pattern\` is ${input.pattern!.length} characters; the limit is ${MAX_SENSOR_REGEX_LENGTH}. A sensor pattern names one faulty shape: shorten it.`;
  }
  if ((input.absent?.length ?? 0) > MAX_SENSOR_REGEX_LENGTH) {
    return `\`absent\` is ${input.absent!.length} characters; the limit is ${MAX_SENSOR_REGEX_LENGTH}. It names one correct-usage marker: shorten it.`;
  }
  if ((input.bad_example?.length ?? 0) > MAX_SENSOR_EXAMPLE_LENGTH) {
    return `\`bad_example\` is ${input.bad_example!.length} characters; the limit is ${MAX_SENSOR_EXAMPLE_LENGTH}. Pass the few lines that show the mistake.`;
  }
  if (input.flags !== undefined && !SENSOR_REGEX_FLAGS.test(input.flags)) {
    return `\`flags\` must be JavaScript regex flags (d, g, i, m, s, u, v, y); got "${input.flags.slice(0, 20)}".`;
  }
  return null;
}

export function regexTimeoutGuidance(budgetMs: number = REGEX_VALIDATION_BUDGET_MS): string {
  return (
    `The regex did not finish within ${budgetMs}ms on the examples and anchored code, so it was not armed: ` +
    "it almost certainly backtracks catastrophically (nested or overlapping quantifiers such as (a+)+ or " +
    "(\\w|\\d)*). Rewrite it so each character can be matched only one way, then re-propose."
  );
}

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadMemoriesFromDir, resolveHaivePaths } from "@hivelore/core";
import type { HaiveContext } from "../src/context.js";
import { runAstSensorOnContent } from "../src/ast-sensors.js";
import {
  MAX_SENSOR_EXAMPLE_LENGTH,
  MAX_SENSOR_REGEX_LENGTH,
  REGEX_VALIDATION_BUDGET_MS,
  createRegexBudget,
  runWithin,
} from "../src/regex-budget.js";
import { memTried } from "../src/tools/mem-tried.js";
import { proposeSensor } from "../src/tools/propose-sensor.js";

/**
 * ReDoS in propose_sensor (reported by Tongzhao Liu, 2026-12-10): the caller writes the regex AND
 * the text it runs on, so `^(a+)+$` against "aaaa…!" used to freeze the whole MCP server. Every
 * check must now give up within the shared budget and refuse the sensor instead.
 */
const CATASTROPHIC = "^(a+)+$";
const RUNAWAY_INPUT = `${"a".repeat(40)}!`;
// Budget plus generous slack for a slow CI machine; the unbounded run takes minutes, not seconds.
const STALL_CEILING_MS = REGEX_VALIDATION_BUDGET_MS + 3_000;

describe("regex budget primitive", () => {
  it("terminates a runaway regex and propagates ordinary errors", () => {
    const started = performance.now();
    expect(runWithin(() => new RegExp(CATASTROPHIC).test(RUNAWAY_INPUT), 100)).toEqual({ ok: false });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(runWithin(() => /npm\s+publish/.test("npm publish"), 100)).toEqual({ ok: true, value: true });
    expect(() => runWithin(() => { throw new Error("boom"); }, 100)).toThrow("boom");
  });

  it("shares one budget across checks: once spent, later checks are refused", () => {
    const budget = createRegexBudget(100);
    expect(budget.run(() => new RegExp(CATASTROPHIC).test(RUNAWAY_INPUT)).ok).toBe(false);
    expect(budget.run(() => true).ok).toBe(false);
  });
});

describe("proposeSensor — caller-supplied regexes are time-bounded", () => {
  let workDir: string;
  let ctx: HaiveContext;
  let memoryId: string;
  const anchor = "src/pay.ts";

  beforeEach(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), "haive-redos-"));
    const paths = resolveHaivePaths(workDir);
    await mkdir(paths.haiveDir, { recursive: true });
    ctx = { paths };
    await mkdir(path.join(workDir, "src"), { recursive: true });
    await writeFile(path.join(workDir, anchor), "export const ok = 1;\n", "utf8");
    const tried = await memTried(
      {
        what: "a lesson to attach a sensor to",
        why_failed: "the sensor under test is what matters here",
        instead: "n/a",
        scope: "team",
        module: undefined,
        tags: [],
        paths: [anchor],
        author: undefined,
      },
      ctx,
    );
    memoryId = tried.id;
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  async function storedSensor() {
    const all = await loadMemoriesFromDir(ctx.paths.memoriesDir);
    return all.find(({ memory }) => memory.frontmatter.id === memoryId)?.memory.frontmatter.sensor;
  }

  async function timed<T>(fn: () => Promise<T>): Promise<{ out: T; ms: number }> {
    const started = performance.now();
    const out = await fn();
    return { out, ms: performance.now() - started };
  }

  it("kind=regex: refuses a catastrophic pattern instead of hanging, and writes nothing", async () => {
    const { out, ms } = await timed(() =>
      proposeSensor(
        {
          memory_id: memoryId,
          pattern: CATASTROPHIC,
          bad_example: RUNAWAY_INPUT,
          severity: "block",
          message: undefined,
          flags: undefined,
          paths: [],
        } as Parameters<typeof proposeSensor>[0],
        ctx,
      ),
    );
    expect(out.accepted).toBe(false);
    expect(out.reason).toBe("regex-timeout");
    expect(out.guidance).toMatch(/backtracks catastrophically/);
    expect(ms).toBeLessThan(STALL_CEILING_MS);
    expect(await storedSensor()).toBeUndefined();
  });

  it("kind=command: refuses a catastrophic guard pattern (the reported vector)", async () => {
    const { out, ms } = await timed(() =>
      proposeSensor(
        {
          memory_id: memoryId,
          kind: "command",
          pattern: CATASTROPHIC,
          bad_example: RUNAWAY_INPUT,
          message: "never run this",
          severity: "block",
          paths: [],
        } as Parameters<typeof proposeSensor>[0],
        ctx,
      ),
    );
    expect(out.reason).toBe("regex-timeout");
    expect(ms).toBeLessThan(STALL_CEILING_MS);
  });

  it("require_present: a catastrophic marker over the anchored file is refused", async () => {
    await writeFile(path.join(workDir, anchor), `${RUNAWAY_INPUT}\n`, "utf8");
    const { out, ms } = await timed(() =>
      proposeSensor(
        {
          memory_id: memoryId,
          pattern: CATASTROPHIC,
          flags: "m",
          require_present: true,
          severity: "block",
          paths: [],
        } as Parameters<typeof proposeSensor>[0],
        ctx,
      ),
    );
    expect(out.reason).toBe("regex-timeout");
    expect(ms).toBeLessThan(STALL_CEILING_MS);
  });

  it("mem_tried one-shot sensor: the attempt is saved, the runaway sensor is not armed", async () => {
    const { out, ms } = await timed(() =>
      memTried(
        {
          what: "another lesson",
          why_failed: "with a runaway one-shot sensor",
          instead: "n/a",
          scope: "team",
          module: undefined,
          tags: [],
          paths: [anchor],
          author: undefined,
          sensor: { kind: "regex", pattern: CATASTROPHIC, bad_example: RUNAWAY_INPUT, severity: "block" },
        } as Parameters<typeof memTried>[0],
        ctx,
      ),
    );
    expect(out.sensor_result?.accepted).toBe(false);
    expect(out.sensor_result?.reason).toBe("regex-timeout");
    expect(ms).toBeLessThan(STALL_CEILING_MS);
  });

  it("refuses oversized pattern, absent, bad_example and unknown flags before running anything", async () => {
    const base = { memory_id: memoryId, severity: "block", paths: [] };
    const cases = [
      { pattern: "a".repeat(MAX_SENSOR_REGEX_LENGTH + 1), bad_example: "a" },
      { pattern: "a", absent: "b".repeat(MAX_SENSOR_REGEX_LENGTH + 1), bad_example: "a" },
      { pattern: "a", bad_example: "a".repeat(MAX_SENSOR_EXAMPLE_LENGTH + 1) },
      { pattern: "a", bad_example: "a", flags: "ix" },
    ];
    for (const extra of cases) {
      const out = await proposeSensor({ ...base, ...extra } as Parameters<typeof proposeSensor>[0], ctx);
      expect(out.accepted, JSON.stringify(Object.keys(extra))).toBe(false);
      expect(out.reason).toBe("input-too-large");
    }
  });

  it("still accepts an ordinary discriminating sensor", async () => {
    const out = await proposeSensor(
      {
        memory_id: memoryId,
        pattern: "\\bdangerousCall\\(",
        bad_example: "dangerousCall(1);",
        severity: "block",
        flags: "i",
        paths: [],
      } as Parameters<typeof proposeSensor>[0],
      ctx,
    );
    expect(out.accepted).toBe(true);
    expect((await storedSensor())?.pattern).toBe("\\bdangerousCall\\(");
  });
});

describe("AST scan — a runaway `absent` text test is bounded", () => {
  it("falls back to the substring test instead of hanging", async () => {
    const started = performance.now();
    const scan = await runAstSensorOnContent({
      pattern: "foo($$$)",
      absent: "(a+)+$",
      content: `foo("${RUNAWAY_INPUT}");\nfoo("${RUNAWAY_INPUT}");\n`,
      filePath: "example.ts",
    });
    expect(performance.now() - started).toBeLessThan(STALL_CEILING_MS);
    expect(scan.status).toBe("ok");
    if (scan.status === "ok") expect(scan.matches.length).toBe(2);
  });
});

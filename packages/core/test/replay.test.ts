import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildFrontmatter,
  oracleFingerprint,
  replayCheckoutUnchanged,
  combineReplay,
  detectSensorWeakening,
  judgeReplaySide,
  renderReplayProof,
  unestablishedRedLine,
  selectCommandSensors,
  type Memory,
  type ReplayResult,
} from "../src/index.js";

const SHA_RED = "342a7c2223bbb26c37c2c28147c9633eeaa1878e";
const SHA_GREEN = "2603f0fb4c214f5bbc460e5beecf9e77347e2158";

describe("judgeReplaySide — tree contract (the runner's verdict decides)", () => {
  it("takes the runner's verdict and observations", () => {
    const r = judgeReplaySide("red", SHA_RED, "tree", {
      ran: true, exit_code: 0, output_tail: "",
      result_text: JSON.stringify({ verdict: "match", detail: "exit 2 + git-sync-uncommitted-changes", observations: { exit_code: 2 } }),
    });
    expect(r).toMatchObject({ side: "red", sha: SHA_RED, state: "match", detail: "exit 2 + git-sync-uncommitted-changes", observations: { exit_code: 2 } });
  });

  it("a silent runner is an execution_error, even when it exits 0 (the #11 lost-stdout case)", () => {
    const r = judgeReplaySide("green", SHA_GREEN, "tree", { ran: true, exit_code: 0, output_tail: "" });
    expect(r.state).toBe("execution_error");
    expect(r.detail).toContain("no verdict");
  });

  it("an unreadable or unknown verdict is an execution_error", () => {
    expect(judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 0, output_tail: "", result_text: "{not json" }).state).toBe("execution_error");
    expect(judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 0, output_tail: "", result_text: '{"verdict":"pass"}' }).state).toBe("execution_error");
  });

  it("a null/array verdict, or a runner that crashes after writing match, is an execution_error (Codex review)", () => {
    expect(judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 0, output_tail: "", result_text: "null" }).state).toBe("execution_error");
    expect(judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 0, output_tail: "", result_text: "[]" }).state).toBe("execution_error");
    const crashed = judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 1, output_tail: "Error: control failed", result_text: '{"verdict":"match"}' });
    expect(crashed.state).toBe("execution_error");
    expect(crashed.detail).toContain("exited 1 after writing its verdict");
  });

  it("a match from a runner with uncommitted changes is a working check, not a proof", () => {
    const side = (x: "red" | "green", sha: string) => ({ side: x, sha, state: "match" as const, detail: "" });
    const last = { memory_id: "m", state: "match" as const, red: side("red", SHA_RED), green: side("green", SHA_GREEN), at: "2026-12-11T00:00:00Z", contract: "tree" as const, runner: { sha: SHA_GREEN, working_copy: true }, oracle: { hash: "h" } };
    const line = renderReplayProof("m", { kind: "test", red_ref: SHA_RED }, last, SHA_GREEN, "h")!;
    expect(line).toMatch(/^Working-copy check, not a proof/);
    expect(line).not.toContain("Proven");
  });

  it("passes unavailable through (a missing precondition says nothing either way)", () => {
    const r = judgeReplaySide("red", SHA_RED, "tree", { ran: true, exit_code: 0, output_tail: "", result_text: '{"verdict":"unavailable","detail":"offline"}' });
    expect(r.state).toBe("unavailable");
  });
});

describe("judgeReplaySide — exit-code contract (legacy oracles)", () => {
  it("RED must fail on an assertion; GREEN must pass", () => {
    expect(judgeReplaySide("red", SHA_RED, "exit-code", { ran: true, exit_code: 1, output_tail: "expected 0 to be 2" }).state).toBe("match");
    expect(judgeReplaySide("green", SHA_GREEN, "exit-code", { ran: true, exit_code: 0, output_tail: "" }).state).toBe("match");
  });

  it("an oracle that passes on the incident does not catch it", () => {
    expect(judgeReplaySide("red", SHA_RED, "exit-code", { ran: true, exit_code: 0, output_tail: "" }).state).toBe("mismatch");
    expect(judgeReplaySide("green", SHA_GREEN, "exit-code", { ran: true, exit_code: 1, output_tail: "boom" }).state).toBe("mismatch");
  });

  it("a harness error on the GREEN side is an execution_error too, not a mismatch (Codex review)", () => {
    expect(judgeReplaySide("green", SHA_GREEN, "exit-code", { ran: true, exit_code: 1, output_tail: "No test files found", harness_error: true }).state).toBe("execution_error");
  });

  it("RED that stops on a missing name establishes no incident; GREEN with the same error is a mismatch", () => {
    const run = { ran: true, exit_code: 1, output_tail: "Node.js v24", missing_name: "TypeError: m.b is not a function" };
    const red = judgeReplaySide("red", SHA_RED, "exit-code", run);
    expect(red.state).toBe("execution_error");
    expect(red.detail).toContain("cause of the failure not established");
    expect(red.detail).toContain("m.b is not a function");
    expect(judgeReplaySide("green", SHA_GREEN, "exit-code", run).state).toBe("mismatch");
    // A structured scenario may confirm that this error IS the expected symptom.
    expect(judgeReplaySide("red", SHA_RED, "tree", { ...run, exit_code: 0, result_text: '{"verdict":"match"}' }).state).toBe("match");
  });

  it("a harness error, a timeout or a missing command proves nothing", () => {
    expect(judgeReplaySide("red", SHA_RED, "exit-code", { ran: true, exit_code: 1, output_tail: "Cannot find module", harness_error: true }).state).toBe("execution_error");
    expect(judgeReplaySide("red", SHA_RED, "exit-code", { ran: false, exit_code: null, timed_out: true, output_tail: "" }).state).toBe("execution_error");
  });
});

describe("unestablishedRedLine", () => {
  it("names the missing symbol in the runtimes we know", () => {
    const stack = Array.from({ length: 20 }, (_, i) => `    at frame${i} (node:internal:1:1)`).join("\n");
    expect(unestablishedRedLine(`[eval]:1\n\nTypeError: require(...).b is not a function\n${stack}\n\nNode.js v24`)).toBe("TypeError: require(...).b is not a function");
    for (const line of [
      "ReferenceError: cap is not defined", "E   AttributeError: module 'm' has no attribute 'cap'", "NameError: name 'cap' is not defined",
      "./cap_test.go:7:5: undefined: Cap", "Foo.java:3: error: cannot find symbol", "error[E0425]: cannot find function `cap` in this scope",
    ]) expect(unestablishedRedLine(`x\n${line}\ny`), line).toBeTruthy();
  });

  it("leaves real failures alone", () => {
    for (const out of [
      "AssertionError: expected 1 to be 2", "E       assert 1 == 2", "TypeError: Cannot read properties of undefined (reading 'id')", "exit 1", "",
    ]) expect(unestablishedRedLine(out), out).toBeUndefined();
  });

  it("an assertion next to a missing name establishes nothing (Codex review)", () => {
    for (const out of [
      "AssertionError: expected 1 to be 2\nTypeError: a is not a function", // another test failed
      "AssertionError: expected [Function] to not throw an error but 'TypeError: a is not a function' was thrown",
    ]) expect(unestablishedRedLine(out), out).toContain("a is not a function");
  });
});

describe("combineReplay", () => {
  const side = (state: ReplayResult["state"]) => ({ side: "red" as const, sha: SHA_RED, state, detail: "" });
  it("needs both sides to match; the worst state wins", () => {
    expect(combineReplay(side("match"), side("match"))).toBe("match");
    expect(combineReplay(side("match"), side("unavailable"))).toBe("unavailable");
    expect(combineReplay(side("mismatch"), side("unavailable"))).toBe("mismatch");
    expect(combineReplay(side("mismatch"), side("execution_error"))).toBe("execution_error");
  });
});

describe("renderReplayProof", () => {
  const sensor = { kind: "test", red_ref: SHA_RED, fix_ref: "b678d9a587eb47911b6bb2692d5e1cb70d817880", incident: "#11" };
  const ORACLE = "a".repeat(64);
  const last: ReplayResult = {
    memory_id: "m", state: "match", at: "2026-12-11T22:00:00.000Z", contract: "tree",
    red: { side: "red", sha: SHA_RED, state: "match", detail: "" },
    green: { side: "green", sha: SHA_GREEN, state: "match", detail: "" },
    oracle: { hash: ORACLE },
    runner: { sha: SHA_GREEN, working_copy: false },
  };

  it("says what the replay observed, never \"Proven\"; the incident stays declared, not confirmed", () => {
    expect(renderReplayProof("m", sensor, last, SHA_GREEN, ORACLE, true)).toBe(
      "Replayed 2026-12-11: the scenario reports the faulty behaviour at 342a7c2 and the expected one at HEAD, fix commit b678d9a. " +
      "The oracle tells the two revisions apart; incident declared, not independently confirmed: #11. " +
      "Scope: tracked files outside .ai/ unchanged since checkout 2603f0f; ignored, generated and external inputs not checked — rerun: hivelore sensors replay m",
    );
    expect(renderReplayProof("m", sensor, last, "f".repeat(40), ORACLE, true)).toContain("the expected one at 2603f0f");
  });

  it("a red/green pair with no declared incident is not called an incident proof (a new feature passes it too)", () => {
    const legacy: ReplayResult = {
      ...last, contract: "exit-code",
      red: { ...last.red, exit_code: 1 }, green: { ...last.green, exit_code: 0 },
    };
    const line = renderReplayProof("m", { kind: "test", red_ref: SHA_RED }, legacy, SHA_GREEN, ORACLE)!;
    expect(line).toBe(
      "Replayed 2026-12-11: fails at 342a7c2 (exit 1), passes at HEAD (exit 0). " +
      "The oracle tells the two revisions apart; no incident declared, so not an incident proof. " +
      "Scope: run inside each revision; installed dependencies and external inputs not checked — rerun: hivelore sensors replay m",
    );
    expect(line).not.toMatch(/proven/i);
  });

  it("a result recorded for another oracle, or with no fingerprint, is never shown as current", () => {
    expect(renderReplayProof("m", sensor, last, SHA_GREEN, "b".repeat(64))).toBe(
      "Replay of 2026-12-11 ran a different oracle (the command, scenario or red revision changed since), so it no longer applies — rerun: hivelore sensors replay m",
    );
    expect(renderReplayProof("m", sensor, last, SHA_GREEN, undefined)).toContain("ran a different oracle");
    const { oracle: _drop, ...old } = last;
    expect(renderReplayProof("m", sensor, old, SHA_GREEN, ORACLE)).toBe(
      "Replay of 2026-12-11 predates oracle fingerprints: it may have run another command or scenario, so it is not shown as current — rerun: hivelore sensors replay m",
    );
  });

  it("a replay of another red revision than the configured one does not apply (Codex review)", () => {
    const other: ReplayResult = { ...last, red: { ...last.red, sha: "9".repeat(40) } };
    expect(renderReplayProof("m", sensor, other, SHA_GREEN, ORACLE, true)).toBe(
      "Replay of 2026-12-11 tested another red revision (9999999) than the configured one (342a7c2), so it does not apply — rerun: hivelore sensors replay m",
    );
  });

  it("a symbolic red_ref that moved, or no longer resolves, makes the result history (Codex review of 20ebd44)", () => {
    const branchSensor = { ...sensor, red_ref: "incident-branch" };
    expect(renderReplayProof("m", branchSensor, last, SHA_GREEN, ORACLE, true, SHA_RED)).toContain("Replayed 2026-12-11");
    expect(renderReplayProof("m", branchSensor, last, SHA_GREEN, ORACLE, true, "9".repeat(40))).toBe(
      "Replay of 2026-12-11 tested another red revision (342a7c2) than the configured one (9999999), so it does not apply — rerun: hivelore sensors replay m",
    );
    expect(renderReplayProof("m", branchSensor, last, SHA_GREEN, ORACLE, true, null)).toBe(
      "Replay of 2026-12-11 tested red revision 342a7c2, but the configured red_ref (incident-branch) does not resolve here, so it is history only — rerun: hivelore sensors replay m",
    );
  });

  it("tree contract: once the checkout changed outside .ai/, freshness is unknown (a runner may read any file)", () => {
    for (const fresh of [false, undefined]) {
      expect(renderReplayProof("m", sensor, last, SHA_GREEN, ORACLE, fresh)).toBe(
        "Replay of 2026-12-11 (match) ran from checkout 2603f0f; files outside .ai/ changed since, so whether it still holds is unknown — rerun: hivelore sensors replay m",
      );
    }
  });

  it("reports a failed replay with the failing side", () => {
    const bad: ReplayResult = { ...last, state: "mismatch", green: { ...last.green, state: "mismatch", detail: "the oracle fails after the fix" } };
    expect(renderReplayProof("m", sensor, bad, SHA_GREEN, ORACLE, true)).toBe(
      "Replay mismatch (2026-12-11), green side: the oracle fails after the fix — rerun: hivelore sensors replay m",
    );
  });

  it("without a replay here: the recorded revision, or what arming recorded, or nothing", () => {
    expect(renderReplayProof("m", sensor, undefined, SHA_GREEN)).toContain("Red revision recorded: 342a7c2, fix commit b678d9a; not replayed");
    expect(renderReplayProof("m", { kind: "test", red_proven: true }, undefined, SHA_GREEN)).toBe(
      "Recorded at arming: the oracle failed on the red revision (revision not kept, cannot be replayed)",
    );
    expect(renderReplayProof("m", { kind: "test" }, undefined, SHA_GREEN)).toBeUndefined();
    expect(renderReplayProof("m", { kind: "regex", red_ref: SHA_RED }, undefined, SHA_GREEN)).toBeUndefined();
  });
});

describe("oracleFingerprint / replayCheckoutUnchanged", () => {
  it("changes with the command, the red revision, the contract and the timeout", () => {
    const tree = { kind: "test" as const, command: "node scripts/run.mjs", replay_contract: "tree" as const, red_ref: SHA_RED };
    const base = oracleFingerprint(tree).hash;
    expect(oracleFingerprint({ ...tree }).hash).toBe(base);
    expect(oracleFingerprint({ ...tree, command: "node -e 'process.exit(0)'" }).hash).not.toBe(base);
    expect(oracleFingerprint({ ...tree, red_ref: SHA_GREEN }).hash).not.toBe(base);
    expect(oracleFingerprint({ ...tree, replay_contract: undefined }).hash).not.toBe(base);
    expect(oracleFingerprint({ ...tree, timeout_ms: 5 }).hash).not.toBe(base);
  });

  it("the checkout is unchanged only while nothing outside .ai/ differs from the runner's commit", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hivelore-oracle-"));
    const git = (args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    try {
      git(["init", "-q", "-b", "main"]); git(["config", "user.email", "t@example.com"]); git(["config", "user.name", "T"]);
      await mkdir(path.join(root, "scripts"), { recursive: true });
      await writeFile(path.join(root, "scripts/run.cjs"), "require('./target');\n");
      await writeFile(path.join(root, "scripts/target.js"), "module.exports = 1;\n");
      git(["add", "."]); git(["commit", "-qm", "runner"]);
      const sha = git(["rev-parse", "HEAD"]);
      expect(await replayCheckoutUnchanged(root, sha)).toBe(true);
      await mkdir(path.join(root, ".ai"), { recursive: true });
      await writeFile(path.join(root, ".ai/note.md"), "x\n");
      expect(await replayCheckoutUnchanged(root, sha)).toBe(true);
      // The extensionless dependency of the review case: any file outside .ai/ counts.
      await writeFile(path.join(root, "scripts/target.js"), "module.exports = 2;\n");
      expect(await replayCheckoutUnchanged(root, sha)).toBe(false);
      git(["commit", "-qam", "change the dependency"]);
      expect(await replayCheckoutUnchanged(root, sha)).toBe(false);
      expect(await replayCheckoutUnchanged(root, git(["rev-parse", "HEAD"]))).toBe(true);
      await writeFile(path.join(root, "scripts/new.js"), "1\n");
      expect(await replayCheckoutUnchanged(root, git(["rev-parse", "HEAD"]))).toBe(false);
      expect(await replayCheckoutUnchanged(root, undefined)).toBe(false);
      expect(await replayCheckoutUnchanged(root, "f".repeat(40))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("replay_only sensors stay out of the commit gate", () => {
  const memory = (replayOnly: boolean): Memory => {
    const fm = buildFrontmatter({ type: "gotcha", slug: replayOnly ? "replay" : "gate", scope: "team", status: "validated" });
    return {
      frontmatter: {
        ...fm,
        anchor: { ...fm.anchor, paths: ["src/a.ts"] },
        sensor: {
          kind: "test", command: "npm test", message: "m", severity: "warn", paths: [], autogen: false, last_fired: null,
          ...(replayOnly ? { replay_only: true } : {}),
        },
      },
      body: "# T",
    };
  };
  it("selectCommandSensors skips them", () => {
    const ids = selectCommandSensors([memory(true), memory(false)], ["src/a.ts"]).map((s) => s.memory_id);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toContain("gate");
  });

  it("marking an existing sensor replay_only is a reviewed weakening; a new replay-only sensor is not", () => {
    const existing = [
      "diff --git a/.ai/memories/team/x.md b/.ai/memories/team/x.md",
      "--- a/.ai/memories/team/x.md",
      "+++ b/.ai/memories/team/x.md",
      "@@ -10,3 +10,4 @@",
      " sensor:",
      "   kind: test",
      "   command: npm test",
      "+  replay_only: true",
    ].join("\n");
    expect(detectSensorWeakening(existing).map((w) => w.change)).toEqual(["gate-removed"]);
    const added = [
      "diff --git a/.ai/memories/team/y.md b/.ai/memories/team/y.md",
      "--- a/.ai/memories/team/y.md",
      "+++ b/.ai/memories/team/y.md",
      "@@ -10,0 +10,4 @@",
      "+sensor:",
      "+  kind: test",
      "+  command: node scripts/replay/x.mjs",
      "+  replay_only: true",
    ].join("\n");
    expect(detectSensorWeakening(added)).toEqual([]);
  });
});

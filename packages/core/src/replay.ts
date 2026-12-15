/**
 * Replayable oracles — the pure half of `hivelore sensors replay`.
 *
 * A shell/test sensor that records `red_ref` (the revision where the faulty behaviour exists) can be
 * replayed on demand: the oracle must FAIL there and PASS on the revision under test (HEAD by
 * default). That turns "a test is routed to this lesson" into "this oracle tells the revision
 * before the fix from the one after", re-checkable by the next agent in one command. It does not
 * by itself establish an incident: a new feature fails before and passes after just the same.
 *
 * Four outcomes, kept distinct on purpose (pilot of field reports #8/#9/#11, 2026-12-11):
 * - match           the scenario ran and saw what was expected on that side;
 * - mismatch        it ran and saw something else (the proof does not hold);
 * - unavailable     the revision or a precondition could not be obtained (says nothing either way);
 * - execution_error the runner itself broke — no verdict, empty or unreadable output. A silent
 *                   runner is never read as a pass (the #11 test lost its stdout and reported
 *                   "Unexpected end of JSON input").
 *
 * Core stays pure: the CLI creates worktrees and runs commands, then calls these functions.
 */

import { UNESTABLISHED_RED } from "./sensors.js";

export type ReplaySide = "red" | "green";
export type ReplayState = "match" | "mismatch" | "unavailable" | "execution_error";

export interface ReplayRunObservation {
  /** The command ran to completion (false = could not start, or timed out). */
  ran: boolean;
  exit_code: number | null;
  timed_out?: boolean;
  /** Last lines of output, for the reader — never parsed for the verdict except harness errors. */
  output_tail: string;
  /** Raw text of the `HIVELORE_REPLAY_RESULT` file, when the runner wrote one. */
  result_text?: string;
  /** The runner's output looks like a harness failure (module not found, no tests…), not an assertion. */
  harness_error?: boolean;
  /** The output names a symbol missing from this revision: the cause of the failure is not established (see `unestablishedRedLine`). */
  missing_name?: string;
}

export interface ReplaySideResult {
  side: ReplaySide;
  /** Full SHA actually tested on this side. */
  sha: string;
  state: ReplayState;
  detail: string;
  observations?: Record<string, unknown>;
  /** Exit-code contract: the oracle's exit code on this side, as observed (null = did not finish). */
  exit_code?: number | null;
}

export interface ReplayResult {
  memory_id: string;
  state: ReplayState;
  red: ReplaySideResult;
  green: ReplaySideResult;
  /** ISO time of the replay. */
  at: string;
  contract: "tree" | "exit-code";
  /**
   * Tree contract only: the checkout the runner ran from. `working_copy` = uncommitted changes
   * outside `.ai/`, or in the memory file that supplies the command — the runner (or the command
   * actually run) may not be the committed one, so the result is a working check, never a proof.
   */
  runner?: { sha: string; working_copy: boolean };
  /**
   * What was executed (see oracle-fingerprint.ts). A result whose fingerprint differs from the
   * oracle's current one is history about another oracle, never the current proof. Absent on
   * results written before 0.69.3.
   */
  oracle?: { hash: string };
}

const VERDICTS = new Set(["match", "mismatch", "unavailable"]);

/** Where the last replay of a memory's sensor is kept (runtime dir: gitignored proof state, not team knowledge). */
export function replayResultFile(runtimeDir: string, memoryId: string): string {
  return `${runtimeDir.replace(/[\\/]+$/, "")}/replays/${memoryId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

/** What a side expects from a plain exit-code oracle: RED fails, GREEN passes. */
export function expectedOutcome(side: ReplaySide): "fail" | "pass" {
  return side === "red" ? "fail" : "pass";
}

/**
 * Judge one side of a replay.
 * - contract "tree": the runner's JSON verdict decides; a missing or unreadable verdict is an
 *   execution_error even when the process exited 0.
 * - contract "exit-code" (legacy oracles): RED must fail on an assertion (a harness error proves
 *   nothing), GREEN must exit 0.
 */
export function judgeReplaySide(
  side: ReplaySide,
  sha: string,
  contract: "tree" | "exit-code",
  run: ReplayRunObservation,
): ReplaySideResult {
  const base = { side, sha };
  if (!run.ran) {
    return { ...base, state: "execution_error", detail: run.timed_out ? "the runner timed out" : `the runner could not start: ${run.output_tail || "no output"}` };
  }
  if (contract === "tree") {
    const text = run.result_text?.trim();
    if (!text) {
      return { ...base, state: "execution_error", detail: `no verdict written to HIVELORE_REPLAY_RESULT (exit ${run.exit_code ?? "?"})${run.output_tail ? ` — ${lastLine(run.output_tail)}` : ""}` };
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      return { ...base, state: "execution_error", detail: "the verdict in HIVELORE_REPLAY_RESULT is not valid JSON" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...base, state: "execution_error", detail: "the verdict in HIVELORE_REPLAY_RESULT must be a JSON object" };
    }
    // A runner that wrote a verdict and then crashed did not finish its own checks (controls run
    // after the observation): its verdict is not trusted.
    if (run.exit_code !== 0) {
      return { ...base, state: "execution_error", detail: `the runner exited ${run.exit_code} after writing its verdict${run.output_tail ? ` — ${lastLine(run.output_tail)}` : ""}` };
    }
    const verdict = (parsed as { verdict?: unknown }).verdict;
    if (typeof verdict !== "string" || !VERDICTS.has(verdict)) {
      return { ...base, state: "execution_error", detail: `verdict must be match, mismatch or unavailable (got ${JSON.stringify(verdict)})` };
    }
    const observations = (parsed as { observations?: unknown }).observations;
    const detail = typeof (parsed as { detail?: unknown }).detail === "string" ? (parsed as { detail: string }).detail : verdict;
    return {
      ...base,
      state: verdict as ReplayState,
      detail,
      ...(observations && typeof observations === "object" ? { observations: observations as Record<string, unknown> } : {}),
    };
  }
  const passed = run.exit_code === 0;
  const withExit = (r: ReplaySideResult): ReplaySideResult => ({ ...r, exit_code: run.exit_code });
  // A harness failure (no tests found, module missing) is not an assertion, on either side.
  if (!passed && run.harness_error) {
    return withExit({ ...base, state: "execution_error", detail: `the oracle errored before its assertion — ${lastLine(run.output_tail)}` });
  }
  if (side === "green") {
    return withExit(passed
      ? { ...base, state: "match", detail: "the oracle passes" }
      : { ...base, state: "mismatch", detail: `the oracle fails after the fix — ${lastLine(run.output_tail) || `exit ${run.exit_code}`}` });
  }
  if (passed) return withExit({ ...base, state: "mismatch", detail: "the oracle PASSES on the red revision — it does not tell the revisions apart" });
  if (run.missing_name) return withExit({ ...base, state: "execution_error", detail: `${UNESTABLISHED_RED} — ${run.missing_name}` });
  return withExit({ ...base, state: "match", detail: `the oracle fails on the red revision — ${lastLine(run.output_tail) || `exit ${run.exit_code}`}` });
}

const SEVERITY: Record<ReplayState, number> = { match: 0, unavailable: 1, mismatch: 2, execution_error: 3 };

/** Both sides must match; otherwise the worst state wins (an execution error hides any verdict). */
export function combineReplay(red: ReplaySideResult, green: ReplaySideResult): ReplayState {
  return SEVERITY[red.state] >= SEVERITY[green.state] ? red.state : green.state;
}

/** The sensor fields a proof line needs. */
export interface ReplayProofSensor {
  kind: string;
  red_proven?: boolean;
  red_ref?: string;
  fix_ref?: string;
  incident?: string;
}

/**
 * One line for `why` / `ci why`: what the last replay observed, and how to re-check it.
 * Returns undefined for sensors that carry no replayable evidence.
 *
 * Wording rule (workstream 3, 2026-12-14): a test that fails before a commit and passes after it
 * shows that the oracle tells the two revisions apart. A new feature does exactly the same, since
 * its behaviour did not exist yet: 4 of the 6 red/green pairs drawn there were `feat:` commits.
 * So a replay is never called an incident proof. A declared `incident` is shown as declared;
 * nothing here can confirm it independently.
 *
 * `currentOracle` is the fingerprint of the oracle as it would run now. A stored result recorded
 * for another fingerprint, or with none, is history about some oracle, not the current one.
 * `checkoutUnchanged` (tree contract): the trusted checkout still matches the runner's commit
 * outside `.ai/`; otherwise the runner or a file it reads may have changed, so freshness is unknown.
 * Even then a match is a dated observation whose scope is stated: ignored, generated and external
 * inputs can change under a clean checkout (Codex review of 20ebd44).
 * `configuredRedSha`: what `red_ref` resolves to now (null: it does not resolve). A moved branch
 * used as `red_ref` makes the stored result history. Undefined: the caller did not resolve it, and
 * only a hexadecimal `red_ref` can be compared.
 */
export function renderReplayProof(
  memoryId: string,
  sensor: ReplayProofSensor,
  last: ReplayResult | undefined,
  headSha: string | undefined,
  currentOracle?: string,
  checkoutUnchanged?: boolean,
  configuredRedSha?: string | null,
): string | undefined {
  if (sensor.kind !== "shell" && sensor.kind !== "test") return undefined;
  const short = (sha: string): string => sha.slice(0, 7);
  const rerun = `rerun: hivelore sensors replay ${memoryId}`;
  const fix = sensor.fix_ref ? `, fix commit ${short(sensor.fix_ref)}` : "";
  const incident = sensor.incident
    ? `; incident declared, not independently confirmed: ${sensor.incident}`
    : "; no incident declared, so not an incident proof";
  if (last) {
    const date = last.at.slice(0, 10);
    if (!last.oracle) {
      return `Replay of ${date} predates oracle fingerprints: it may have run another command or scenario, so it is not shown as current — ${rerun}`;
    }
    if (currentOracle === undefined || last.oracle.hash !== currentOracle) {
      return `Replay of ${date} ran a different oracle (the command, scenario or red revision changed since), so it no longer applies — ${rerun}`;
    }
    if (sensor.red_ref) {
      if (configuredRedSha === null) {
        return `Replay of ${date} tested red revision ${short(last.red.sha)}, but the configured red_ref (${sensor.red_ref}) does not resolve here, so it is history only — ${rerun}`;
      }
      const configured = configuredRedSha ?? (/^[0-9a-f]{7,40}$/i.test(sensor.red_ref) ? sensor.red_ref : undefined);
      if (configured && !last.red.sha.toLowerCase().startsWith(configured.toLowerCase())) {
        return `Replay of ${date} tested another red revision (${short(last.red.sha)}) than the configured one (${short(configured)}), so it does not apply — ${rerun}`;
      }
    }
    const where = headSha && last.green.sha === headSha ? "HEAD" : short(last.green.sha);
    if (last.state === "match" && last.runner?.working_copy) {
      return `Working-copy check, not a proof (runner had uncommitted changes): failed at ${short(last.red.sha)}, passed at ${where} (${date}) — commit the runner, then ${rerun}`;
    }
    if (last.contract === "tree" && checkoutUnchanged !== true) {
      const from = last.runner?.sha ? ` from checkout ${short(last.runner.sha)}` : "";
      return `Replay of ${date} (${last.state.replace("_", " ")}) ran${from}; files outside .ai/ changed since, so whether it still holds is unknown — ${rerun}`;
    }
    if (last.state === "match") {
      const observed = last.contract === "tree"
        ? `the scenario reports the faulty behaviour at ${short(last.red.sha)} and the expected one at ${where}`
        : `fails at ${short(last.red.sha)}${exitNote(last.red)}, passes at ${where}${exitNote(last.green)}`;
      const scope = last.contract === "tree"
        ? `Scope: tracked files outside .ai/ unchanged since checkout ${short(last.runner?.sha ?? "")}; ignored, generated and external inputs not checked`
        : "Scope: run inside each revision; installed dependencies and external inputs not checked";
      return `Replayed ${date}: ${observed}${fix}. The oracle tells the two revisions apart${incident}. ${scope} — ${rerun}`;
    }
    const failing = last.red.state !== "match" ? last.red : last.green;
    return `Replay ${last.state.replace("_", " ")} (${date}), ${failing.side} side: ${failing.detail} — ${rerun}`;
  }
  // Only a revision, no verdict yet: name it without claiming what it shows.
  if (sensor.red_ref) return `Red revision recorded: ${short(sensor.red_ref)}${fix}; not replayed on this checkout — ${rerun}`;
  if (sensor.red_proven) return "Recorded at arming: the oracle failed on the red revision (revision not kept, cannot be replayed)";
  return undefined;
}

function exitNote(side: ReplaySideResult): string {
  return typeof side.exit_code === "number" ? ` (exit ${side.exit_code})` : "";
}

function lastLine(text: string): string {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return (lines[lines.length - 1] ?? "").slice(0, 200);
}

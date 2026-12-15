/**
 * Executes `hivelore sensors replay`: run a shell/test oracle on the incident revision (RED) and
 * on the revision under test (GREEN), each in a scratch worktree, and judge both sides with the
 * pure functions in core (`judgeReplaySide`, `combineReplay`).
 *
 * Two contracts (see `replay_contract` in the sensor schema):
 * - legacy: the command runs INSIDE the worktree; exit code decides. The test must exist at the
 *   incident revision, which a test added with the fix usually does not.
 * - "tree": the command runs from the trusted checkout with HIVELORE_REPLAY_TREE pointing at the
 *   worktree, so the scenario versioned with the fix judges the pre-fix code; the runner writes
 *   `{ "verdict": "match" | "mismatch" | "unavailable", "detail"?, "observations"? }` to
 *   HIVELORE_REPLAY_RESULT. HIVELORE_REPLAY_EXPECT says what a match means on this side.
 */
import { execFile } from "node:child_process";
import { existsSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  combineReplay,
  expectedOutcome,
  isHarnessErrorOutput,
  unestablishedRedLine,
  judgeReplaySide,
  oracleFingerprint,
  replayResultFile,
  scrubbedCommandEnv,
  type HaivePaths,
  type ReplayResult,
  type ReplayRunObservation,
  type ReplaySide,
  type ReplaySideResult,
  type Sensor,
} from "@hivelore/core";

const exec = promisify(execFile);
export const REPLAY_DEFAULT_TIMEOUT_MS = 600_000;

async function git(root: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd: root, maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim();
}

/** Full SHA of a ref, or undefined when it does not resolve to a commit here. */
export async function resolveCommit(root: string, ref: string): Promise<string | undefined> {
  try {
    return await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    return undefined;
  }
}

function tail(text: string): string {
  return text.split("\n").map((l) => l.trimEnd()).filter(Boolean).slice(-15).join("\n").slice(0, 2000);
}

async function runSide(
  root: string,
  memoryId: string,
  sensor: Sensor,
  side: ReplaySide,
  ref: string,
): Promise<ReplaySideResult> {
  const contract = sensor.replay_contract === "tree" ? "tree" : "exit-code";
  const sha = await resolveCommit(root, ref);
  if (!sha) return { side, sha: ref, state: "unavailable", detail: `revision ${ref} is not in this clone (fetch it, or deepen a shallow clone)` };
  const scratch = await mkdtemp(path.join(os.tmpdir(), `hivelore-replay-${side}-`));
  const worktree = path.join(scratch, "tree");
  const resultFile = path.join(scratch, "result.json");
  let added = false;
  try {
    try {
      await git(root, ["worktree", "add", "--detach", worktree, sha]);
      added = true;
    } catch (err) {
      return { side, sha, state: "unavailable", detail: `could not check out ${sha.slice(0, 7)}: ${String((err as { stderr?: string }).stderr ?? err).slice(0, 200)}` };
    }
    if (contract === "exit-code") {
      // A bare worktree has no dependencies; reuse the checkout's (same as `sensors propose --red-ref`).
      const mainModules = path.join(root, "node_modules");
      const wtModules = path.join(worktree, "node_modules");
      if (existsSync(mainModules) && !existsSync(wtModules)) {
        try { symlinkSync(mainModules, wtModules, "dir"); } catch { /* the run will tell */ }
      }
    }
    const run = await runCommand(sensor.command!.trim(), contract === "tree" ? root : worktree, {
      ...scrubbedCommandEnv(process.env),
      HIVELORE_SENSOR: "replay",
      HIVELORE_REPLAY_MEMORY: memoryId,
      HIVELORE_REPLAY_SIDE: side,
      HIVELORE_REPLAY_EXPECT: expectedOutcome(side),
      HIVELORE_REPLAY_SHA: sha,
      HIVELORE_REPLAY_TREE: worktree,
      HIVELORE_REPLAY_RESULT: resultFile,
    }, sensor.timeout_ms ?? REPLAY_DEFAULT_TIMEOUT_MS);
    if (existsSync(resultFile)) run.result_text = await readFile(resultFile, "utf8").catch(() => "");
    return judgeReplaySide(side, sha, contract, run);
  } finally {
    if (added) await git(root, ["worktree", "remove", "--force", worktree]).catch(() => {});
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
    if (added) await git(root, ["worktree", "prune"]).catch(() => {});
  }
}

async function runCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ReplayRunObservation> {
  try {
    const { stdout, stderr } = await exec("bash", ["-c", command], { cwd, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    return { ran: true, exit_code: 0, output_tail: tail(`${stdout}\n${stderr}`) };
  } catch (err) {
    const e = err as { code?: unknown; killed?: boolean; signal?: string; stdout?: string; stderr?: string };
    const output = tail(`${e.stdout ?? ""}\n${e.stderr ?? ""}`);
    if (e.killed || e.signal === "SIGTERM") return { ran: false, exit_code: null, timed_out: true, output_tail: output };
    if (typeof e.code !== "number") return { ran: false, exit_code: null, output_tail: output || String(err) };
    if (e.code === 126 || e.code === 127) return { ran: false, exit_code: e.code, output_tail: output || "command not found" };
    const missing = unestablishedRedLine(`${e.stdout ?? ""}\n${e.stderr ?? ""}`);
    return { ran: true, exit_code: e.code, output_tail: output, harness_error: isHarnessErrorOutput(output), ...(missing ? { missing_name: missing } : {}) };
  }
}

export async function replaySensor(
  root: string,
  memoryId: string,
  sensor: Sensor,
  refs: { red: string; green: string },
  /** The memory file that supplies the command: it must be the committed one for a proof. */
  memoryFile?: string,
): Promise<ReplayResult> {
  const contract = sensor.replay_contract === "tree" ? "tree" : "exit-code";
  // Tree contract: record which runner judged both sides, and whether it was the committed one.
  const runner = contract === "tree" ? await runnerProvenance(root, memoryFile) : undefined;
  // What this replay executes, so the result is never shown for an oracle changed since.
  const oracle = oracleFingerprint(root, sensor);
  // Sequential: two concurrent builds of the same repository fight over caches and ports.
  const red = await runSide(root, memoryId, sensor, "red", refs.red);
  const green = await runSide(root, memoryId, sensor, "green", refs.green);
  return {
    memory_id: memoryId,
    state: combineReplay(red, green),
    red,
    green,
    at: new Date().toISOString(),
    contract,
    ...(runner ? { runner } : {}),
    oracle,
  };
}

async function runnerProvenance(root: string, memoryFile?: string): Promise<{ sha: string; working_copy: boolean }> {
  let sha = "";
  let dirty = true;
  try { sha = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim(); } catch { /* no HEAD */ }
  try {
    // `.ai/` holds the sensor definitions and runtime state, not runner code.
    const status = (await exec("git", ["status", "--porcelain", "--", ".", ":(exclude).ai"], { cwd: root })).stdout;
    // …except the memory that supplies the command: a local edit there changes what actually ran
    // (an untracked memory is uncommitted too).
    const own = memoryFile
      ? (await exec("git", ["status", "--porcelain", "--", path.relative(root, memoryFile)], { cwd: root })).stdout
      : "";
    dirty = status.trim().length > 0 || own.trim().length > 0;
  } catch { /* unknown → treat as a working copy */ }
  return { sha, working_copy: dirty };
}

function replayFile(paths: HaivePaths, memoryId: string): string {
  return replayResultFile(paths.runtimeDir, memoryId);
}

export async function saveReplayResult(paths: HaivePaths, result: ReplayResult): Promise<void> {
  const file = replayFile(paths, result.memory_id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`, "utf8");
}

export async function loadReplayResult(paths: HaivePaths, memoryId: string): Promise<ReplayResult | undefined> {
  try {
    return JSON.parse(await readFile(replayFile(paths, memoryId), "utf8")) as ReplayResult;
  } catch {
    return undefined;
  }
}

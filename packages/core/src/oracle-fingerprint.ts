/**
 * Fingerprint of the oracle a replay executes, so a stored result is never shown as the proof of
 * an oracle that has changed since (audit by Codex, 2026-12-15: after a sensor's command was
 * replaced by one that always passes, `why` kept printing the old "Proven" line until the next
 * replay).
 *
 * It covers the sensor fields that decide what runs and against what: kind, command,
 * replay_contract, timeout_ms and red_ref. It deliberately hashes no repository file: a runner
 * can read any file of the checkout, and a partial list (the first version followed relative
 * imports) missed an extensionless `require('./target')` in review. Freshness of the files is
 * judged instead from the runner's recorded checkout (see `replayCheckoutUnchanged`): under the
 * tree contract a result is current only while nothing outside `.ai/` changed since that commit.
 * The exit-code contract runs inside each revision, so its files are pinned by the recorded SHAs.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { Sensor } from "./types.js";

export interface OracleFingerprint {
  /** sha256 over the execution-relevant sensor fields, hex. */
  hash: string;
}

const execFileAsync = promisify(execFile);

type FingerprintSensor = Pick<Sensor, "kind" | "command" | "replay_contract" | "timeout_ms" | "red_ref">;

/** Fingerprint of the oracle as the sensor defines it now. */
export function oracleFingerprint(sensor: FingerprintSensor): OracleFingerprint {
  const hash = createHash("sha256").update(JSON.stringify({
    kind: sensor.kind,
    command: sensor.command?.trim() ?? null,
    replay_contract: sensor.replay_contract ?? null,
    timeout_ms: sensor.timeout_ms ?? null,
    red_ref: sensor.red_ref ?? null,
  })).digest("hex");
  return { hash };
}

/**
 * Tree contract: is the trusted checkout still the one the runner ran from? True only when the
 * tracked files outside `.ai/` match `runnerSha` (committed or not) and no untracked file was
 * added there. Anything else, including a git error, is false: the result's freshness is unknown.
 */
export async function replayCheckoutUnchanged(root: string, runnerSha: string | undefined): Promise<boolean> {
  if (!runnerSha || !/^[0-9a-f]{40}$/i.test(runnerSha)) return false;
  const scope = ["--", ".", ":(exclude).ai"];
  try {
    await execFileAsync("git", ["diff", "--quiet", runnerSha, ...scope], { cwd: root });
    const { stdout } = await execFileAsync("git", ["ls-files", "--others", "--exclude-standard", ...scope], { cwd: root });
    return stdout.trim() === "";
  } catch {
    return false;
  }
}

/**
 * The commit a sensor's `red_ref` names NOW (null when it does not resolve here). A branch or tag
 * used as `red_ref` can move under an unchanged fingerprint, so `why` compares this with the red SHA
 * the replay actually tested (Codex review of 20ebd44).
 */
export async function resolveRedRef(root: string, ref: string | undefined): Promise<string | null | undefined> {
  if (!ref) return undefined;
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

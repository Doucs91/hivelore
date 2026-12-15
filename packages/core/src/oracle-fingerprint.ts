/**
 * Fingerprint of what a replay actually executes, so a stored result is never shown as the proof
 * of an oracle that has changed since (audit by Codex, 2026-12-15: after a sensor's command was
 * replaced by one that always passes, `why` kept printing the old "Proven" line until the next
 * replay).
 *
 * The fingerprint covers:
 * - the sensor fields that decide what runs and against what: kind, command, replay_contract,
 *   timeout_ms and red_ref;
 * - for the "tree" contract, where the runner executes from the trusted checkout, the content of
 *   every repository file the command names and of the files those scripts import by relative
 *   path (bounded). The exit-code contract runs inside each revision, so its files are pinned by
 *   the SHAs the result records.
 *
 * Blind spot, stated: package dependencies and data files a runner reads at run time are not
 * hashed; the recorded runner SHA is the only trace of them.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Sensor } from "./types.js";

const MAX_INPUT_FILES = 32;
const SCRIPT_EXT = /\.(?:[cm]?[jt]sx?|py|sh)$/;
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g;

export interface OracleFingerprint {
  /** sha256 over the execution-relevant sensor fields and the input files, hex. */
  hash: string;
  /** Repository-relative input files hashed (tree contract only). */
  inputs: string[];
}

type FingerprintSensor = Pick<Sensor, "kind" | "command" | "replay_contract" | "timeout_ms" | "red_ref">;

/** Repository files named by the command (tokens that resolve to a file inside root). */
export function commandFileTokens(command: string, root: string): string[] {
  const out: string[] = [];
  for (const raw of command.split(/[\s;&|()<>]+/)) {
    const token = raw.replace(/^['"]|['"]$/g, "");
    if (!token || token.startsWith("-") || token.includes("$") || path.isAbsolute(token)) continue;
    const abs = path.resolve(root, token);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    try { if (statSync(abs).isFile()) out.push(rel.split(path.sep).join("/")); } catch { /* not a file */ }
  }
  return [...new Set(out)];
}

function closeOverImports(root: string, seeds: string[]): string[] {
  const seen = new Set<string>();
  const queue = [...seeds];
  while (queue.length && seen.size < MAX_INPUT_FILES) {
    const rel = queue.shift()!;
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (!SCRIPT_EXT.test(rel)) continue;
    let text = "";
    try { text = readFileSync(path.join(root, rel), "utf8"); } catch { continue; }
    for (const m of text.matchAll(RELATIVE_IMPORT)) {
      const target = path.relative(root, path.resolve(root, path.dirname(rel), m[1]!)).split(path.sep).join("/");
      if (target.startsWith("..")) continue;
      if (existsSync(path.join(root, target))) queue.push(target);
    }
  }
  return [...seen].sort();
}

/** Fingerprint of the oracle as it would run now from `root`. */
export function oracleFingerprint(root: string, sensor: FingerprintSensor): OracleFingerprint {
  const hash = createHash("sha256");
  hash.update(JSON.stringify({
    kind: sensor.kind,
    command: sensor.command?.trim() ?? null,
    replay_contract: sensor.replay_contract ?? null,
    timeout_ms: sensor.timeout_ms ?? null,
    red_ref: sensor.red_ref ?? null,
  }));
  const inputs = sensor.replay_contract === "tree" && sensor.command
    ? closeOverImports(root, commandFileTokens(sensor.command, root))
    : [];
  for (const rel of inputs) {
    hash.update(`\0${rel}\0`);
    try { hash.update(readFileSync(path.join(root, rel))); } catch { hash.update("<unreadable>"); }
  }
  return { hash: hash.digest("hex"), inputs };
}

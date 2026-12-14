// Shared helpers for this repository's incident-replay runners (`replay_contract: tree`).
//
// `hivelore sensors replay <id>` runs a runner from the trusted checkout with:
//   HIVELORE_REPLAY_TREE    a scratch worktree of the revision under test
//   HIVELORE_REPLAY_EXPECT  "fail" on the incident revision, "pass" on the fixed one
//   HIVELORE_REPLAY_RESULT  where to write { verdict, detail, observations }
// A runner observes the symptom, never assumes it: it writes "match" only when what it saw is
// what this side expects, and "unavailable" when it could not obtain the CLI for that revision.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const TREE = process.env.HIVELORE_REPLAY_TREE || process.cwd();
export const EXPECT = process.env.HIVELORE_REPLAY_EXPECT || "pass";

/** Environment for fixture commands: no user git config or hooks, caches inside the fixture. */
export const FIXTURE_ENV = {
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? os.tmpdir(),
  LANG: "C",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  HIVELORE_CACHE_DIR: ".ai/.cache",
};

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/**
 * The Hivelore CLI OF THE REVISION UNDER TEST — never the checkout's own dist, which may be stale or
 * carry uncommitted changes (Codex review, 0.69.0):
 * - the published package when the tree is exactly the release tag of its version;
 * - otherwise a build of the tree itself (offline-first install, then the CLI and its deps);
 * - null when neither is possible (the caller reports "unavailable").
 */
export function resolveCli() {
  let version;
  try { version = JSON.parse(readFileSync(path.join(TREE, "packages/cli/package.json"), "utf8")).version; } catch { return null; }
  let tag = "";
  try { tag = git(TREE, "describe", "--tags", "--exact-match", "HEAD"); } catch { /* not a tag */ }
  if (tag === `v${version}`) {
    const dir = path.join(os.tmpdir(), "hivelore-replay-cli", version);
    const entry = path.join(dir, "node_modules/@hivelore/cli/dist/index.js");
    if (!existsSync(entry)) {
      mkdirSync(dir, { recursive: true });
      const r = spawnSync("npm", ["install", "--prefix", dir, "--no-fund", "--no-audit", "--silent", `@hivelore/cli@${version}`], { encoding: "utf8" });
      if (r.status !== 0 || !existsSync(entry)) return null;
    }
    return { argv: [process.execPath, entry], label: `@hivelore/cli@${version} (published, tag ${tag})` };
  }
  const opts = { cwd: TREE, encoding: "utf8", timeout: 600_000 };
  const install = spawnSync("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts"], opts);
  if (install.status !== 0) return null;
  const build = spawnSync("pnpm", ["--filter", "@hivelore/cli...", "build"], opts);
  const entry = path.join(TREE, "packages/cli/dist/index.js");
  if (build.status !== 0 || !existsSync(entry)) return null;
  return { argv: [process.execPath, entry], label: `build of ${git(TREE, "rev-parse", "--short", "HEAD")} (${version})` };
}

/** Run a command in a fixture; returns { code, stdout, stderr }. */
export function run(cwd, argv, extraEnv = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", env: { ...FIXTURE_ENV, ...extraEnv }, timeout: 120_000 });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function gitIn(cwd, ...args) {
  const r = run(cwd, ["git", ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.trim().split("\n")[0]}`);
  return r.stdout.trim();
}

export function newFixture(prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), `hivelore-${prefix}-`));
  gitIn(dir, "init", "-q", "-b", "main");
  gitIn(dir, "config", "user.email", "replay@example.com");
  gitIn(dir, "config", "user.name", "Replay");
  return dir;
}

export function cleanup(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
}

/**
 * `observed` is "pass" (the fixed behaviour, recognised exactly), "fail" (the incident's symptom,
 * recognised exactly) or "other" (anything else — always a mismatch, never evidence for either side).
 */
export function report(observed, detail, observations = {}) {
  const label = observed === "pass" ? "fixed behaviour" : observed === "fail" ? "incident symptom" : "neither the symptom nor the fix";
  write({ verdict: observed === EXPECT ? "match" : "mismatch", detail: `${label}: ${detail}`, observations });
}

export function unavailable(detail) {
  write({ verdict: "unavailable", detail });
}

function write(result) {
  const file = process.env.HIVELORE_REPLAY_RESULT;
  if (file) writeFileSync(file, JSON.stringify(result));
  else console.log(JSON.stringify(result, null, 2));
}

export function writeFile(dir, rel, content) {
  const file = path.join(dir, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

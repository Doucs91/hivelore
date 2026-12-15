import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFrontmatter, serializeMemory, type Sensor } from "@hivelore/core";

const exec = promisify(execFile);
const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));

function cli(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HIVELORE_AGENT: "claude-code" } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
    child.on("close", (code) => resolve({ stdout, stderr, code }));
  });
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await exec("git", args, { cwd })).stdout.trim();
}

let repo: string;
let redSha: string;
let fixSha: string;

// An incident in miniature: calc() returned 1 instead of 2 (red), then a fix (green). The tree-contract
// runner is added WITH the fix, so it does not exist at the incident revision — the case a legacy
// oracle cannot replay and the reason for HIVELORE_REPLAY_TREE.
const TREE_RUNNER = `
const fs = require("fs");
const path = require("path");
const tree = process.env.HIVELORE_REPLAY_TREE || process.cwd();
const value = require(path.join(tree, "src/calc.js"))();
const observed = value === 2 ? "pass" : "fail";
fs.writeFileSync(process.env.HIVELORE_REPLAY_RESULT, JSON.stringify({
  verdict: observed === process.env.HIVELORE_REPLAY_EXPECT ? "match" : "mismatch",
  detail: "calc() returned " + value,
  observations: { value },
}));
`;

async function writeMemory(slug: string, sensor: Partial<Sensor>): Promise<string> {
  const fm = buildFrontmatter({ type: "gotcha", slug, scope: "team", status: "validated" });
  const frontmatter = {
    ...fm,
    anchor: { ...fm.anchor, paths: ["src/calc.js"] },
    sensor: { kind: "test", message: "calc must return 2", severity: "warn", paths: [], autogen: false, last_fired: null, ...sensor } as Sensor,
  };
  await writeFile(path.join(repo, ".ai/memories/team", `${fm.id}.md`), serializeMemory({ frontmatter, body: "# calc returns 2\n" }), "utf8");
  return fm.id;
}

beforeEach(async () => {
  repo = await mkdtemp(path.join(tmpdir(), "hivelore-replay-"));
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.email", "t@example.com"]);
  await git(repo, ["config", "user.name", "T"]);
  await mkdir(path.join(repo, "src"), { recursive: true });
  await mkdir(path.join(repo, ".ai/memories/team"), { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".ai/.runtime/\n.ai/.cache/\n.ai/.usage/\n");
  await writeFile(path.join(repo, "src/calc.js"), "module.exports = () => 1;\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-q", "-m", "incident: calc returns 1"]);
  redSha = await git(repo, ["rev-parse", "HEAD"]);
  await writeFile(path.join(repo, "src/calc.js"), "module.exports = () => 2;\n");
  await mkdir(path.join(repo, "scripts"), { recursive: true });
  await writeFile(path.join(repo, "scripts/calc-replay.cjs"), TREE_RUNNER);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-q", "-m", "fix: calc returns 2"]);
  fixSha = await git(repo, ["rev-parse", "HEAD"]);
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe("hivelore sensors replay", () => {
  it("tree contract: a runner added with the fix judges the incident revision (match on both sides)", async () => {
    const id = await writeMemory("calc-tree", {
      command: "node scripts/calc-replay.cjs", replay_contract: "tree", replay_only: true, red_ref: redSha, fix_ref: fixSha, incident: "calc #1",
    });
    // The memory supplies the command: it is part of the proof, so commit it like the runner.
    await git(repo, ["add", ".ai"]);
    await git(repo, ["commit", "-q", "-m", "arm the replay"]);
    const armedSha = await git(repo, ["rev-parse", "HEAD"]);
    const res = await cli(repo, ["sensors", "replay", id, "--commands", "--json"]);
    expect(res.code, res.stderr).toBe(0);
    const out = JSON.parse(res.stdout);
    expect(out.state).toBe("match");
    expect(out.red).toMatchObject({ sha: redSha, state: "match", detail: "calc() returned 1" });
    expect(out.green).toMatchObject({ sha: armedSha, state: "match", detail: "calc() returned 2" });
    expect(out.runner).toEqual({ sha: armedSha, working_copy: false });

    // `why` now states the proof, against HEAD, with the command to re-check it.
    const why = await cli(repo, ["why", "src/calc.js"]);
    expect(why.stdout).toContain(`Replayed ${out.at.slice(0, 10)}: the scenario reports the faulty behaviour at ${redSha.slice(0, 7)} and the expected one at HEAD, fix commit ${fixSha.slice(0, 7)}`);
    expect(why.stdout).toContain("incident declared, not independently confirmed: calc #1");
    expect(why.stdout).toContain(`Scope: tracked files outside .ai/ unchanged since checkout ${armedSha.slice(0, 7)}; ignored, generated and external inputs not checked`);
    expect(why.stdout).toContain(`rerun: hivelore sensors replay ${id}`);
    expect(why.stdout).not.toContain("Proven");
    expect(out.oracle.hash).toMatch(/^[0-9a-f]{64}$/);

    // A file the runner reads changes after the replay: its freshness is unknown (Codex audit + review).
    await writeFile(path.join(repo, "src/calc.js"), "module.exports = () => 3;\n");
    await git(repo, ["commit", "-qam", "change what the runner reads"]);
    const stale = (await cli(repo, ["why", "src/calc.js"])).stdout;
    expect(stale).toContain(`ran from checkout ${armedSha.slice(0, 7)}; files outside .ai/ changed since, so whether it still holds is unknown`);
    expect(stale).not.toContain("Replayed ");
  });

  it("a branch used as red_ref that moves makes the stored replay history (Codex review of 20ebd44)", async () => {
    await git(repo, ["branch", "incident", redSha]);
    const id = await writeMemory("calc-branch", {
      command: "node -e \"process.exit(require('./src/calc.js')() === 2 ? 0 : 1)\"", red_ref: "incident",
    });
    expect(JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout).state).toBe("match");
    expect((await cli(repo, ["why", "src/calc.js"])).stdout).toContain("Replayed ");
    await git(repo, ["branch", "-f", "incident", fixSha]);
    const moved = (await cli(repo, ["why", "src/calc.js"])).stdout;
    expect(moved).toContain(`tested another red revision (${redSha.slice(0, 7)}) than the configured one (${fixSha.slice(0, 7)})`);
    expect(moved).not.toContain("Replayed ");
    await git(repo, ["branch", "-D", "incident"]);
    expect((await cli(repo, ["why", "src/calc.js"])).stdout).toContain("does not resolve here, so it is history only");
  });

  it("an exploratory --red never replaces the configured replay (Codex review)", async () => {
    const id = await writeMemory("calc-red", {
      command: "node -e \"process.exit(require('./src/calc.js')() === 2 ? 0 : 1)\"", red_ref: fixSha,
    });
    // Configured red = the fix itself: the oracle passes there, so the configured replay is a mismatch.
    expect(JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout).state).toBe("mismatch");
    const explored = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json", "--red", redSha])).stdout);
    expect(explored.state).toBe("match");
    const why = (await cli(repo, ["why", "src/calc.js"])).stdout;
    expect(why).toContain("Replay mismatch");
    expect(why).not.toContain("Replayed ");
  });

  it("a command replaced by one that always passes never keeps the old replay (Codex audit, 2026-12-15)", async () => {
    const id = await writeMemory("calc-swap", {
      command: "node -e \"process.exit(require('./src/calc.js')() === 2 ? 0 : 1)\"", red_ref: redSha,
    });
    const first = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout);
    expect(first.state).toBe("match");
    expect((await cli(repo, ["why", "src/calc.js"])).stdout).toContain("no incident declared, so not an incident proof");
    await writeMemory("calc-swap", { command: "node -e 'process.exit(0)'", red_ref: redSha });
    const why = (await cli(repo, ["why", "src/calc.js"])).stdout;
    expect(why).toContain("ran a different oracle");
    expect(why).not.toContain("Replayed ");
  });

  it("refuses to run a repo-authored command without the opt-in, and says how to allow it", async () => {
    const id = await writeMemory("calc-optin", { command: "node scripts/calc-replay.cjs", replay_contract: "tree", red_ref: redSha });
    const res = await cli(repo, ["sensors", "replay", id, "--json"]);
    expect(res.code).toBe(1);
    expect(res.stdout).toBe("");
    expect(res.stderr).toContain(`hivelore sensors replay ${id} --commands`);
  });

  it("a runner with uncommitted changes gives a working check, never a proof", async () => {
    const id = await writeMemory("calc-dirty", { command: "node scripts/calc-replay.cjs", replay_contract: "tree", red_ref: redSha });
    await writeFile(path.join(repo, "scripts/calc-replay.cjs"), `${TREE_RUNNER}\n// local tweak\n`);
    const out = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout);
    expect(out.state).toBe("match");
    expect(out.runner).toEqual({ sha: fixSha, working_copy: true });
    const why = await cli(repo, ["why", "src/calc.js"]);
    expect(why.stdout).toContain("Working-copy check, not a proof");
    expect(why.stdout).not.toContain("Replayed ");
  });

  it("a memory whose command was edited locally gives a working check, never a proof (Codex review)", async () => {
    const id = await writeMemory("calc-edited", { command: "node scripts/calc-replay.cjs", replay_contract: "tree", red_ref: redSha });
    await git(repo, ["add", ".ai"]);
    await git(repo, ["commit", "-q", "-m", "arm"]);
    // Same id, a different command than the committed one.
    await writeMemory("calc-edited", { command: "node scripts/calc-replay.cjs # edited", replay_contract: "tree", red_ref: redSha });
    const out = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout);
    expect(out.runner.working_copy).toBe(true);
    expect((await cli(repo, ["why", "src/calc.js"])).stdout).not.toContain("Replayed ");
  });

  it("legacy exit-code oracle: replays inside each worktree", async () => {
    const id = await writeMemory("calc-legacy", {
      command: "node -e \"process.exit(require('./src/calc.js')() === 2 ? 0 : 1)\"", red_ref: redSha,
    });
    const out = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout);
    expect(out.contract).toBe("exit-code");
    expect([out.red.state, out.green.state, out.state]).toEqual(["match", "match", "match"]);
  });

  it("a runner that writes no verdict is an execution_error, never a pass (exit 1)", async () => {
    const id = await writeMemory("calc-silent", { command: "true", replay_contract: "tree", red_ref: redSha });
    const res = await cli(repo, ["sensors", "replay", id, "--commands", "--json"]);
    expect(res.code).toBe(1);
    const out = JSON.parse(res.stdout);
    expect(out.state).toBe("execution_error");
    expect(out.red.detail).toContain("no verdict");
  });

  it("an oracle that does not distinguish the incident is a mismatch", async () => {
    const id = await writeMemory("calc-blind", { command: "node -e \"require('./src/calc.js')()\"", red_ref: redSha });
    const res = await cli(repo, ["sensors", "replay", id, "--commands", "--json"]);
    expect(res.code).toBe(1);
    expect(JSON.parse(res.stdout)).toMatchObject({ state: "mismatch", red: { state: "mismatch" } });
  });

  it("an old revision that simply lacks the function is not a proof (exit 1, names the symbol)", async () => {
    await writeFile(path.join(repo, "src/api.js"), "module.exports = { a: () => 1 };\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-q", "-m", "before the feature"]);
    const before = await git(repo, ["rev-parse", "HEAD"]);
    await writeFile(path.join(repo, "src/api.js"), "module.exports = { a: () => 1, b: () => 2 };\n");
    await git(repo, ["commit", "-q", "-am", "feat: add b"]);
    const id = await writeMemory("api-absent", { command: "node -e \"if (require('./src/api.js').b() !== 2) process.exit(1)\"", red_ref: before });
    const res = await cli(repo, ["sensors", "replay", id, "--commands", "--json"]);
    expect(res.code).toBe(1);
    const out = JSON.parse(res.stdout);
    expect(out).toMatchObject({ state: "execution_error", red: { state: "execution_error" }, green: { state: "match" } });
    expect(out.red.detail).toContain("is not a function");
  });

  it("an unknown incident revision is unavailable, not a failure of the code", async () => {
    const id = await writeMemory("calc-gone", { command: "true", red_ref: "0123456789abcdef0123456789abcdef01234567" });
    const out = JSON.parse((await cli(repo, ["sensors", "replay", id, "--commands", "--json"])).stdout);
    expect(out.red.state).toBe("unavailable");
    expect(out.state).toBe("unavailable");
  });

  it("replay_only sensors are not run by the commit gate's command-sensor pass", async () => {
    const id = await writeMemory("calc-replay-only", { command: "exit 1", replay_only: true, severity: "warn" });
    const res = await cli(repo, ["sensors", "check", "--commands", "--json"]);
    expect(res.stdout).not.toContain(id);
  });
});

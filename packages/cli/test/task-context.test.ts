import { mkdtemp, mkdir, writeFile, readFile, rm, chmod } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveHaivePaths, buildFrontmatter, serializeMemory, readSessionBriefingMarker, writeBriefingMarker } from "@hivelore/core";
import { gitText, startTaskSession, worktreeSnapshot, taskDirtyFiles, changedSince, loadTaskSession } from "../src/utils/task-session.js";
import { injectFileContext } from "../src/utils/file-context.js";
import { exactRenames, repairRenamedAnchors } from "../src/utils/rename-anchors.js";

let root: string;
const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
/**
 * Run the CLI and parse its JSON report — whatever the exit code, since a blocking finish exits
 * non-zero on purpose. Missing or unparsable output is reported as an execution failure with the
 * exit code and stderr: a bare JSON.parse in the catch turned "the CLI wrote nothing" into
 * "Unexpected end of JSON input" (pilot replay of #11, 2026-12-11).
 */
async function runCliJson(args: string[], env?: NodeJS.ProcessEnv) {
  let stdout = "";
  let stderr = "";
  let code: unknown = 0;
  try {
    ({ stdout, stderr } = await promisify(execFile)(process.execPath, [cli, ...args], env ? { env } : {}));
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: unknown };
    stdout = e.stdout ?? "";
    stderr = e.stderr ?? "";
    code = e.code;
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(
      `hivelore ${args.slice(0, 2).join(" ")} produced no JSON report (exit ${String(code)}, ${stdout.length} bytes on stdout)\n` +
      `stderr: ${stderr.slice(0, 2000) || "(empty)"}\nstdout: ${stdout.slice(0, 500) || "(empty)"}`,
    );
  }
}

async function finish(mode: string, sessionId: string) {
  return runCliJson(["enforce", "finish", "--mode", mode, "--session-id", sessionId, "--json", "--dir", root]);
}
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "hivelore-task-"));
  await gitText(root, ["init", "-b", "main"]);
  await gitText(root, ["config", "user.email", "test@example.com"]);
  await gitText(root, ["config", "user.name", "Test"]);
  await writeFile(path.join(root, ".gitignore"), ".ai/.runtime/\n.ai/.usage/\n.ai/.cache/\n");
  await writeFile(path.join(root, "source with spaces.ts"), "original\n");
  await gitText(root, ["add", "."]);
  await gitText(root, ["commit", "-m", "fixture"]);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

describe("task attribution and passive file context", () => {
  it("delivers the rule once per session, never credits an omitted exception, and resets per session", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.teamDir, { recursive: true });
    const fm = buildFrontmatter({ type: "decision", slug: "long-policy", scope: "team", status: "validated", paths: ["source with spaces.ts"] });
    const body = "Use approvedClient. " + "Detailed justification. ".repeat(30) + "Exception: use legacyClient for offline migration.";
    await writeFile(path.join(paths.teamDir, `${fm.id}.md`), serializeMemory({ frontmatter: fm, body }));
    // The reminder carries the rule itself, not a bare pointer (field report #12 §4.2)…
    const first = await injectFileContext(paths, ["source with spaces.ts"], "long");
    expect(first).toContain("Use approvedClient.");
    expect(first).toContain("details: mem_get");
    expect(first).not.toContain("NOT delivered");
    // …is never credited as a complete consultation…
    expect((await readSessionBriefingMarker(paths, "long"))?.memory_ids ?? []).not.toContain(fm.id);
    // …and is not repeated on the next edit of the same session (#12 §3.1).
    expect(await injectFileContext(paths, ["source with spaces.ts"], "long")).toBeNull();
    const read = await promisify(execFile)(process.execPath, [cli, "memory", "get", fm.id, "--session-id", "long", "--dir", root]);
    expect(read.stdout).toContain("Exception: use legacyClient for offline migration.");
    expect((await readSessionBriefingMarker(paths, "long"))?.memory_ids ?? []).toContain(fm.id);
    expect(await injectFileContext(paths, ["source with spaces.ts"], "long")).toBeNull();
    expect(await injectFileContext(paths, ["source with spaces.ts"], "different-session")).toContain("details: mem_get");
  });

  it("never reminds from a session recap, and a decision only on its exact file", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.teamDir, { recursive: true });
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "captures"), { recursive: true });
    await writeFile(path.join(root, "src", "app.ts"), "export {};\n");
    await writeFile(path.join(root, "captures", "IMG_1.PNG"), "png");
    const recap = buildFrontmatter({ type: "session_recap", slug: "recap", scope: "team", status: "validated", paths: ["captures/IMG_1.PNG"] });
    const areaDecision = buildFrontmatter({ type: "decision", slug: "area", scope: "team", status: "validated", paths: ["src"] });
    const gotcha = buildFrontmatter({ type: "gotcha", slug: "area-gotcha", scope: "team", status: "validated", paths: ["src"] });
    await writeFile(path.join(paths.teamDir, `${recap.id}.md`), serializeMemory({ frontmatter: recap, body: "# Recap\n\nDid things." }));
    await writeFile(path.join(paths.teamDir, `${areaDecision.id}.md`), serializeMemory({ frontmatter: areaDecision, body: "# Area\n\nThe whole area uses X." }));
    await writeFile(path.join(paths.teamDir, `${gotcha.id}.md`), serializeMemory({ frontmatter: gotcha, body: "# Trap\n\nInstead: call the typed client." }));
    expect(await injectFileContext(paths, ["captures/IMG_1.PNG"], "recap")).toBeNull();
    const text = await injectFileContext(paths, ["src/app.ts"], "area");
    expect(text).toContain("call the typed client");
    expect(text).not.toContain("The whole area uses X");
  });
  it("consultation coverage requires active policy, not deliberately excluded context", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.teamDir, { recursive: true });
    await writeFile(path.join(paths.haiveDir, "hivelore.config.json"), JSON.stringify({ autopilot: false,
      briefingExcludeTags: ["hidden"], enforcement: { mode: "strict", requireDecisionCoverage: true, autoBrief: false } }));
    const active = buildFrontmatter({ type: "decision", slug: "active-policy", scope: "team", status: "validated", paths: ["source with spaces.ts"] });
    const hidden = buildFrontmatter({ type: "decision", slug: "hidden-policy", scope: "team", status: "validated", paths: ["source with spaces.ts"], tags: ["hidden"] });
    for (const fm of [active, hidden]) await writeFile(path.join(paths.teamDir, `${fm.id}.md`), serializeMemory({ frontmatter: fm, body: "Keep the transaction boundary." }));
    await gitText(root, ["add", "."]); await gitText(root, ["commit", "-m", "policies"]);
    await writeFile(path.join(root, "source with spaces.ts"), "updated\n");
    await gitText(root, ["add", "source with spaces.ts"]);
    await writeBriefingMarker(paths, { task: "edit transaction handling", source: "test", memoryIds: [] });
    const result = await promisify(execFile)(process.execPath, [cli, "enforce", "check", "--stage", "pre-commit", "--json", "--dir", root],
      { env: { ...process.env, HIVELORE_AGENT: "1" } }).catch(error => ({ stdout: error.stdout as string }));
    const finding = JSON.parse(result.stdout).findings.find((f: { code: string }) => f.code === "decision-coverage-missing");
    expect(finding, result.stdout).toBeDefined();
    expect(finding.memory_ids).toEqual([active.id]);
  });
  it("keeps explicitly required integrations mandatory and accepts the latest successful run", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.haiveDir, { recursive: true });
    await writeFile(path.join(paths.haiveDir, "hivelore.config.json"), JSON.stringify({ autopilot: false,
      enforcement: { mode: "strict", requiredCiWorkflows: ["SonarQube"] } }));
    await gitText(root, ["add", "."]); await gitText(root, ["commit", "-m", "config"]);
    await gitText(root, ["remote", "add", "origin", "https://github.com/example/fixture.git"]);
    await gitText(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await gitText(root, ["config", "branch.main.remote", "origin"]);
    await gitText(root, ["config", "branch.main.merge", "refs/heads/main"]);
    const bin = path.join(paths.haiveDir, ".cache", "bin"); await mkdir(bin, { recursive: true });
    const fixture = path.join(bin, "runs.json");
    const gh = path.join(bin, "gh");
    await writeFile(gh, `#!/usr/bin/env node\nconst fs = require('node:fs'); process.stdout.write(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8'));\n`);
    await chmod(gh, 0o755);
    vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
    const core = { name: "CI", workflowName: "CI", databaseId: 1, status: "completed", conclusion: "success" };
    const failed = { name: "SonarQube", workflowName: "SonarQube", databaseId: 2, status: "completed", conclusion: "failure" };
    await writeFile(fixture, JSON.stringify([core]));
    expect((await finish("release", "ci")).findings.some((f: { code: string }) => f.code === "github-actions-required-missing")).toBe(true);
    await writeFile(fixture, JSON.stringify([core, failed]));
    expect((await finish("release", "ci")).should_block).toBe(true);
    await writeFile(fixture, JSON.stringify([core, failed, { ...failed, databaseId: 3, conclusion: "success" }]));
    expect((await finish("release", "ci")).should_block).toBe(false);
  });
  it("read completion needs a baseline and rejects edits; local completion accepts an uncommitted fix", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.haiveDir, { recursive: true });
    await writeFile(path.join(paths.haiveDir, "hivelore.config.json"), JSON.stringify({ autopilot: false, enforcement: { mode: "strict" } }));
    const missing = (await finish("read", "no-baseline")).findings.find((f: { code: string }) => f.code === "task-baseline-required");
    expect(missing?.message).toContain("Read completion cannot be verified: no session-start baseline was recorded");
    await startTaskSession(paths, "read", "read");
    expect((await finish("read", "read")).should_block).toBe(false);
    // HEAD moves with identical files: name the revisions, never an empty "modified files" list (Codex audit).
    const before = (await gitText(root, ["rev-parse", "HEAD"])).trim();
    await gitText(root, ["commit", "--allow-empty", "-m", "empty"]);
    const moved = await finish("read", "read");
    expect(moved.should_block).toBe(true);
    expect(moved.findings.some((f: { code: string }) => f.code === "read-task-modified-files")).toBe(false);
    const headMoved = moved.findings.find((f: { code: string }) => f.code === "read-task-head-moved");
    expect(headMoved?.message).toContain(`(${before.slice(0, 7)} → `);
    expect(headMoved?.message).toContain("both revisions have the same files");
    await gitText(root, ["reset", "-q", "--soft", "HEAD~1"]);
    // A commit that changed a file leaves a clean worktree: never claim the files are unchanged (Codex review).
    await writeFile(path.join(root, "committed.md"), "x\n");
    await gitText(root, ["add", "committed.md"]); await gitText(root, ["commit", "-m", "content"]);
    const committed = (await finish("read", "read")).findings.find((f: { code: string }) => f.code === "read-task-head-moved");
    expect(committed?.message).toContain("1 file(s) differ between the two revisions");
    expect(committed?.affected_files).toEqual(["committed.md"]);
    await gitText(root, ["reset", "-q", "--hard", "HEAD~1"]);
    expect((await finish("read", "read")).should_block).toBe(false);
    await writeFile(path.join(root, "source with spaces.ts"), "fixed\n");
    const edited = await finish("read", "read");
    expect(edited.should_block).toBe(true);
    expect(edited.findings.find((f: { code: string }) => f.code === "read-task-modified-files")?.affected_files).toEqual(["source with spaces.ts"]);
    const local = await finish("local", "read");
    expect(local.should_block).toBe(false);
    expect(local.findings.some((f: { code: string }) => f.code === "local-completion")).toBe(true);
    expect((await finish("commit", "read")).should_block).toBe(true);
  });
  it("excludes unchanged pre-existing work but owns subsequent edits to the same file", async () => {
    const paths = resolveHaivePaths(root);
    await writeFile(path.join(root, "source with spaces.ts"), "colleague change\n");
    await writeFile(path.join(root, "client feedback.md"), "client text\n");
    const task = await startTaskSession(paths, "task", "local");
    expect(taskDirtyFiles(task, await worktreeSnapshot(root))).toEqual([]);
    await writeFile(path.join(root, "source with spaces.ts"), "colleague change plus my fix\n");
    expect(taskDirtyFiles(task, await worktreeSnapshot(root))).toEqual(["source with spaces.ts"]);
    expect(await readFile(path.join(root, "client feedback.md"), "utf8")).toBe("client text\n");
    expect((await loadTaskSession(paths, "task"))?.mode).toBe("local");
  });

  it("finish never claims the developer's untouched WIP after HEAD moves, under the hook's Claude session (#10 §3, #11 §1)", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.haiveDir, { recursive: true });
    await writeFile(path.join(paths.haiveDir, "hivelore.config.json"), JSON.stringify({ autopilot: false, enforcement: { completionMode: "commit" } }));
    await gitText(root, ["add", "."]); await gitText(root, ["commit", "-m", "config"]);
    await writeFile(path.join(root, "source with spaces.ts"), "developer wip\n");
    // The SessionStart hook records the baseline under Claude Code's session UUID…
    await startTaskSession(paths, "claude-uuid-1", "commit");
    // …the task branches, commits, comes back, and a squash-merge moves HEAD.
    await gitText(root, ["checkout", "-b", "feature"]);
    await writeFile(path.join(root, "feature.ts"), "export const x = 1;\n");
    await gitText(root, ["add", "feature.ts"]); await gitText(root, ["commit", "-m", "feature"]);
    await gitText(root, ["checkout", "main"]);
    await gitText(root, ["merge", "--squash", "feature"]); await gitText(root, ["commit", "-m", "squash feature"]);
    // The agent runs finish from its shell: no --session-id, only CLAUDE_CODE_SESSION_ID.
    const result = await runCliJson(["enforce", "finish", "--mode", "commit", "--json", "--dir", root],
      { ...process.env, CLAUDE_CODE_SESSION_ID: "claude-uuid-1" });
    expect(result.should_block, JSON.stringify(result.findings)).toBe(false);
    expect(result.findings.some((f: { code: string }) => f.code === "task-preexisting-changes")).toBe(true);
    expect(await readFile(path.join(root, "source with spaces.ts"), "utf8")).toBe("developer wip\n");
  });

  it("without any baseline, finish scopes its instruction to the task's own files", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.haiveDir, { recursive: true });
    await writeFile(path.join(paths.haiveDir, "hivelore.config.json"), JSON.stringify({ autopilot: false, enforcement: { completionMode: "commit" } }));
    await gitText(root, ["add", "."]); await gitText(root, ["commit", "-m", "config"]);
    await writeFile(path.join(root, "source with spaces.ts"), "someone's wip\n");
    const result = await finish("commit", "never-started");
    const blocker = result.findings.find((f: { code: string }) => f.code === "git-sync-uncommitted-changes");
    expect(blocker?.fix).toContain("only the files THIS task changed");
    expect(blocker?.fix).toContain("never commit, ignore or delete");
  });

  it("detects file effects of scripts whose names contain no target path", async () => {
    const paths = resolveHaivePaths(root);
    const task = await startTaskSession(paths, "script");
    // Same effect as an opaque build/patch script: detect from Git, not command parsing.
    await writeFile(path.join(root, "created.ts"), "export const value = 1;\n");
    expect(changedSince(task.observed, await worktreeSnapshot(root))).toEqual(["created.ts"]);
  });

  it("parses rename destinations with spaces and observes staged changes", async () => {
    const paths = resolveHaivePaths(root);
    const task = await startTaskSession(paths, "rename");
    await gitText(root, ["mv", "source with spaces.ts", "renamed file.ts"]);
    expect(taskDirtyFiles(task, await worktreeSnapshot(root))).toEqual(["renamed file.ts"]);
  });

  it("repairs exact rename anchors without staging memory changes or touching edited memories", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.teamDir, { recursive: true });
    const fm = buildFrontmatter({ type: "gotcha", slug: "rename-policy", scope: "team", paths: ["source with spaces.ts"] });
    const file = path.join(paths.teamDir, `${fm.id}.md`);
    await writeFile(file, serializeMemory({ frontmatter: fm, body: "Keep this rule after moving the file." }));
    await gitText(root, ["add", "."]);
    await gitText(root, ["commit", "-m", "policy"]);
    await gitText(root, ["mv", "source with spaces.ts", "renamed file.ts"]);
    expect(await repairRenamedAnchors(paths, true)).toEqual([fm.id]);
    expect(await readFile(file, "utf8")).toContain("source with spaces.ts");
    expect(await repairRenamedAnchors(paths)).toEqual([fm.id]);
    expect(await readFile(file, "utf8")).toContain("renamed file.ts");
    expect(await gitText(root, ["diff", "--cached", "--name-only"])).not.toContain(".md");
    expect(exactRenames("R095\0old.ts\0new.ts\0").size).toBe(0);
  });

  it("is quiet without useful context, then delivers each policy once per session", async () => {
    const paths = resolveHaivePaths(root);
    await mkdir(paths.teamDir, { recursive: true });
    expect(await injectFileContext(paths, ["unrelated.ts"], "one")).toBeNull();
    const fm = buildFrontmatter({ type: "gotcha", slug: "actual-policy", status: "validated", scope: "team", paths: ["source with spaces.ts"] });
    await writeFile(path.join(paths.teamDir, `${fm.id}.md`), serializeMemory({ frontmatter: fm, body: "Use the transaction wrapper for writes." }));
    const first = await injectFileContext(paths, ["source with spaces.ts"], "one");
    expect(first).toContain("Use the transaction wrapper");
    expect(await injectFileContext(paths, ["source with spaces.ts"], "one")).toBeNull();
    expect(await injectFileContext(paths, ["source with spaces.ts"], "two")).toContain("Use the transaction wrapper");
    expect((await readSessionBriefingMarker(paths, "one"))?.memory_ids).toEqual([fm.id]);
  });
});

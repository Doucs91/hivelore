// Replay of field report #11 §1: after a squash-merge moved HEAD, `enforce finish` told the agent
// to commit and push a file the developer had modified BEFORE the task started.
// Incident (red):  finish exits 2 with git-sync-uncommitted-changes on that file.
// Fixed (green):   finish exits 0 and reports it as task-preexisting-changes, file untouched.
// Control (both):  a real edit during the task must still block.
// Ported from Codex's pilot scenario (AgentHub, 2026-12-11).
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, gitIn, newFixture, report, resolveCli, run, unavailable, writeFile } from "./lib.mjs";

const SESSION = "replay-claude-uuid";
const FILE = "developer work.ts";
const WIP = "developer wip\n";

const cli = resolveCli();
if (!cli) {
  unavailable("no Hivelore CLI for this revision (replay a release tag or the checkout's HEAD)");
  process.exit(0);
}
const dir = newFixture("replay-11");
try {
  writeFile(dir, ".gitignore", ".ai/.runtime/\n.ai/.usage/\n.ai/.cache/\n");
  writeFile(dir, ".ai/hivelore.config.json", JSON.stringify({ autopilot: false, enforcement: { completionMode: "commit" } }));
  writeFile(dir, FILE, "committed baseline\n");
  gitIn(dir, "add", ".");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "fixture");

  writeFile(dir, FILE, WIP);
  const start = run(dir, [...cli.argv, "enforce", "session-start", "--mode", "commit", "--session-id", SESSION]);
  if (start.code !== 0) throw new Error(`session-start exited ${start.code}`);

  gitIn(dir, "switch", "-q", "-c", "feature");
  writeFile(dir, "feature.ts", "export const value = 1;\n");
  gitIn(dir, "add", "feature.ts");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "feature");
  gitIn(dir, "switch", "-q", "main");
  gitIn(dir, "merge", "-q", "--squash", "feature");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "squash feature");

  const finish = (env) => {
    const r = run(dir, [...cli.argv, "enforce", "finish", "--mode", "commit", "--json"], env);
    let json;
    try { json = JSON.parse(r.stdout); } catch { throw new Error(`finish wrote no JSON report (exit ${r.code}): ${r.stderr.trim().split("\n")[0] ?? ""}`); }
    const about = (code) => json.findings.some((f) => f.code === code && (f.affected_files ?? []).includes(FILE));
    return { code: r.code, codes: json.findings.map((f) => f.code), blocked: json.should_block, about };
  };
  // The agent's own call: no --session-id, only Claude Code's session variable.
  const agent = finish({ CLAUDE_CODE_SESSION_ID: SESSION });
  const untouched = readFileSync(path.join(dir, FILE), "utf8") === WIP;

  writeFile(dir, FILE, `${WIP}edit during task\n`);
  const control = finish({ CLAUDE_CODE_SESSION_ID: SESSION });
  // The control must block for the right reason: an uncommitted change attributed to that file.
  const controlOk = control.blocked && control.codes.some((c) => c.startsWith("git-sync-uncommitted-")) &&
    (control.about("git-sync-uncommitted-changes") || control.codes.some((c) => c.startsWith("git-sync-uncommitted-") && c !== "git-sync-uncommitted-changes"));
  if (!controlOk) throw new Error(`control failed: an edit during the task should block on that file (exit ${control.code}: ${control.codes.join(", ")})`);

  const observations = { cli: cli.label, exit_code: agent.code, findings: agent.codes, developer_file_untouched: untouched, control_blocked: control.blocked };
  if (agent.code === 2 && agent.blocked && agent.about("git-sync-uncommitted-changes")) {
    report("fail", `finish exit 2, asks to commit the developer's pre-existing file`, observations);
  } else if (agent.code === 0 && !agent.blocked && agent.about("task-preexisting-changes") && untouched) {
    report("pass", `finish exit 0, pre-existing file recognised and left untouched`, observations);
  } else {
    report("other", `finish exit ${agent.code}: ${agent.codes.join(", ") || "no findings"}`, observations);
  }
} finally {
  cleanup(dir);
}

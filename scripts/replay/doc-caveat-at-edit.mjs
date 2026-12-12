// Replay of field report #9 §1: a doc said "enforcing `worker-src` would break the PDF viewer";
// an agent editing the CSP got the team's "strict CSP" decision but not that warning, and shipped
// the breakage. Incident (red): the edit-time hook delivers no doc warning. Fixed (green): it
// delivers docs/security.md's warning about worker-src at the moment of the edit.
// Not checkable here: the browser-only failure itself (the worker refusal never reaches CI).
import { cleanup, gitIn, newFixture, report, resolveCli, run, unavailable, writeFile } from "./lib.mjs";
import path from "node:path";

const cli = resolveCli();
if (!cli) {
  unavailable("no Hivelore CLI for this revision (replay a release tag or the checkout's HEAD)");
  process.exit(0);
}
const dir = newFixture("replay-9");
try {
  writeFile(dir, "package.json", JSON.stringify({ name: "app", version: "1.0.0" }));
  writeFile(dir, "config/csp.ts", 'export const csp = {\n  "default-src": ["\'self\'"],\n  "script-src": ["\'self\'"],\n};\n');
  writeFile(dir, "docs/security.md", [
    "# Security headers", "", "## Content Security Policy", "",
    "The CSP lives in `config/csp.ts`. Keep `script-src` strict.", "",
    "Warning: enforcing `worker-src` would break the PDF viewer — pdf.js spawns its worker from a blob URL,",
    "and the refusal happens inside the worker, so headless CI never sees it.", "",
  ].join("\n"));
  gitIn(dir, "add", ".");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "init");
  const init = run(dir, [...cli.argv, "init", "--dir", dir, "--no-mcp-setup", "--stack", "none"]);
  if (init.code !== 0) throw new Error(`init exited ${init.code}`);
  const add = run(dir, [...cli.argv, "memory", "add", "--dir", dir, "--type", "decision", "--title", "Enforce a strict CSP",
    "--paths", "config/csp.ts", "--body", "We enforce a strict CSP. Evidence: no violation reports for 7 days."]);
  if (add.code !== 0) throw new Error(`memory add exited ${add.code}`);
  // A draft is not delivered: validate it, as the team did in the incident.
  const id = /id=(\S+)/.exec(`${add.stdout}${add.stderr}`)?.[1];
  if (!id) throw new Error("memory add printed no id");
  const approve = run(dir, [...cli.argv, "memory", "approve", id, "--dir", dir]);
  if (approve.code !== 0) throw new Error(`memory approve exited ${approve.code}`);
  gitIn(dir, "add", "-A");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "decision");

  const payload = JSON.stringify({
    session_id: "replay-9", hook_event_name: "PreToolUse", cwd: dir, tool_name: "Edit",
    tool_input: {
      file_path: path.join(dir, "config/csp.ts"),
      old_string: '  "script-src": ["\'self\'"],',
      new_string: '  "script-src": ["\'self\'"],\n  "worker-src": ["\'self\'"],',
    },
  });
  const { spawnSync } = await import("node:child_process");
  const hook = spawnSync(cli.argv[0], [...cli.argv.slice(1), "enforce", "pre-tool-use"], {
    cwd: dir, input: payload, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", HIVELORE_CACHE_DIR: ".ai/.cache" }, timeout: 60_000,
  });
  const out = `${hook.stdout ?? ""}${hook.stderr ?? ""}`;
  const decision = out.includes("Enforce a strict CSP") || out.includes("strict CSP");
  const warned = out.includes("docs/security.md") && out.includes("worker-src");
  const observations = { cli: cli.label, hook_exit: hook.status, decision_delivered: decision, doc_warning_delivered: warned };
  if (!decision) throw new Error(`the edit hook delivered nothing at all (exit ${hook.status}) — fixture problem, not a verdict`);
  if (warned) report("pass", "the edit hook delivers the decision and docs/security.md's worker-src warning", observations);
  else report("fail", "the edit hook delivers the strict-CSP decision but not the doc warning", observations);
} finally {
  cleanup(dir);
}

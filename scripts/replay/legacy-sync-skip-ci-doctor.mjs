// Replay of field report #8 §1: a sync workflow generated before 0.64 pushed
// `chore: hivelore sync [skip ci]` commits; a squash-merged promotion inherited the directive and
// the release on main never ran. Locally checkable part: does `doctor` flag that workflow?
// Incident (red): doctor is silent about it. Fixed (green): `ci-sync-pushes-commits` names the
// squash risk. Not checkable here: whether GitHub actually started the workflow (platform side).
import { cleanup, gitIn, newFixture, report, resolveCli, run, unavailable, writeFile } from "./lib.mjs";

const LEGACY_SYNC = `name: hivelore-sync
on:
  push:
    branches: [main, develop]
  pull_request:
jobs:
  sync-on-merge:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: install hivelore
        run: npm install -g @hivelore/cli
      - name: refresh memory anchors + auto-promote
        run: hivelore sync --since HEAD~1 || true
      - name: commit updated memories (if any)
        run: |
          git add .ai/
          git diff --cached --quiet || git commit -m "chore: hivelore sync [skip ci]"
          git push
`;

const cli = resolveCli();
if (!cli) {
  unavailable("no Hivelore CLI for this revision (replay a release tag or the checkout's HEAD)");
  process.exit(0);
}
const dir = newFixture("replay-8");
try {
  writeFile(dir, "package.json", JSON.stringify({ name: "app", version: "1.0.0" }));
  gitIn(dir, "add", ".");
  gitIn(dir, "commit", "-q", "--no-verify", "-m", "init");
  const init = run(dir, [...cli.argv, "init", "--dir", dir, "--no-mcp-setup", "--stack", "none"]);
  if (init.code !== 0) throw new Error(`init exited ${init.code}`);
  writeFile(dir, ".github/workflows/hivelore-sync.yml", LEGACY_SYNC);
  const doctor = run(dir, [...cli.argv, "doctor", "--dir", dir]);
  const out = `${doctor.stdout}\n${doctor.stderr}`;
  if (!/doctor|Protection|Agent coverage|✓|⚠/i.test(out)) throw new Error(`doctor produced no report (exit ${doctor.code})`);
  const flagged = out.includes("ci-sync-pushes-commits");
  const namesSquash = /squash/i.test(out);
  const observations = { cli: cli.label, flagged, names_squash_risk: namesSquash };
  if (flagged && namesSquash) report("pass", "doctor flags the legacy sync job and names the squash risk", observations);
  else if (!flagged) report("fail", "doctor is silent about the sync job that pushes [skip ci] commits", observations);
  else report("other", "doctor flags the job but does not name the squash risk", observations);
} finally {
  cleanup(dir);
}

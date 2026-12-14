---
id: 2026-12-11-gotcha-legacy-sync-job-skip-ci-squash
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/cli/src/commands/doctor.ts
    - packages/cli/src/commands/init.ts
  symbols: []
sensor:
  kind: test
  command: node scripts/replay/legacy-sync-skip-ci-doctor.mjs
  timeout_ms: 600000
  paths: []
  message: doctor must flag sync workflows that push skip-ci commits (#8 §1).
  incident: 'https://github.com/Doucs91/hivelore/issues/8 §1'
  red_ref: 342a7c2223bbb26c37c2c28147c9633eeaa1878e
  fix_ref: b678d9a587eb47911b6bb2692d5e1cb70d817880
  replay_contract: tree
  replay_only: true
  severity: warn
tags: []
created_at: '2026-12-11T22:29:52.972Z'
rule: 'When a workflow pushes bot commits carrying a CI-skip directive, flag it: a squash-merged promotion inherits the directive and the release pipeline on main silently never runs.'
verified_by: 'scripts/replay/legacy-sync-skip-ci-doctor.mjs: doctor silent on v0.65.0, ci-sync-pushes-commits naming the squash risk on HEAD; GitHub API showed 0 runs for a skip-ci tip commit vs 4 for a merge'
cannot_detect: Whether GitHub actually started the workflow for a given squash commit (platform side; check gh run list --commit)
---
# A legacy sync job's [skip ci] commits make a squash-merged release skip CI

Sync workflows generated before 0.64 committed `chore: hivelore sync [skip ci]` to integration branches. A develop → main promotion squash-merged on GitHub inherited the directive in its message, and the release on main never ran, with no error anywhere. No local hook sees a squash made on GitHub: `doctor` (0.66) flags the legacy job, the PR comment and the `skip-ci-guard` job (0.68.4) warn before the merge.

Replay: `hivelore sensors replay <this id>`.

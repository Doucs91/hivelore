---
id: 2026-12-11-gotcha-finish-must-not-claim-preexisting-work-after-squash
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/cli/src/utils/task-session.ts
    - packages/cli/src/commands/enforce.ts
  symbols: []
sensor:
  kind: test
  command: node scripts/replay/finish-preexisting-after-squash.mjs
  timeout_ms: 600000
  paths: []
  message: finish must leave pre-existing work to the developer after HEAD moves (#11 §1).
  incident: 'https://github.com/Doucs91/hivelore/issues/11 §1'
  red_ref: 342a7c2223bbb26c37c2c28147c9633eeaa1878e
  fix_ref: b678d9a587eb47911b6bb2692d5e1cb70d817880
  replay_contract: tree
  replay_only: true
  severity: warn
tags: []
created_at: '2026-12-11T22:29:52.966Z'
rule: 'When finish judges uncommitted files, attribute them to the task through its session baseline, never to HEAD: after a squash-merge moves HEAD, a file the developer changed before the task is not the agent''s to commit.'
verified_by: 'scripts/replay/finish-preexisting-after-squash.mjs: exit 2 + git-sync-uncommitted-changes on v0.65.0, exit 0 + task-preexisting-changes on HEAD; an edit during the task blocks on both'
cannot_detect: Line-level attribution when the developer and the agent edit the same file during the task
---
# finish must not claim the developer's pre-existing work after a squash-merge

In 0.65.0, after a squash-merge moved HEAD, `enforce finish` (called by the agent with only CLAUDE_CODE_SESSION_ID) reported a file the developer had modified before the task as uncommitted work and told the agent to commit and push it. An obedient agent would have shipped the developer's WIP. Fixed in 0.66.0 by attributing dirty files through the task-session baseline.

Replay: `hivelore sensors replay <this id>`.

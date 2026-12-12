---
id: 2026-12-11-gotcha-doc-warning-must-reach-the-edit
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/core/src/doc-caveats.ts
    - packages/cli/src/utils/file-context.ts
  symbols: []
sensor:
  kind: test
  command: node scripts/replay/doc-caveat-at-edit.mjs
  timeout_ms: 600000
  paths: []
  message: the edit hook must deliver doc warnings about the keys an edit adds (#9 §1).
  incident: 'https://github.com/Doucs91/hivelore/issues/9 §1'
  red_ref: 342a7c2223bbb26c37c2c28147c9633eeaa1878e
  fix_ref: bc37f2227808fc76a3837e391eca9d2dae7dabed
  replay_contract: tree
  replay_only: true
  severity: warn
tags: []
created_at: '2026-12-11T22:29:52.973Z'
rule: 'When an edit touches a config key a tracked doc warns about, deliver that doc paragraph with the edit: the team''s decision alone can confirm the agent in the very mistake the doc predicted.'
verified_by: 'scripts/replay/doc-caveat-at-edit.mjs: on v0.65.0 the hook delivers only the strict-CSP decision; on HEAD it adds docs/security.md''s worker-src warning'
cannot_detect: 'The production failure itself (a browser-only worker refusal headless CI never runs); planning-time delivery is covered by briefing tests, not this replay'
---
# A doc warning about the key an edit touches must reach the agent at edit time

A doc said enforcing `worker-src` would break the PDF viewer. An agent editing the CSP received the team's validated "strict CSP" decision but not the warning, and shipped the breakage a second time; it lived in production for a week. Docs-aware caveats (0.67) deliver the paragraph at edit time; 0.68.4 also passes the task's named keys to briefings.

Replay: `hivelore sensors replay <this id>`.

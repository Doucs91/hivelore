---
id: 2026-12-14-gotcha-red-green-does-not-prove-an-incident
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/core/src/sensors.ts
    - packages/core/src/replay.ts
    - packages/mcp/src/tools/propose-sensor.ts
  symbols:
    - unestablishedRedLine
    - proveRedOnIncident
tags: []
created_at: '2026-12-14T19:23:34.393Z'
evidence: reproduced
validated_by: auto
rule: 'When a test fails on the parent and passes on the commit, do not call it an incident proof unless the commit fixes behaviour that already existed: a feature''s own test fails the same way, on a plain assertion.'
verified_by: 'Red/green execution of 24 drawn commits (frozen protocol c3, 2026-12-14). Each valid proof was read by hand.'
cannot_detect: Languages other than Vitest. Repositories other than Hivelore and Fifa sim. Whether a fix-only trigger would hold on a fresh sample.
---
# Gotcha Red Green Does Not Prove An Incident

A RED on the parent followed by a GREEN on the fix does not show that an incident existed. A new feature's test is RED on the parent for the same reason: the behaviour was not there yet. That RED is often a plain assertion failure (`expected [] to deeply equal [...]`, a help text that does not contain a phrase), not a missing name. The 0.69.1 rule (`unestablishedRedLine`) only refuses missing names, so it cannot catch these.

Measured in workstream 3 (2026-12-14). 24 commits that added a test case were run red/green on Hivelore and Fifa sim:
- 6 gave a valid red/green;
- 4 of those 6 were features (`feat:` Ruby AST support, golden-path help, auto-promote, core help surface);
- only 2 were real fixes (8a61cd6, 750f553).

Consequences:
- `propose_sensor` with `red_ref`, and `sensors replay`, rely on the caller saying the commit fixes an incident. A red/green result alone must not be presented as that claim.
- Any automatic capture needs another signal that the behaviour existed before. The commit subject is one candidate: in the blind review, `fix`-prefixed commits were 22 of 29 useful, against 14 of 40 for the others. That split was found after the fact, not tested.

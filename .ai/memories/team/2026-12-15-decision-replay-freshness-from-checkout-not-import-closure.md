---
id: 2026-12-15-decision-replay-freshness-from-checkout-not-import-closure
scope: team
type: decision
status: validated
anchor:
  paths:
    - packages/core/src/oracle-fingerprint.ts
    - packages/core/src/replay.ts
  symbols: []
tags: []
created_at: '2026-12-15T06:33:02.200Z'
evidence: tested
validated_by: auto
rule: 'When deciding whether a stored tree-contract replay still applies, compare the whole checkout outside .ai/ with the runner''s commit and do not hash a list of the runner''s inputs, because any list of inputs can be bypassed and stale evidence gets shown as current.'
verified_by: 'core test replayCheckoutUnchanged (extensionless require case), CLI sensors-replay tests, mutation checks 2026-12-15'
cannot_detect: package dependencies outside the repo (node_modules) and files the runner reads from outside the checkout
---
# Replay freshness: whole checkout, not an import closure

A `replay_contract: tree` runner runs from the trusted checkout. It can read any file there: imports without an extension, data files, `require` calls with computed paths.

The first version of the oracle fingerprint followed relative imports. Codex's review found a `require('./target')` with no extension. That file changed, the hash stayed the same, and `why` went on showing the old success.

The decision:
- The fingerprint (`oracle-fingerprint.ts`) hashes only the sensor fields: kind, command, replay_contract, timeout_ms and red_ref.
- Freshness comes from `replayCheckoutUnchanged`. It requires an empty `git diff <runner.sha> -- . ':(exclude).ai'` and no untracked file outside `.ai/`.

The cost: any commit outside `.ai/` turns the result into "unknown" until the next replay. That is accepted, because claiming freshness without proof is what lost credibility in the first place.

Related: a red/green pair does not prove an incident (`2026-12-14-gotcha-red-green-does-not-prove-an-incident`). Display a replay as what it observed, and show an incident only as declared.

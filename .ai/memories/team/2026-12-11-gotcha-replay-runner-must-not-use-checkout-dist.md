---
id: 2026-12-11-gotcha-replay-runner-must-not-use-checkout-dist
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - scripts/replay/lib.mjs
    - packages/cli/src/utils/replay.ts
    - packages/core/src/replay.ts
  symbols: []
tags: []
created_at: '2026-12-11T22:41:30.926Z'
validated_by: auto
rule: 'When a replay runner needs the Hivelore CLI of a revision, use the published package of its exact release tag or build that revision''s worktree, never the checkout''s dist: the dist can be stale or carry uncommitted changes, so a ''pass at HEAD'' would be attributed to the wrong code.'
verified_by: 'Codex review in AgentHub (binary reported 0.69.0 on HEAD 892a62f); after the fix, red shows @hivelore/cli@0.65.0 (published, tag v0.65.0), green on HEAD shows @hivelore/cli@0.68.4 (published, tag v0.68.4), and 8f3cdaa (no tag) shows ''build of 8f3cdaa (0.68.2)''.'
cannot_detect: 'Whether a revision''s own build is reproducible (lockfile drift, network-only dependencies): an unreproducible build reports unavailable, it is not detected as such.'
---
# Gotcha Replay Runner Must Not Use Checkout Dist

During 0.69.0, the first replay runners reused `packages/cli/dist` whenever the tree under test had the same SHA as HEAD. Codex caught that the binary announced 0.69.0 (the uncommitted work) while HEAD was 892a62f, the 0.68.4 release. The "green" verdict was therefore proving uncommitted code, not the commit it named.

`scripts/replay/lib.mjs` `resolveCli()` now picks the CLI as follows:
- If the revision is exactly a release tag, it uses the published `@hivelore/cli@<version>`.
- Otherwise it runs `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts`, then `pnpm --filter @hivelore/cli... build`, inside that revision's worktree. This takes about 17 s.
- If neither works, the side is `unavailable`.

`--offline` fails when a tarball is missing from the store, so use `--prefer-offline`.

The same reasoning applies to the runner itself. A tree-contract result records `runner: {sha, working_copy}`. A run from a checkout with uncommitted changes outside `.ai/` is shown as a working check, never as "Proven". Re-run the replay after committing the runner.

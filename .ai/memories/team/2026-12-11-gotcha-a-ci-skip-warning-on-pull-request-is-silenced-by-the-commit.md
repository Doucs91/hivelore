---
id: 2026-12-11-gotcha-a-ci-skip-warning-on-pull-request-is-silenced-by-the-commit
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/github-action/src/run.ts
    - packages/cli/src/commands/init.ts
  symbols: []
tags:
  - cli
  - github-action
created_at: '2026-12-11T22:13:34.782Z'
validated_by: auto
rule: 'When a check must report a CI-skip directive in a PR, run it on pull_request_target (metadata only, no checkout): GitHub skips push and pull_request workflows when the head commit carries the directive, so a pull_request job never runs in exactly that case.'
verified_by: 'Codex review of the 0.68.4 patch against GitHub''s skip-workflow-runs docs; guard script replayed on sample PR data and on PR #15 metadata'
cannot_detect: 'No live GitHub run of the pull_request_target guard on a PR whose head carries [skip ci] yet'
---
# A CI-skip warning on pull_request is silenced by the commit it warns about

GitHub honours [skip ci] / [ci skip] / [no ci] / [skip actions] / [actions skip] / skip-checks: true on push and pull_request events only. The 0.68.4 PR-comment warning lived in a pull_request job, so a promotion PR whose last commit is the bot's 'chore: hivelore sync [skip ci]' (the #8 incident shape) would skip the very job that warns. The generated hivelore-sync.yml therefore has a skip-ci-guard job on pull_request_target with pull-requests: read and no checkout: pull_request_target runs with the base repo's token, so it must never check out or run PR code.

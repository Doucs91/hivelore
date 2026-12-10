---
id: 2026-12-10-gotcha-caller-regex-needs-vm-timeout
scope: team
type: gotcha
status: validated
anchor:
  paths:
    - packages/mcp/src/regex-budget.ts
    - packages/mcp/src/tools/propose-sensor.ts
    - packages/mcp/src/ast-sensors.ts
    - packages/cli/src/commands/sensors.ts
  symbols:
    - runWithin
    - createRegexBudget
    - boundedRegexTest
tags:
  - security
  - redos
  - sensors
created_at: '2026-12-10T18:30:56.849Z'
evidence: tested
validated_by: auto
rule: 'When code runs a regex the caller wrote (sensor pattern/absent) on text the caller can influence, run it through runWithin/createRegexBudget (packages/mcp/src/regex-budget.ts), because RegExp#test is synchronous and a setTimeout can never interrupt it; only the node:vm timeout (V8 watchdog) can.'
verified_by: packages/mcp/test/propose-sensor-redos.test.ts (each runaway case refused in about 2 s) and the CLI integration test for sensors propose
cannot_detect: 'Stored sensors evaluated later by the commit gate and the PreToolUse hook (core runSensors) are not time-bounded; they come from committed .ai/ files, trusted like code.'
---
# Gotcha Caller Regex Needs Vm Timeout

A catastrophic-backtracking pattern (`^(a+)+$` on "aaaa…!") inside `RegExp#test` blocks the event loop until it finishes, which can take hours. In the stdio MCP server that froze every other tool call (ReDoS reported 2026-12-10, fixed in 0.68.3).

- A timer cannot help: its callback only runs once the loop is free, so after the regex has finished.
- `vm.Script#runInContext(ctx, { timeout })` can: V8's watchdog terminates the running script, including host closures it calls (a regex in the main realm, or a whole `judgeProposedSensor` call), and throws `ERR_SCRIPT_EXECUTION_TIMEOUT`. Measured on Node 24: it stops at the timeout to the millisecond.
- It bounds synchronous work only: a promise escapes it. Keep the bounded closure synchronous.
- Length caps alone do not fix it: `^(a+)+$` against 40 characters is already exponential.

`createRegexBudget()` shares one budget (2 s) across every check of one proposal, so the total stall is bounded, not the stall per check.

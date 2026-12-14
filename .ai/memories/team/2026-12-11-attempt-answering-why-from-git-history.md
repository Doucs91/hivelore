---
id: 2026-12-11-attempt-answering-why-from-git-history
scope: team
type: attempt
status: validated
anchor:
  paths:
    - packages/core/src/why.ts
    - packages/core/src/seed-git.ts
  symbols: []
tags: []
created_at: '2026-12-12T00:48:25.860Z'
---
# Answering `why` from git history alone (no corpus): one past fix and its shipped test for a file:line

**Why it failed / do NOT use:** Blind-judged on 50 tasks drawn before the finder was written (5 public repositories, one judge): 14 answers, 5 useful (36%, bar set beforehand at 70%), 4 misleading. Plain `git log` did worse per answer: 37 answers, 7 useful, 14 misleading. Matching on the same line or the same enclosing symbol does not mean the past fix bears on the task. File-level coverage (about 85% of recent commits in well-tested repositories) looked like success and was not. Mining a regex from fix diffs gave no solid case at all: imports, versions, renames.

**Instead, use:** Capture the proof when the fix ships, while the incident is known: of 30 fixes that added a named test, 22 tests failed on the parent and passed on the fix (5 failed only because the function did not exist yet, 3 could not run). Judge any retrieval feature on usefulness for a task, never on coverage, with the sample and the bar fixed first.

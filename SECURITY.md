# Security policy

## Reporting a vulnerability

Please report it privately, not in a public issue:
[open a private report](https://github.com/Doucs91/hivelore/security/advisories/new) (GitHub private
vulnerability reporting).

We acknowledge every report, agree on a disclosure date with the reporter, and publish a GitHub
Security Advisory once the fix is released. Reporters who wish it are credited in the advisory, the
`CHANGELOG.md` and the release notes.

## Supported versions

The four packages (`@hivelore/core`, `@hivelore/cli`, `@hivelore/mcp`, `@hivelore/embeddings`) are
released together. Fixes ship in a new patch release of all four; only the latest release is supported.

## Threat model

- **The MCP server speaks stdio only.** `@hivelore/mcp` opens no network listener: its caller is the
  agent client the developer launched, which usually holds the same shell access as the developer.
  Exposing the server over a network through a third-party bridge is not a supported deployment; if
  you do it, put authentication in front of it.
- **No tool should hang or crash because of its input**, even from that trusted caller.
  Caller-supplied regexes are time-bounded and length-capped for that reason.
- **Repository content under `.ai/` is trusted like code.** A committed sensor runs in the commit gate,
  and `shell`/`test` sensors execute their command when `enforcement.runCommandSensors` is `true`.
  Review changes to `.ai/` as you review code.

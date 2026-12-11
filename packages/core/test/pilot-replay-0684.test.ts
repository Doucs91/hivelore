import { describe, expect, it } from "vitest";
import { findDocCaveats, taskDocKeys, type DocFile } from "../src/index.js";

// Pilot replay of field report #9 §1 (2026-12-11): the doc warned about `worker-src`. 0.68.3
// surfaced the warning at edit time (the key is in the edit) but not in the briefing asked while
// planning "add worker-src": that path passed no keys, so the warning reduced to a pointer.
const securityDoc: DocFile = {
  path: "docs/security.md",
  content: [
    "# Security headers",
    "",
    "## Content Security Policy",
    "",
    "The CSP lives in `config/csp.ts`. Keep `script-src` strict.",
    "",
    "Warning: enforcing `worker-src` would break the PDF viewer — pdf.js spawns its worker from a blob URL,",
    "and the refusal happens inside the worker, so headless CI never sees it.",
  ].join("\n"),
};

describe("doc caveats reach the planning briefing (#9 pilot)", () => {
  it("taskDocKeys lifts the keys a task names, backticked or compound", () => {
    expect(taskDocKeys("tighten the CSP: add worker-src")).toEqual(["worker-src"]);
    expect(taskDocKeys("set `spring.jpa.open-in-view` to false")).toEqual(["spring.jpa.open-in-view"]);
    expect(taskDocKeys("fix the login page")).toEqual([]);
    expect(taskDocKeys(undefined)).toEqual([]);
  });

  it("with the task's keys, the briefing gets the warning instead of a pointer", () => {
    const before = findDocCaveats([securityDoc], { files: ["config/csp.ts"] });
    expect(before.caveats).toEqual([]);
    expect(before.mentions.map((m) => m.line)).toEqual([5]);

    const after = findDocCaveats([securityDoc], { files: ["config/csp.ts"], keys: taskDocKeys("tighten the CSP: add worker-src") });
    expect(after.caveats).toHaveLength(1);
    expect(after.caveats[0]).toMatchObject({ doc: "docs/security.md", line: 7, target: "worker-src", via: "key" });
  });

  it("a task that names no key keeps the quiet default (plain mention → pointer)", () => {
    const result = findDocCaveats([securityDoc], { files: ["config/csp.ts"], keys: taskDocKeys("refactor the CSP builder") });
    expect(result.caveats).toEqual([]);
  });
});

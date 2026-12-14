import { describe, expect, it } from "vitest";
import { missingBlindSpot } from "../src/commands/memory-approve.js";

// Pilot replay of field report #9 §1: a decision validated on "no reports for 7 days" stayed
// `validated · must_read` with no stated limit. Approval now asks for it.
describe("missingBlindSpot", () => {
  it("asks for decisions and gotchas without cannot_detect", () => {
    expect(missingBlindSpot({ type: "decision" })).toBe(true);
    expect(missingBlindSpot({ type: "gotcha", cannot_detect: "  " })).toBe(true);
  });
  it("is satisfied once the limit is stated, and ignores other types", () => {
    expect(missingBlindSpot({ type: "decision", cannot_detect: "browser-only worker refusals" })).toBe(false);
    expect(missingBlindSpot({ type: "convention" })).toBe(false);
    expect(missingBlindSpot({ type: "attempt" })).toBe(false);
  });
});

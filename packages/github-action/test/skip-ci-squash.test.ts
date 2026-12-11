import { describe, expect, it } from "vitest";

// The module runs `main()` on import unless this is set (see the bottom of run.ts).
process.env.HIVELORE_ACTION_TEST = "1";
const { formatComment, skipCiSquashRisk } = await import("../src/run.js");

// Replay of field report #8 §1: a promotion PR carrying a legacy `chore: hivelore sync [skip ci]`
// bot commit was squash-merged; the squash message inherited the directive and the release on
// `main` never ran. No local hook sees a squash made on GitHub — the PR comment is the last warning.
const promotion = [
  { sha: "a".repeat(40), message: "feat: add booking reminders" },
  { sha: "b".repeat(40), message: "chore: hivelore sync [skip ci]" },
  { sha: "c".repeat(40), message: "fix: reminder timezone" },
];

describe("skipCiSquashRisk", () => {
  it("flags a CI-skip commit in a PR that changes code", () => {
    const risk = skipCiSquashRisk(promotion, [".ai/memories/team/x.md", "src/main/java/Reminder.java"]);
    expect(risk).toEqual([{ sha: "bbbbbbb", subject: "chore: hivelore sync [skip ci]" }]);
  });

  it("counts a script under docs/ and the old side of a rename as code", () => {
    expect(skipCiSquashRisk(promotion, ["docs/example.sh"])).toHaveLength(1);
    expect(skipCiSquashRisk(promotion, ["docs/A.md", "src/A.java"])).toHaveLength(1);
  });

  it("stays silent when the PR only touches the corpus or prose", () => {
    expect(skipCiSquashRisk(promotion, [".ai/memories/team/x.md", "docs/guide.md", "README.md"])).toEqual([]);
  });

  it("stays silent when no commit carries a directive", () => {
    expect(skipCiSquashRisk([promotion[0]!, promotion[2]!], ["src/app.ts"])).toEqual([]);
  });

  it("recognises every directive GitHub honours, in the body too, but not in # comment lines", () => {
    const files = ["src/app.ts"];
    expect(skipCiSquashRisk([{ sha: "d".repeat(40), message: "feat: x\n\nskip-checks: true" }], files)).toHaveLength(1);
    expect(skipCiSquashRisk([{ sha: "e".repeat(40), message: "feat: x [ci skip]" }], files)).toHaveLength(1);
    expect(skipCiSquashRisk([{ sha: "e".repeat(40), message: "feat: x [actions skip]" }], files)).toHaveLength(1);
    expect(skipCiSquashRisk([{ sha: "e".repeat(40), message: "feat: x [skip actions]" }], files)).toHaveLength(1);
    expect(skipCiSquashRisk([{ sha: "f".repeat(40), message: "feat: x\n# avoid [skip ci] here" }], files)).toEqual([]);
  });

  it("puts the warning at the top of the PR comment, even with no memory to show", () => {
    const risk = skipCiSquashRisk(promotion, ["src/app.ts"]);
    const body = formatComment("## Hivelore", new Map(), [], ["src/app.ts"], [], [], risk);
    const warning = body.indexOf("A squash-merge of this PR could skip CI");
    expect(warning).toBeGreaterThan(0);
    expect(warning).toBeLessThan(body.indexOf("No memories found"));
    expect(body).toContain("`bbbbbbb` `chore: hivelore sync [skip ci]`");
  });

  it("renders the untrusted commit subject inert (no live link, image or mention)", () => {
    const risk = skipCiSquashRisk(
      [{ sha: "9".repeat(40), message: "chore: ping @org/team ![x](https://evil.example/p.png) `rm` [skip ci]" }],
      ["src/app.ts"],
    );
    const body = formatComment("## Hivelore", new Map(), [], ["src/app.ts"], [], [], risk);
    expect(body).toContain("`chore: ping @org/team ![x](https://evil.example/p.png) 'rm' [skip ci]`");
  });
});

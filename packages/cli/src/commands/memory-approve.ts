import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Command } from "commander";
import {
  findProjectRoot,
  detectAgentContext,
  resolveHaivePaths,
  serializeMemory,
} from "@hivelore/core";
import { loadMemoriesFromDir } from "../utils/fs.js";
import { ui } from "../utils/ui.js";

/**
 * Validating a decision or gotcha that names no blind spot is how "validated · must_read" ended up
 * on "no violation reports for 7 days" — evidence that could never have seen the failing path
 * (field report #9 §1, replayed in the 2026-12-11 pilot). Approval is the human moment to ask.
 */
export function missingBlindSpot(fm: { type: string; cannot_detect?: string }): boolean {
  return (fm.type === "decision" || fm.type === "gotcha") && !fm.cannot_detect?.trim();
}

interface ApproveOptions {
  all?: boolean;
  pending?: boolean;
  dir?: string;
}

export function registerMemoryApprove(memory: Command): void {
  memory
    .command("approve [id]")
    .description("Mark a memory as 'validated'. Use --all to bulk-approve all proposed/draft memories.")
    .option("--all", "approve all proposed and draft memories at once")
    .option("--pending", "approve all memories with status 'proposed'")
    .option("-d, --dir <dir>", "project root")
    .action(async (id: string | undefined, opts: ApproveOptions) => {
      const root = findProjectRoot(opts.dir);
      const paths = resolveHaivePaths(root);
      if (!existsSync(paths.memoriesDir)) {
        ui.error(`No .ai/memories at ${root}.`);
        process.exitCode = 1;
        return;
      }

      const all = await loadMemoriesFromDir(paths.memoriesDir);
      const validatedBy = detectAgentContext().agent ? "agent" as const : "human" as const;

      // Bulk mode
      if (opts.all || opts.pending) {
        const candidates = all.filter((m) => {
          const s = m.memory.frontmatter.status;
          if (opts.all) return s === "proposed" || s === "draft";
          return s === "proposed";
        });
        if (candidates.length === 0) {
          ui.info(opts.all ? "No draft or proposed memories to approve." : "No proposed memories to approve.");
          return;
        }
        let count = 0;
        for (const found of candidates) {
          const next = {
            // Agents also invoke the CLI; transport alone is not proof of human review.
            frontmatter: { ...found.memory.frontmatter, status: "validated" as const, validated_by: validatedBy },
            body: found.memory.body,
          };
          await writeFile(found.filePath, serializeMemory(next), "utf8");
          count++;
        }
        ui.success(`Approved ${count} memor${count === 1 ? "y" : "ies"} (status=validated)`);
        const blind = candidates.filter((c) => missingBlindSpot(c.memory.frontmatter));
        if (blind.length > 0) {
          ui.info(
            `${blind.length} decision/gotcha name no blind spot — for each, say what its evidence could not see: ` +
            `hivelore memory update <id> --cannot-detect "…"  (${blind.slice(0, 3).map((c) => c.memory.frontmatter.id).join(", ")}${blind.length > 3 ? ", …" : ""})`,
          );
        }
        return;
      }

      // Single mode
      if (!id) {
        ui.error("Provide a memory id or use --all / --pending for bulk approval.");
        process.exitCode = 1;
        return;
      }

      const found = all.find((m) => m.memory.frontmatter.id === id);
      if (!found) {
        ui.error(`No memory with id "${id}".`);
        process.exitCode = 1;
        return;
      }

      const current = found.memory.frontmatter.status;
      if (current === "validated") {
        ui.info(`${id} is already validated.`);
        return;
      }
      if (current !== "proposed" && current !== "draft") {
        ui.warn(`Memory has status "${current}"; approve still sets it to validated.`);
      }

      const next = {
        frontmatter: { ...found.memory.frontmatter, status: "validated" as const, validated_by: validatedBy },
        body: found.memory.body,
      };
      await writeFile(found.filePath, serializeMemory(next), "utf8");
      ui.success(`Approved ${id} (status=validated, by=${validatedBy})`);
      ui.info(path.relative(root, found.filePath));
      if (missingBlindSpot(found.memory.frontmatter)) {
        ui.info(
          `What could this ${found.memory.frontmatter.type}'s evidence NOT see? Record it so agents get the limit with the rule: ` +
          `hivelore memory update ${id} --cannot-detect "…"`,
        );
      }
    });
}

import { appendFileSync } from "node:fs";
import { gitText } from "../git/worktree.js";
import { StaleReleaseError } from "./freshness.js";
import type { RunReleaseResult } from "./release.js";

function literalHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function writeReleaseCheckSummary(
  cwd: string,
  result: { release: RunReleaseResult } | { error: unknown },
): void {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary || process.env.GITHUB_EVENT_NAME !== "pull_request") return;

  let revision = "";
  try {
    const [commit, base] = gitText(
      cwd,
      "show",
      "-s",
      "--format=%h %p",
      "HEAD",
    ).split(" ");
    revision = base
      ? `Tested commit \`${commit}\` against base \`${base}\`.\n\n`
      : `Tested commit \`${commit}\`.\n\n`;
  } catch {
    // Keep the release check error visible when the checkout is missing.
  }
  let status: string;
  let details: string;
  let nextStep = "";
  if ("error" in result) {
    status = "Release check failed";
    if (result.error instanceof StaleReleaseError) {
      status = "Release plan is stale";
      details = result.error.releases
        .map(
          ({ intents, reason }) =>
            `${intents.map(({ target }) => target.tag).join(", ")}: ${reason}`,
        )
        .join("\n\n");
      nextStep =
        "\n\nRun `versionary run` on the base branch to refresh the release PR, then rerun this check.";
    } else {
      details =
        result.error instanceof Error
          ? result.error.message
          : String(result.error);
    }
  } else if (result.release.action === "release-skipped") {
    status = "No release checked";
    details = result.release.reason;
  } else {
    status = "Release plan checked";
    details = result.release.message;
  }
  try {
    appendFileSync(
      summary,
      `## ${status}\n\n${revision}<pre>${literalHtml(details)}</pre>${nextStep}\n`,
      "utf8",
    );
  } catch (error) {
    console.warn(
      `Could not write the release check summary. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

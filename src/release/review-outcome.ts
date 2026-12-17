import { getScmClient } from "../scm/client.js";
import type { ScmReleaseReviewOutcomeInput } from "../scm/types.js";
import { groupReleaseIntents } from "./freshness.js";
import type { ReleaseIntent } from "./state.js";

export async function reportReleaseReviewOutcome(
  cwd: string,
  intents: ReleaseIntent[],
  outcome: ScmReleaseReviewOutcomeInput["outcome"],
): Promise<void> {
  const ref = process.env.GITHUB_REF;
  if (
    process.env.GITHUB_EVENT_NAME !== "push" ||
    !process.env.GITHUB_REPOSITORY ||
    !ref?.startsWith("refs/heads/") ||
    intents.length === 0
  )
    return;
  const scm = getScmClient();
  for (const group of groupReleaseIntents(intents)) {
    const [{ sha, branch }] = group;
    const tags = new Set(group.map(({ target }) => target.tag));
    const scopedOutcome =
      "releases" in outcome
        ? { releases: outcome.releases.filter(({ tag }) => tags.has(tag)) }
        : outcome;
    if ("releases" in scopedOutcome && scopedOutcome.releases.length === 0)
      continue;
    try {
      await scm.reportReleaseReviewOutcome?.(
        {
          baseBranch: ref.slice("refs/heads/".length),
          headBranch: branch,
          mergeSha: sha,
          outcome: scopedOutcome,
        },
        { cwd },
      );
    } catch (error) {
      console.warn(
        `Could not update the release PR for ${sha.slice(0, 7)}. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

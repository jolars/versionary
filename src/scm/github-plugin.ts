import { Octokit } from "@octokit/rest";
import type { VersionaryPluginRuntime } from "../types/plugins.js";
import { renderGitHubContributors } from "./github-contributors.js";
import type {
  ScmClient,
  ScmClientContext,
  ScmCloseReviewRequestInput,
  ScmCloseReviewRequestResult,
  ScmListReviewRequestsInput,
  ScmReleaseMetadataInput,
  ScmReleaseMetadataResult,
  ScmReleaseReferenceCommentsInput,
  ScmReleaseReferenceCommentsRelease,
  ScmReleaseReferenceCommentsResult,
  ScmReleaseReviewOutcomeInput,
  ScmReviewRequestInput,
  ScmReviewRequestResult,
  ScmReviewRequestSummary,
} from "./types.js";

interface ParsedRepo {
  owner: string;
  repo: string;
}

interface GitHubErrorDetails {
  status?: number;
  message: string;
}

interface ReviewRequestBranchContext {
  headBranch: string;
  baseBranch: string;
}

function parseRepoSlug(input: string): ParsedRepo {
  const [owner, repo] = input.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid repo slug "${input}". Expected "owner/repo".`);
  }
  return { owner, repo };
}

function getRepoFromEnv(): ParsedRepo {
  const slug = process.env.GITHUB_REPOSITORY;
  if (!slug) {
    throw new Error("Missing GITHUB_REPOSITORY environment variable.");
  }
  return parseRepoSlug(slug);
}

function getGitHubToken(): string {
  const token =
    process.env.VERSIONARY_PR_TOKEN ??
    process.env.GH_TOKEN ??
    process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error(
      "Missing GitHub token. Set VERSIONARY_PR_TOKEN, GH_TOKEN, or GITHUB_TOKEN.",
    );
  }
  return token;
}

function parseGitHubError(error: unknown): GitHubErrorDetails {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status?: unknown }).status)
      : undefined;
  const message =
    error instanceof Error ? error.message : "Unknown GitHub API error";
  return { status, message };
}

async function retryGitHubRead<T>(request: () => Promise<T>): Promise<T> {
  for (const delay of [250, 500]) {
    try {
      return await request();
    } catch (error: unknown) {
      const { status } = parseGitHubError(error);
      // Octokit also reports connection failures as 500.
      if (
        status !== 500 &&
        status !== 502 &&
        status !== 503 &&
        status !== 504
      ) {
        throw error;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
  return request();
}

function repoRef(repo: ParsedRepo): string {
  return `${repo.owner}/${repo.repo}`;
}

function resolveHeadForList(repo: ParsedRepo, headBranch: string): string {
  const separator = headBranch.indexOf(":");
  if (separator === -1) {
    return `${repo.owner}:${headBranch}`;
  }
  const owner = headBranch.slice(0, separator);
  const branch = headBranch.slice(separator + 1);
  if (!owner || !branch || branch.includes(":")) {
    throw new Error(
      `Invalid head branch "${headBranch}". Expected "branch" or "owner:branch".`,
    );
  }
  return `${owner}:${branch}`;
}

function toReviewRequestState(
  pull: { state?: string; merged_at?: string | null },
  context: string,
): "open" | "closed" | "merged" {
  if (pull.state === "open") {
    return "open";
  }
  if (pull.merged_at) {
    return "merged";
  }
  if (pull.state === "closed") {
    return "closed";
  }
  throw new Error(
    `Unexpected pull request state "${String(pull.state)}" for ${context}.`,
  );
}

/**
 * GitHub hardening contract (see tests/github-plugin-hardening-matrix.test.ts):
 * - GITHUB_REPOSITORY must exist and use owner/repo format.
 * - Token precedence: VERSIONARY_PR_TOKEN -> GH_TOKEN -> GITHUB_TOKEN.
 * - Label application is best-effort for 404/422, but fails for other statuses.
 * - Release metadata lookup treats 404 as "missing, create release"; non-404 fails.
 */
async function ensureLabels(
  octokit: Octokit,
  repo: ParsedRepo,
  pullNumber: number,
  labels: string[],
  branchContext: ReviewRequestBranchContext,
): Promise<void> {
  if (labels.length === 0) {
    return;
  }

  try {
    await octokit.issues.addLabels({
      owner: repo.owner,
      repo: repo.repo,
      issue_number: pullNumber,
      labels,
    });
  } catch (error: unknown) {
    const { status, message } = parseGitHubError(error);
    if (status === 404 || status === 422) {
      return;
    }
    throw new Error(
      `Failed applying labels to pull request #${pullNumber}: [${repoRef(repo)} base=${branchContext.baseBranch} head=${branchContext.headBranch}] ${message}`,
    );
  }
}

function groupReleasesByIssue(
  releases: ScmReleaseReferenceCommentsRelease[],
): Map<number, ScmReleaseReferenceCommentsRelease[]> {
  const byIssue = new Map<number, ScmReleaseReferenceCommentsRelease[]>();
  for (const release of releases) {
    for (const reference of release.references) {
      const bucket = byIssue.get(reference) ?? [];
      if (!bucket.some((entry) => entry.tag === release.tag)) {
        bucket.push(release);
      }
      byIssue.set(reference, bucket);
    }
  }
  for (const bucket of byIssue.values()) {
    bucket.sort((a, b) => a.tag.localeCompare(b.tag));
  }
  return new Map([...byIssue.entries()].sort(([a], [b]) => a - b));
}

const RELEASE_REFERENCE_COMMENT_FOOTER =
  "Released by [Versionary](https://github.com/jolars/versionary).";

function renderReleaseLink(
  release: ScmReleaseReferenceCommentsRelease,
): string {
  if (release.name) {
    return `[\`${release.name}\` v${release.version}](${release.releaseUrl})`;
  }
  return `[version ${release.version}](${release.releaseUrl})`;
}

// Reads bodies of prior Versionary release-reference comments on an issue so we
// can avoid re-announcing a release that has already been posted (e.g. when an
// already-published target is re-processed on a later release run).
async function readExistingReferenceComments(
  octokit: Octokit,
  repo: { owner: string; repo: string },
  issueNumber: number,
): Promise<string> {
  const response = await octokit.issues.listComments({
    owner: repo.owner,
    repo: repo.repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  return response.data
    .map((comment) => comment.body ?? "")
    .filter((body) => body.includes(RELEASE_REFERENCE_COMMENT_FOOTER))
    .join("\n");
}

function renderReleaseReferenceCommentBody(
  releases: ScmReleaseReferenceCommentsRelease[],
): string {
  const footer = RELEASE_REFERENCE_COMMENT_FOOTER;
  if (releases.length === 1) {
    const release = releases[0];
    if (!release) {
      throw new Error("Expected at least one release for comment body.");
    }
    return `This is included in ${renderReleaseLink(release)}. :tada:\n\n${footer}`;
  }
  const bullets = releases
    .map((release) => `- ${renderReleaseLink(release)}`)
    .join("\n");
  return `This is included in the following releases: :tada:\n\n${bullets}\n\n${footer}`;
}

const RELEASE_OUTCOME_MARKER = "<!-- versionary-release-outcome -->";

async function findReleaseOutcomeComment(octokit: Octokit, pullId: string) {
  type Comment = { id: string; body: string; viewerDidAuthor: boolean };
  type Page = {
    node: {
      comments: {
        nodes: (Comment | null)[];
        pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
      };
    };
  };
  let before: string | null = null;
  do {
    const page: Page = await retryGitHubRead(() =>
      octokit.graphql<Page>(
        `query($id: ID!, $before: String) {
          node(id: $id) {
            ... on PullRequest {
              comments(last: 100, before: $before) {
                nodes { id body viewerDidAuthor }
                pageInfo { hasPreviousPage startCursor }
              }
            }
          }
        }`,
        { id: pullId, before },
      ),
    );
    const { nodes, pageInfo } = page.node.comments;
    const existing = nodes.find(
      (comment) =>
        comment?.viewerDidAuthor &&
        comment.body.startsWith(RELEASE_OUTCOME_MARKER),
    );
    if (existing) return existing;
    before = pageInfo.hasPreviousPage ? pageInfo.startCursor : null;
  } while (before);
}

export function createGitHubPlugin(): VersionaryPluginRuntime & ScmClient {
  return {
    name: "github",
    capabilities: [
      "scm.reviewRequest",
      "scm.releaseMetadata",
      "scm.releaseReferenceComments",
    ],
    provider: "github",
    async createOrUpdateReviewRequest(
      input: ScmReviewRequestInput,
      _context: ScmClientContext,
    ): Promise<ScmReviewRequestResult> {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      const listHead = resolveHeadForList(repo, input.headBranch);

      let existing: Awaited<ReturnType<typeof octokit.pulls.list>>["data"];
      try {
        const response = await octokit.pulls.list({
          owner: repo.owner,
          repo: repo.repo,
          state: "open",
          head: listHead,
          base: input.baseBranch,
          per_page: 100,
        });
        existing = response.data;
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed listing open pull requests for branch "${input.headBranch}" into "${input.baseBranch}": [${repoRef(repo)}] ${message}`,
        );
      }

      if (existing.length > 1) {
        const matches = existing.map((item) => `#${item.number}`).join(", ");
        throw new Error(
          `Ambiguous open pull request matches for "${input.headBranch}" into "${input.baseBranch}": [${repoRef(repo)}] ${matches}`,
        );
      }

      if (existing.length > 0) {
        const pr = existing[0];
        let updated: Awaited<ReturnType<typeof octokit.pulls.update>>["data"];
        try {
          const response = await octokit.pulls.update({
            owner: repo.owner,
            repo: repo.repo,
            pull_number: pr.number,
            title: input.title,
            body: input.body,
          });
          updated = response.data;
        } catch (error: unknown) {
          const { message } = parseGitHubError(error);
          throw new Error(
            `Failed updating pull request #${pr.number}: [${repoRef(repo)} base=${input.baseBranch} head=${input.headBranch}] ${message}`,
          );
        }
        await ensureLabels(octokit, repo, updated.number, input.labels ?? [], {
          baseBranch: input.baseBranch,
          headBranch: input.headBranch,
        });
        return {
          id: String(updated.id),
          number: updated.number,
          url: updated.html_url,
          state: toReviewRequestState(
            updated,
            `pull request #${updated.number} in ${repoRef(repo)}`,
          ),
        };
      }

      let created: Awaited<ReturnType<typeof octokit.pulls.create>>["data"];
      try {
        const response = await octokit.pulls.create({
          owner: repo.owner,
          repo: repo.repo,
          title: input.title,
          head: input.headBranch,
          base: input.baseBranch,
          body: input.body,
        });
        created = response.data;
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed creating pull request from "${input.headBranch}" into "${input.baseBranch}": [${repoRef(repo)}] ${message}`,
        );
      }
      await ensureLabels(octokit, repo, created.number, input.labels ?? [], {
        baseBranch: input.baseBranch,
        headBranch: input.headBranch,
      });
      return {
        id: String(created.id),
        number: created.number,
        url: created.html_url,
        state: toReviewRequestState(
          created,
          `pull request #${created.number} in ${repoRef(repo)}`,
        ),
      };
    },
    async listOpenReviewRequests(
      input: ScmListReviewRequestsInput,
      _context: ScmClientContext,
    ): Promise<ScmReviewRequestSummary[]> {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      const pulls: Awaited<ReturnType<typeof octokit.pulls.list>>["data"] = [];
      try {
        for (let page = 1; ; page += 1) {
          const response = await retryGitHubRead(() =>
            octokit.pulls.list({
              owner: repo.owner,
              repo: repo.repo,
              state: "open",
              base: input.baseBranch,
              per_page: 100,
              page,
            }),
          );
          pulls.push(...response.data);
          if (response.data.length < 100) {
            break;
          }
        }
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed listing open pull requests into "${input.baseBranch}": [${repoRef(repo)}] ${message}`,
        );
      }
      const requiredLabels = new Set(input.labels ?? []);
      return pulls
        .filter((pull) => pull.head.ref.startsWith(input.headBranchPrefix))
        .filter((pull) => {
          const labels = new Set(
            pull.labels
              .map((label) =>
                typeof label === "string" ? label : (label.name ?? ""),
              )
              .filter(Boolean),
          );
          return [...requiredLabels].every((label) => labels.has(label));
        })
        .map((pull) => ({
          id: String(pull.id),
          number: pull.number,
          url: pull.html_url,
          state: toReviewRequestState(
            pull,
            `pull request #${pull.number} in ${repoRef(repo)}`,
          ),
          baseBranch: pull.base.ref,
          headBranch: pull.head.ref,
          title: pull.title,
        }))
        .sort((a, b) => a.headBranch.localeCompare(b.headBranch));
    },
    async closeReviewRequestIfExists(
      input: ScmCloseReviewRequestInput,
      _context: ScmClientContext,
    ): Promise<ScmCloseReviewRequestResult> {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      const listHead = resolveHeadForList(repo, input.headBranch);

      let existing: Awaited<ReturnType<typeof octokit.pulls.list>>["data"];
      try {
        const response = await octokit.pulls.list({
          owner: repo.owner,
          repo: repo.repo,
          state: "open",
          head: listHead,
          base: input.baseBranch,
          per_page: 100,
        });
        existing = response.data;
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed listing open pull requests for branch "${input.headBranch}" into "${input.baseBranch}": [${repoRef(repo)}] ${message}`,
        );
      }

      if (existing.length > 1) {
        const matches = existing.map((item) => `#${item.number}`).join(", ");
        throw new Error(
          `Ambiguous open pull request matches for "${input.headBranch}" into "${input.baseBranch}": [${repoRef(repo)}] ${matches}`,
        );
      }
      if (existing.length === 0) {
        return { closed: false };
      }

      const pr = existing[0];
      let updated: Awaited<ReturnType<typeof octokit.pulls.update>>["data"];
      try {
        const response = await octokit.pulls.update({
          owner: repo.owner,
          repo: repo.repo,
          pull_number: pr.number,
          state: "closed",
        });
        updated = response.data;
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed closing pull request #${pr.number}: [${repoRef(repo)} base=${input.baseBranch} head=${input.headBranch}] ${message}`,
        );
      }

      try {
        await octokit.issues.createComment({
          owner: repo.owner,
          repo: repo.repo,
          issue_number: pr.number,
          body: input.reason,
        });
      } catch (error: unknown) {
        const { status, message } = parseGitHubError(error);
        if (status !== 404 && status !== 410) {
          throw new Error(
            `Failed commenting on closed pull request #${pr.number}: [${repoRef(repo)} base=${input.baseBranch} head=${input.headBranch}] ${message}`,
          );
        }
      }

      return {
        closed: true,
        number: updated.number,
        url: updated.html_url,
      };
    },
    async reportReleaseReviewOutcome(input: ScmReleaseReviewOutcomeInput) {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      const { data: pulls } = await retryGitHubRead(() =>
        octokit.repos.listPullRequestsAssociatedWithCommit({
          ...repo,
          commit_sha: input.mergeSha,
          per_page: 100,
        }),
      );
      const matches = pulls.filter(
        (pull) =>
          pull.merged_at &&
          pull.merge_commit_sha === input.mergeSha &&
          pull.base.ref === input.baseBranch &&
          pull.head.ref === input.headBranch &&
          pull.head.repo?.full_name.toLowerCase() ===
            repoRef(repo).toLowerCase(),
      );
      if (matches.length !== 1) return;
      const [pull] = matches;

      const outcome = input.outcome;
      const tagUrl = `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${repoRef(repo)}/releases/tag/`;
      const status =
        "correctiveUrl" in outcome
          ? `This release plan was stale when it merged. Review the [corrective release PR](${outcome.correctiveUrl}).`
          : [
              "Versionary published these tags.",
              "",
              ...outcome.releases.map(
                ({ tag, url }) =>
                  `- [\`${tag}\`](${url ?? tagUrl + encodeURIComponent(tag)})`,
              ),
            ].join("\n");
      const body = `${RELEASE_OUTCOME_MARKER}\n\n${status}`;
      const existing = await findReleaseOutcomeComment(octokit, pull.node_id);
      if (!existing) {
        await octokit.issues.createComment({
          ...repo,
          issue_number: pull.number,
          body,
        });
      } else if (existing.body !== body) {
        await octokit.graphql(
          `mutation($id: ID!, $body: String!) {
            updateIssueComment(input: { id: $id, body: $body }) { clientMutationId }
          }`,
          { id: existing.id, body },
        );
      }
    },
    async createReleaseMetadata(
      input: ScmReleaseMetadataInput,
      context: ScmClientContext,
    ): Promise<ScmReleaseMetadataResult> {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      try {
        const existing = await octokit.repos.getReleaseByTag({
          owner: repo.owner,
          repo: repo.repo,
          tag: input.tag,
        });
        return { url: existing.data.html_url, status: "exists" };
      } catch (error: unknown) {
        const { status, message } = parseGitHubError(error);
        if (status !== 404) {
          throw new Error(
            `Failed checking existing GitHub release for tag "${input.tag}": [${repoRef(repo)}] ${message}`,
          );
        }
      }
      const credits = input.contributors
        ? await renderGitHubContributors(
            octokit,
            repo,
            input.contributors,
            (message) => context.logger?.warn(message),
          )
        : "";
      let data: Awaited<ReturnType<typeof octokit.repos.createRelease>>["data"];
      try {
        const response = await octokit.repos.createRelease({
          owner: repo.owner,
          repo: repo.repo,
          tag_name: input.tag,
          name: input.tag,
          body: input.notes + credits,
          draft: input.draft ?? false,
          make_latest: input.makeLatest,
        });
        data = response.data;
      } catch (error: unknown) {
        const { message } = parseGitHubError(error);
        throw new Error(
          `Failed creating GitHub release for tag "${input.tag}": [${repoRef(repo)}] ${message}`,
        );
      }
      return { url: data.html_url, status: "created" };
    },
    async createReleaseReferenceComments(
      input: ScmReleaseReferenceCommentsInput,
      context: ScmClientContext,
    ): Promise<ScmReleaseReferenceCommentsResult> {
      const repo = getRepoFromEnv();
      const octokit = new Octokit({ auth: getGitHubToken() });
      const mode = input.mode ?? "best-effort";
      const releasesByIssue = groupReleasesByIssue(input.releases);
      const commented: number[] = [];
      for (const [reference, releases] of releasesByIssue) {
        let announcedText: string;
        try {
          announcedText = await readExistingReferenceComments(
            octokit,
            repo,
            reference,
          );
        } catch (error: unknown) {
          const { message } = parseGitHubError(error);
          if (mode === "strict") {
            throw new Error(
              `Failed listing existing comments on #${reference}: [${repoRef(repo)}] ${message}`,
            );
          }
          context.logger?.warn(
            `Could not check existing comments on #${reference}, posting anyway: [${repoRef(repo)}] ${message}`,
          );
          announcedText = "";
        }

        const pendingReleases = releases.filter(
          (release) => !announcedText.includes(release.releaseUrl),
        );
        if (pendingReleases.length === 0) {
          context.logger?.info(
            `Skipping release reference comment on #${reference}: already announced.`,
          );
          continue;
        }

        const body = renderReleaseReferenceCommentBody(pendingReleases);
        try {
          await octokit.issues.createComment({
            owner: repo.owner,
            repo: repo.repo,
            issue_number: reference,
            body,
          });
          commented.push(reference);
        } catch (error: unknown) {
          const { status, message } = parseGitHubError(error);
          if (mode === "strict") {
            throw new Error(
              `Failed creating release reference comment on #${reference}: [${repoRef(repo)}] ${message}`,
            );
          }
          if (status === 404 || status === 410 || status === 403) {
            context.logger?.warn(
              `Skipping release reference comment on #${reference}: [${repoRef(repo)}] ${message}`,
            );
            continue;
          }
          context.logger?.warn(
            `Skipping release reference comment on #${reference}: [${repoRef(repo)}] ${message}`,
          );
        }
      }
      return { commented };
    },
  };
}

import type { Octokit } from "@octokit/rest";
import type { ScmReleaseContributors } from "./types.js";

interface GitHubCommitAuthors {
  authors?: {
    nodes:
      | ({ email: string | null; user: { login: string } | null } | null)[]
      | null;
  };
}

export async function renderGitHubContributors(
  octokit: Octokit,
  repo: { owner: string; repo: string },
  contributors: ScmReleaseContributors,
  warn: (message: string) => void,
): Promise<string> {
  const loginsByEmail = new Map<string, string>();
  const batchSize = 25;
  const signal = AbortSignal.timeout(10_000);
  for (
    let offset = 0;
    offset < contributors.commits.length;
    offset += batchSize
  ) {
    const batch = contributors.commits.slice(offset, offset + batchSize);
    const variables = Object.fromEntries(
      batch.map((sha, index) => [`commit${index}`, sha]),
    );
    const aliases = Object.keys(variables);
    const definitions = aliases.map((alias) => `$${alias}: GitObjectID!`);
    const fields = aliases.map(
      (alias) =>
        `${alias}: object(oid: $${alias}) {
          ... on Commit { authors(first: 100) { nodes { email user { login } } } }
        }`,
    );
    try {
      const { repository } = await octokit.graphql<{
        repository: Record<string, GitHubCommitAuthors | null> | null;
      }>(
        `query($owner: String!, $repo: String!, ${definitions.join(", ")}) {
          repository(owner: $owner, name: $repo) { ${fields.join("\n")} }
        }`,
        { ...repo, ...variables, request: { signal } },
      );
      for (const commit of Object.values(repository ?? {})) {
        for (const actor of commit?.authors?.nodes ?? []) {
          const login = actor?.user?.login;
          if (actor?.email && login && /^[a-z0-9][a-z0-9-]*$/iu.test(login)) {
            loginsByEmail.set(actor.email.toLowerCase(), login);
          }
        }
      }
    } catch {
      warn(
        "Could not resolve all GitHub contributor accounts. Using Git display names where needed.",
      );
      break;
    }
  }

  const authorsByEmail = new Map<string, { name: string; login?: string }>();
  for (const author of contributors.authors) {
    const email = author.canonicalEmail.toLowerCase();
    const login = loginsByEmail.get(author.email.toLowerCase());
    if (!authorsByEmail.has(email) || login) {
      authorsByEmail.set(email, { name: author.name, login });
    }
  }
  const credits = new Map<string, string>();
  for (const { name, login } of authorsByEmail.values()) {
    const label = login
      ? `@${login}`
      : name.replace(/[\\`*_[\]<>@&~|#]/gu, "\\$&");
    credits.set(login ? label.toLowerCase() : label, label);
  }
  const lines = [...credits.values()]
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((label) => `- ${label}`);
  return lines.length
    ? `\n\n## ${contributors.newOnly ? "New Contributors" : "Contributors"}\n\n${lines.join("\n")}`
    : "";
}

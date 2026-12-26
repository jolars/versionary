import { execFileSync } from "node:child_process";
import { resolveReleaseBase } from "../git/commits.js";
import {
  gitText,
  undoReleaseChanges,
  withTemporaryWorktree,
} from "../git/worktree.js";
import type { ScmReleaseContributors } from "../scm/types.js";
import { isReleaseCommitMessage } from "./commit.js";
import { createReleasePlan } from "./plan.js";
import { type ReleaseIntent, readReleaseTargets } from "./state.js";

const contactPattern = /^(.+) <([^\s<>]+)>$/u;
const botIdentity = /\[bot\](?: <|@)/iu;

function readContributorIdentities(
  cwd: string,
  hashes: string[],
): ScmReleaseContributors | undefined {
  if (!hashes.length) return undefined;

  const identities = execFileSync(
    "git",
    [
      "log",
      "--no-walk=unsorted",
      "--no-merges",
      "--stdin",
      "--format=%x00%H%n%an <%ae>%n%(trailers:key=Co-authored-by,valueonly,unfold)",
    ],
    {
      cwd,
      input: hashes.join("\n"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const records = identities
    .split("\0")
    .slice(1)
    .map((record) => record.split("\n"));
  const commits = records.map(([sha]) => sha);
  const contacts = [
    ...new Set(
      records.flatMap(([, ...lines]) => lines.map((line) => line.trim())),
    ),
  ].filter((line) => contactPattern.test(line) && !botIdentity.test(line));
  if (!contacts.length) return undefined;

  const canonicalContacts = execFileSync("git", ["check-mailmap", "--stdin"], {
    cwd,
    input: contacts.join("\n"),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  const authors = canonicalContacts.split("\n").flatMap((contact, index) => {
    const identity = contactPattern.exec(contact);
    if (!identity || botIdentity.test(contact)) return [];
    const [, name, canonicalEmail] = identity;
    const email = contacts[index].slice(
      contacts[index].lastIndexOf("<") + 1,
      -1,
    );
    return [{ name, email, canonicalEmail }];
  });
  return authors.length ? { commits, authors } : undefined;
}

export function collectReleaseContributors(
  cwd: string,
  packagePath: string,
  releaseSha: string,
  intent?: ReleaseIntent,
  newOnly = true,
): ScmReleaseContributors | undefined {
  // The intent points to the inputs used to prepare the changelog.
  const baseline = intent?.baselineSha;
  const source = gitText(
    cwd,
    "rev-parse",
    "--verify",
    "--end-of-options",
    baseline && !/^0+$/u.test(baseline)
      ? `${baseline}^{commit}`
      : `${intent?.sha ?? releaseSha}^1`,
  );
  return withTemporaryWorktree(cwd, source, (worktree) => {
    const replaces = intent?.replaces ?? [];
    undoReleaseChanges(worktree, replaces);
    const plan = createReleasePlan(worktree, {
      ignoredCommits: new Set(replaces),
    });
    const commits = plan.packages
      ? (plan.packages.find(({ path }) => path === packagePath)?.commits ?? [])
      : plan.commits;
    const contributors = readContributorIdentities(
      worktree,
      commits
        .filter(({ fullMessage }) => !isReleaseCommitMessage(fullMessage))
        .map(({ hash }) => hash),
    );
    if (!contributors) return undefined;
    if (!newOnly) return { ...contributors, newOnly };

    const packageTag = plan.packages
      ? readReleaseTargets(worktree).find(({ path }) => path === packagePath)
          ?.tag
      : undefined;
    const base = resolveReleaseBase(worktree, packageTag ?? plan.baselineSha);
    if (!base) return { ...contributors, newOnly };

    // Git shortlog applies the current mailmap to both authors and co-authors.
    const history = gitText(
      worktree,
      "shortlog",
      "-sne",
      "--no-merges",
      "--group=author",
      "--group=trailer:co-authored-by",
      base,
      "--",
    );
    const previousEmails = new Set(
      history
        .split("\n")
        .map((line) => contactPattern.exec(line)?.[2]?.toLowerCase()),
    );
    const authors = contributors.authors.filter(
      ({ canonicalEmail }) => !previousEmails.has(canonicalEmail.toLowerCase()),
    );
    return authors.length ? { ...contributors, authors, newOnly } : undefined;
  });
}

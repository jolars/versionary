import { loadConfig } from "../config/load-config.js";
import {
  gitText,
  undoReleaseChanges,
  withTemporaryWorktree,
} from "../git/worktree.js";
import { resolvePackageStrategyContext } from "../strategy/package-context.js";
import type { VersionaryConfig } from "../types/config.js";
import { buildInitialReleaseCohorts } from "./cohorts.js";
import { isReleaseCommitMessage } from "./commit.js";
import { resolveTargetReleaseMode } from "./mode.js";
import { createReleasePlan } from "./plan.js";
import {
  buildReleaseTargets,
  describeCandidateChangelogs,
  formatReleaseCommitTitle,
  materializeCandidateChanges,
  scopeReleasePlan,
} from "./pr.js";
import {
  hasLocalTag,
  type ReleaseIntent,
  type ReleaseTargetState,
  readRecordedPendingReleaseTargets,
  readReleaseIntents,
} from "./state.js";

export interface StaleRelease {
  intents: ReleaseIntent[];
  reason: string;
}

export class StaleReleaseError extends Error {
  constructor(readonly releases: StaleRelease[]) {
    const details = releases.map(
      ({ intents, reason }) =>
        `Stale release plan for ${intents.map(({ target }) => target.tag).join(", ")}. ${reason}`,
    );
    super(
      `${details.join("\n")}\nRun versionary pr on the base branch to prepare a corrective release PR.`,
    );
    this.name = "StaleReleaseError";
  }
}

export function failOnStaleReleases(stale: StaleRelease[]): void {
  if (stale.length > 0) throw new StaleReleaseError(stale);
}

export function groupReleaseIntents(
  intents: ReleaseIntent[],
): ReleaseIntent[][] {
  const groups = new Map<string, ReleaseIntent[]>();
  for (const intent of intents) {
    const group = groups.get(intent.sha) ?? [];
    group.push(intent);
    groups.set(intent.sha, group);
  }
  return [...groups.values()];
}

export function resolveIntentTagSha(
  config: VersionaryConfig,
  cohort: ReleaseIntent[],
  retryAt?: string,
): string {
  // Keep the shared source pinned once a cohort can be handed to external tools.
  return retryAt &&
    cohort.every(
      ({ target }) =>
        resolveTargetReleaseMode(config, target.path) === "versionary",
    )
    ? retryAt
    : cohort[0].sha;
}

function recoveryMessage(cwd: string, revision: string): string | undefined {
  const parents = gitText(cwd, "show", "-s", "--format=%P", revision)
    .split(" ")
    .filter(Boolean);
  if (
    !parents.length ||
    gitText(cwd, "diff-tree", "-r", "--name-only", parents[0], revision)
  ) {
    return undefined;
  }
  const message = gitText(cwd, "show", "-s", "--format=%B", revision);
  // A test merge or a regular merge can have an SCM-generated subject.
  return (
    (parents.length === 2 ? recoveryMessage(cwd, parents[1]) : undefined) ??
    (isReleaseCommitMessage(message) ? message : undefined)
  );
}

export function hasReleaseRecoveryAtHead(cwd: string): boolean {
  return recoveryMessage(cwd, "HEAD") !== undefined;
}

export function releaseRecoveryPaths(
  cwd: string,
  head: string,
  intents: ReleaseIntent[],
): ReadonlySet<string> | undefined {
  const message = recoveryMessage(cwd, head);
  if (!message) return undefined;
  const tags = new Set(
    [...message.matchAll(/^Versionary-Recovery-Tag: ([^\s]+)$/gmu)].map(
      (match) => match[1],
    ),
  );
  if (tags.size) {
    return new Set(
      intents
        .filter(({ target }) => tags.has(target.tag))
        .map(({ target }) => target.path),
    );
  }
  // Recoveries generated before the explicit tag trailer used the PR title.
  const title = message.split("\n")[0].replace(/ \(#\d+\)$/u, "");
  const groups = groupReleaseIntents(intents);
  const candidates = loadConfig(cwd).config["separate-release-prs"]
    ? groups
    : [intents, ...groups];
  const match = candidates.find(
    (group) =>
      group.length &&
      formatReleaseCommitTitle(group.map(({ target }) => target)) === title,
  );
  return match && new Set(match.map(({ target }) => target.path));
}

function publishedReplacementTags(cwd: string, revision: string): string[] {
  const tagged = new Set(
    gitText(cwd, "tag", "--points-at", revision).split("\n").filter(Boolean),
  );
  if (!tagged.size) return [];
  return withTemporaryWorktree(cwd, revision, (worktree) => {
    const targets = readRecordedPendingReleaseTargets(worktree).filter(
      ({ tag }) => tagged.has(tag),
    );
    return readReleaseIntents(worktree, targets)
      .filter(({ sha }) => sha === revision)
      .map(({ target }) => target.tag);
  });
}

function candidatePlan(
  cwd: string,
  intents: ReleaseIntent[],
  separate: boolean,
  ignoredCommits: string[],
) {
  const plan = createReleasePlan(cwd, {
    ignoredCommits: new Set(ignoredCommits),
  });
  if (!separate) return plan;
  const selected = new Set(intents.map(({ target }) => target.path));
  for (const cohort of buildInitialReleaseCohorts(plan)) {
    if (cohort.some((packagePath) => selected.has(packagePath))) {
      for (const packagePath of cohort) selected.add(packagePath);
    }
  }
  return scopeReleasePlan(plan, [...selected]);
}

function describePlan(
  cwd: string,
  plan: ReturnType<typeof createReleasePlan>,
  separate: boolean,
) {
  const { config } = loadConfig(cwd);
  const targets = plan.nextVersion
    ? buildReleaseTargets(cwd, plan, config)
    : [];
  return {
    targets,
    notes: describeCandidateChangelogs(cwd, plan, separate, "2000-01-01").notes,
    artifacts: targets.map(({ path: packagePath }) => {
      const pkg = config.packages?.[packagePath] ?? {};
      const context = resolvePackageStrategyContext(config, packagePath, pkg);
      return {
        packagePath,
        strategy: context.strategy.name,
        versionFile: context.versionFile,
        rules: pkg["extra-files"] ?? [],
      };
    }),
  };
}

function checkMergedChangelogs(
  cwd: string,
  sha: string,
  notes: ReturnType<typeof describeCandidateChangelogs>["notes"],
): string[] {
  return notes
    .filter(({ file, section, format }) => {
      const [header, ...body] = section.trimEnd().split("\n");
      const normalizeHeader = (line: string) =>
        format === "r-news"
          ? line.trimEnd()
          : line.replace(/ \(\d{4}-\d{2}-\d{2}\)\s*$/u, "").trimEnd();
      let lines: string[];
      try {
        lines = gitText(
          cwd,
          "show",
          `${sha}:./${file.replaceAll("\\", "/")}`,
        ).split(/\r?\n/u);
      } catch {
        return true;
      }
      const start = lines.findIndex(
        (line) => normalizeHeader(line) === normalizeHeader(header),
      );
      if (start < 0) return true;
      const heading = format === "r-news" ? /^#\s/u : /^##\s/u;
      const end = lines.findIndex(
        (line, index) => index > start && heading.test(line),
      );
      const actual = new Set(
        lines
          .slice(start + 1, end === -1 ? undefined : end)
          .map((line) => line.trimEnd()),
      );
      return body.some((line) => line.trim() && !actual.has(line.trimEnd()));
    })
    .map(({ file }) => file);
}

function targetSummary(targets: ReleaseTargetState[]): string {
  return targets
    .map(({ path, tag, version, dependencies }) =>
      JSON.stringify([path, tag, version, [...(dependencies ?? [])].sort()]),
    )
    .sort()
    .join("\n");
}

function checkMergedArtifacts(
  worktree: string,
  plan: ReturnType<typeof createReleasePlan>,
  separate: boolean,
  source: string,
  tagSha: string,
): string | undefined {
  const { artifactFiles } = materializeCandidateChanges(worktree, plan, {
    baselineSha: source,
    separate,
  });
  const mismatches = [...new Set(artifactFiles)].filter((file) => {
    try {
      const tagged = gitText(
        worktree,
        "rev-parse",
        "--verify",
        `${tagSha}:./${file.replaceAll("\\", "/")}`,
      );
      return tagged !== gitText(worktree, "hash-object", "--", file);
    } catch {
      return true;
    }
  });
  return mismatches.length
    ? `Generated release files differ in ${mismatches.join(", ")}.`
    : undefined;
}

export function findStaleReleases(
  cwd: string,
  intents: ReleaseIntent[],
  options: {
    paths?: ReadonlySet<string>;
    // For an empty recovery PR or its preparation, check the later tree it
    // would tag, after temporarily reversing the earlier release changes.
    retryAt?: string;
    retryPaths?: ReadonlySet<string>;
  } = {},
): StaleRelease[] {
  const { config } = loadConfig(cwd);
  const separate = config["separate-release-prs"] ?? false;
  const stale: StaleRelease[] = [];
  for (const group of groupReleaseIntents(intents)) {
    const selected = group.filter(
      ({ target }) => !options.paths || options.paths.has(target.path),
    );
    if (selected.length === 0) continue;
    const [{ sha, baselineSha, replaces }] = group;
    const published = replaces.flatMap((revision) =>
      publishedReplacementTags(cwd, revision),
    );
    if (published.length > 0) {
      throw new Error(
        `A release being corrected has since been tagged (${published.join(", ")}). Review the published state before regenerating this release.`,
      );
    }
    if (selected.every(({ target }) => hasLocalTag(cwd, target.tag))) continue;
    // Older manifests may omit the preparation tip or use the null Git SHA.
    if (!baselineSha || /^0+$/u.test(baselineSha)) continue;
    let source: string;
    let parent: string;
    try {
      parent = gitText(cwd, "rev-parse", "--verify", `${sha}^1`);
      source = gitText(
        cwd,
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${baselineSha}^{commit}`,
      );
      gitText(cwd, "merge-base", "--is-ancestor", source, parent);
    } catch (error) {
      if (gitText(cwd, "rev-parse", "--is-shallow-repository") === "true") {
        throw new Error(
          "Release validation requires full Git history. Fetch the full branch history and tags, then retry.",
          { cause: error },
        );
      }
      stale.push({
        intents: group,
        reason: `Preparation commit ${baselineSha.slice(0, 7)} is outside the release merge's base history.`,
      });
      continue;
    }
    // A configuration change on trunk must not turn a pending PR into a
    // direct release. Preserve direct-mode retry behavior for its own intents.
    if (
      !replaces.length &&
      parent === source &&
      config["review-mode"] === "direct" &&
      loadConfig(cwd, source).config["review-mode"] === "direct"
    )
      continue;
    const retryAt =
      options.retryPaths &&
      !group.some(({ target }) => options.retryPaths?.has(target.path))
        ? undefined
        : options.retryAt;
    const tagSha = resolveIntentTagSha(config, group, retryAt);
    const retry = tagSha !== sha;
    const base = retry ? tagSha : parent;
    if (source === base) continue;

    const original = withTemporaryWorktree(cwd, source, (worktree) => {
      undoReleaseChanges(worktree, replaces);
      return describePlan(
        worktree,
        candidatePlan(worktree, group, separate, replaces),
        separate,
      );
    });
    const restored = retry ? [sha, ...replaces] : replaces;
    const reason = withTemporaryWorktree(cwd, base, (worktree) => {
      undoReleaseChanges(worktree, restored);
      const ignored =
        retry && recoveryMessage(cwd, base) ? [...restored, base] : restored;
      const plan = candidatePlan(worktree, group, separate, ignored);
      const current = describePlan(worktree, plan, separate);
      if (targetSummary(original.targets) !== targetSummary(current.targets)) {
        const tags = current.targets.map(({ tag }) => tag).join(", ");
        return tags
          ? `The current plan calls for ${tags}.`
          : "There are no remaining releasable changes.";
      }
      if (JSON.stringify(original.notes) !== JSON.stringify(current.notes)) {
        const old = new Map(
          original.notes.map(({ file, section }) => [file, section]),
        );
        const files = current.notes
          .filter(({ file, section }) => old.get(file) !== section)
          .map(({ file }) => file);
        return files.length
          ? `Release notes changed in ${files.join(", ")}.`
          : "The release changelog changed.";
      }
      if (
        JSON.stringify(original.artifacts) !== JSON.stringify(current.artifacts)
      ) {
        return "Version or artifact rules changed.";
      }

      const missingNotes = checkMergedChangelogs(
        worktree,
        tagSha,
        current.notes,
      );
      if (missingNotes.length) {
        return `Generated release notes are missing or incomplete in ${missingNotes.join(", ")}.`;
      }
      // Strategies determine their outputs while writing, including secondary
      // version files and lockfiles newly added on the base branch.
      if (current.targets.length) {
        return checkMergedArtifacts(worktree, plan, separate, source, tagSha);
      }
      return undefined;
    });
    if (reason) {
      const upcoming = gitText(
        cwd,
        "log",
        "--first-parent",
        "-5",
        "--format=%h %s",
        `${source}..${base}`,
      );
      stale.push({
        intents: group,
        reason: upcoming
          ? `${reason}\nCommits since preparation\n${upcoming}`
          : reason,
      });
    }
  }
  return stale;
}

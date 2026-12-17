import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pruneCommitOverrides } from "../config/commit-overrides.js";
import { loadConfig } from "../config/load-config.js";
import type { ParsedCommit } from "../git/commits.js";
import { ensureGitIdentity } from "../git/identity.js";
import { redactCredentials } from "../git/redact.js";
import {
  gitText,
  undoReleaseChanges,
  withTemporaryWorktree,
} from "../git/worktree.js";
import { getScmClient } from "../scm/client.js";
import {
  resolvePackageStrategyContext,
  resolveReleaseName,
} from "../strategy/package-context.js";
import type {
  StrategyFinalizeContext,
  StrategyVersionWriteContext,
  VersionStrategy,
} from "../strategy/types.js";
import type {
  VersionaryChangelogFormat,
  VersionaryConfig,
} from "../types/config.js";
import type { VersionaryPluginContext } from "../types/plugins.js";
import { applyConfiguredArtifactRules } from "./artifact-rules.js";
import {
  extractUnreleasedNotes,
  prependChangelog,
  renderReleaseNotesSection,
  renderReleasePlanChangelog,
  renderReviewRequestFooter,
  renderRNewsReleaseNotes,
} from "./changelog.js";
import {
  buildInitialReleaseCohorts,
  resolveSeparateReleaseBranch,
  resolveSeparateReleaseBranchPrefix,
  stabilizeReleaseCohorts,
} from "./cohorts.js";
import {
  createReleasePlan,
  getChangelogDefaults,
  type ReleasePlan,
  resolvePackageDependencies,
} from "./plan.js";
import {
  hasFullyUntaggedPendingRelease,
  hasLocalTag,
  type ReleaseIntent,
  type ReleaseTargetState,
  readPendingReleaseCohorts,
  writeBaselineSha,
  writePackageReleaseState,
} from "./state.js";

const SAFE_DIRTY_FILES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
]);
const VERSIONARY_RELEASE_TRAILER = "Versionary-Release: true";

/**
 * Read the manual-notes ("Unreleased") prose from the top of a changelog file.
 * Returns an empty string when the file is absent or has no notes block.
 */
export function readChangelogHighlights(
  cwd: string,
  changelogFile: string,
  format: VersionaryChangelogFormat,
): string {
  const changelogPath = path.join(cwd, changelogFile);
  if (!fs.existsSync(changelogPath)) {
    return "";
  }
  const existing = fs.readFileSync(changelogPath, "utf8");
  return extractUnreleasedNotes(existing, format).highlights;
}

export interface ResolvedReleaseHighlights {
  highlights: string;
  source: "changelog" | "none";
}

/**
 * Resolve release highlights from the editable "Unreleased" section at the top
 * of the changelog.
 */
export function resolveReleaseHighlights(
  cwd: string,
  changelogFile: string,
  format: VersionaryChangelogFormat,
): ResolvedReleaseHighlights {
  const fromChangelog = readChangelogHighlights(cwd, changelogFile, format);
  if (fromChangelog.length > 0) {
    return { highlights: fromChangelog, source: "changelog" };
  }

  return { highlights: "", source: "none" };
}

function listTrackedDirtyFiles(cwd: string): string[] {
  const status = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=no"],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  );

  return status
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.slice(3))
    .map((pathPart) => {
      const renameParts = pathPart.split(" -> ");
      return renameParts.at(-1) ?? pathPart;
    })
    .map((filePath) => filePath.trim())
    .filter((filePath) => filePath.length > 0);
}

export function splitSafeDirtyFiles(files: string[]): {
  ignored: string[];
  blocking: string[];
} {
  const ignored: string[] = [];
  const blocking: string[] = [];
  for (const file of files) {
    const basename = path.basename(file);
    if (SAFE_DIRTY_FILES.has(basename)) {
      ignored.push(file);
      continue;
    }
    blocking.push(file);
  }
  return { ignored, blocking };
}

function ensureCleanWorktree(
  cwd: string,
  logger?: VersionaryPluginContext["logger"],
): void {
  const dirtyFiles = listTrackedDirtyFiles(cwd);
  const { ignored, blocking } = splitSafeDirtyFiles(dirtyFiles);

  if (blocking.length > 0) {
    throw new Error(
      `Working tree has tracked modifications before versionary pr:\n${blocking.join("\n")}\nCommit/stash tracked changes first.`,
    );
  }

  if (ignored.length > 0) {
    logger?.warn(
      `Ignoring safe tracked changes before versionary pr:\n${ignored.join("\n")}`,
    );
  }
}

function normalizeReleaseNameForTag(releaseName: string): string {
  return releaseName
    .trim()
    .replace(/^@/u, "")
    .replaceAll("/", "-")
    .replace(/\s+/gu, "-");
}

function getCommitTreeSha(cwd: string, revision: string): string {
  return execFileSync("git", ["rev-parse", `${revision}^{tree}`], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function resolveCommitDate(cwd: string, revision: string): string {
  return execFileSync("git", ["show", "-s", "--format=%cs", revision], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function hasOriginRemote(cwd: string): boolean {
  const remotes = execFileSync("git", ["remote"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
    .split("\n")
    .map((remote) => remote.trim())
    .filter((remote) => remote.length > 0);
  return remotes.includes("origin");
}

function remoteReleaseBranchExists(cwd: string, branch: string): boolean {
  if (!hasOriginRemote(cwd)) {
    return false;
  }
  const output = execFileSync(
    "git",
    ["ls-remote", "--heads", "origin", branch],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    },
  ).trim();
  return output.length > 0;
}

function fetchRemoteReleaseBranch(cwd: string, branch: string): string {
  const remoteRef = `refs/remotes/origin/${branch}`;
  execFileSync(
    "git",
    ["fetch", "--no-tags", "origin", `refs/heads/${branch}:${remoteRef}`],
    {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  return remoteRef;
}

export function buildReleaseTargets(
  cwd: string,
  plan: ReleasePlan,
  loadedConfig: ReturnType<typeof loadConfig>["config"],
): ReleaseTargetState[] {
  const releasingPaths = new Set(
    plan.packages?.filter((pkg) => pkg.nextVersion).map((pkg) => pkg.path) ?? [
      ".",
    ],
  );
  const releaseTargets: ReleaseTargetState[] = plan.packages
    ? plan.packages
        .filter((pkg) => pkg.nextVersion)
        .map((pkg) => {
          const dependencies = (pkg.dependencySourcePaths ?? []).filter(
            (dependencyPath) => releasingPaths.has(dependencyPath),
          );
          const releaseDependencies =
            dependencies.length > 0 ? { dependencies } : {};
          if (pkg.path === ".") {
            return {
              path: pkg.path,
              version: pkg.nextVersion ?? "",
              tag: `v${pkg.nextVersion ?? ""}`,
              ...releaseDependencies,
            };
          }
          const packageConfig = loadedConfig.packages?.[pkg.path] ?? {};
          const packageContext = resolvePackageStrategyContext(
            loadedConfig,
            pkg.path,
            packageConfig,
          );
          const releaseName = resolveReleaseName(
            cwd,
            pkg.path,
            packageConfig,
            packageContext.strategy,
            packageContext.config,
          );
          const tagPrefix = normalizeReleaseNameForTag(releaseName);
          return {
            path: pkg.path,
            version: pkg.nextVersion ?? "",
            tag: `${tagPrefix}-v${pkg.nextVersion ?? ""}`,
            ...releaseDependencies,
          };
        })
    : [
        {
          path: ".",
          version: plan.nextVersion ?? "",
          tag: `v${plan.nextVersion ?? ""}`,
        },
      ];

  const seenTags = new Map<string, string>();
  for (const target of releaseTargets) {
    const existingPath = seenTags.get(target.tag);
    if (existingPath) {
      throw new Error(
        `Duplicate release tag "${target.tag}" for packages "${existingPath}" and "${target.path}". Configure unique "package-name" values.`,
      );
    }
    seenTags.set(target.tag, target.path);
  }
  return releaseTargets;
}

interface PackageReleaseMetadata {
  packageName: string;
  tagPrefix: string;
}

function buildPackageReleaseMetadata(
  cwd: string,
  plan: ReleasePlan,
  loadedConfig: ReturnType<typeof loadConfig>["config"],
): Record<string, PackageReleaseMetadata> {
  const metadataByPath: Record<string, PackageReleaseMetadata> = {};
  for (const pkg of plan.packages ?? []) {
    if (!pkg.nextVersion || pkg.path === ".") {
      continue;
    }
    const packageConfig = loadedConfig.packages?.[pkg.path] ?? {};
    const packageContext = resolvePackageStrategyContext(
      loadedConfig,
      pkg.path,
      packageConfig,
    );
    const releaseName = resolveReleaseName(
      cwd,
      pkg.path,
      packageConfig,
      packageContext.strategy,
      packageContext.config,
    );
    metadataByPath[pkg.path] = {
      packageName:
        packageContext.strategy.readPackageName?.(cwd, packageContext.config) ??
        releaseName,
      tagPrefix: normalizeReleaseNameForTag(releaseName),
    };
  }
  return metadataByPath;
}

export function formatReleaseCommitTitle(
  releaseTargets: ReleaseTargetState[],
): string {
  if (releaseTargets.length === 0) {
    return "chore(release): v0.0.0";
  }
  const tags = releaseTargets.map((target) => target.tag);
  if (tags.length === 1) {
    return `chore(release): ${tags[0]}`;
  }
  return `chore(release): ${tags[0]} (+${tags.length - 1} more)`;
}

function recoveryCommitBody(targets: ReleaseTargetState[]): string {
  return [
    VERSIONARY_RELEASE_TRAILER,
    ...targets.map(({ tag }) => `Versionary-Recovery-Tag: ${tag}`),
  ].join("\n");
}

export interface PendingReleasePrResult {
  branch: string;
  title: string;
  updated: boolean;
  targets: ReleaseTargetState[];
  body: string;
}

function getCommitSubject(cwd: string, revision: string): string {
  return execFileSync("git", ["show", "-s", "--format=%s", revision], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function getFirstParent(cwd: string, revision: string): string {
  return execFileSync("git", ["rev-parse", `${revision}^`], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export function renderPendingReleaseReviewRequestBody(
  targets: ReleaseTargetState[],
): string {
  const releases = targets
    .map((target) => `- \`${target.tag}\` (${target.path})`)
    .join("\n");
  return `## Pending release recovery\n\nThis PR retries a release that did not reach the publish stage. Its empty release commit records the corrected CI-tested commit as the release target; it does not advance any versions.\n\n${releases}\n\n${renderReviewRequestFooter()}`;
}

/**
 * Recreate the release marker on the corrected base without advancing an
 * untagged version. The empty commit is intentional: the version and
 * changelog changes were already reviewed in the original release PR.
 */
export function preparePendingReleasePr(
  cwd = process.cwd(),
  options: { logger?: VersionaryPluginContext["logger"]; branch?: string } = {},
): PendingReleasePrResult {
  const targets = readPendingReleaseCohorts(cwd).flatMap(
    (cohort) => cohort.targets,
  );
  if (!hasFullyUntaggedPendingRelease(cwd)) {
    throw new Error("No unpublished pending release found to recover.");
  }

  ensureCleanWorktree(cwd, options.logger);
  const loaded = loadConfig(cwd);
  const branch =
    options.branch ?? loaded.config["release-branch"] ?? "versionary/release";
  const title = formatReleaseCommitTitle(targets);
  const releaseBaselineSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const hasRemoteReleaseBranch = remoteReleaseBranchExists(cwd, branch);
  const remoteReleaseRef = hasRemoteReleaseBranch
    ? fetchRemoteReleaseBranch(cwd, branch)
    : null;

  execFileSync("git", ["checkout", "-B", branch], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  ensureGitIdentity(cwd);
  execFileSync(
    "git",
    ["commit", "--allow-empty", "-m", title, "-m", recoveryCommitBody(targets)],
    { cwd, stdio: ["ignore", "pipe", "ignore"] },
  );

  const updated =
    !remoteReleaseRef ||
    getFirstParent(cwd, remoteReleaseRef) !== releaseBaselineSha ||
    getCommitSubject(cwd, remoteReleaseRef) !== title ||
    gitText(cwd, "show", "-s", "--format=%b", remoteReleaseRef) !==
      recoveryCommitBody(targets);

  return {
    branch,
    title,
    updated,
    targets,
    body: renderPendingReleaseReviewRequestBody(targets),
  };
}

/**
 * Recreate each unpublished package cohort on its own corrected-base branch.
 * A temporary worktree keeps the caller on the trunk commit that triggered
 * recovery while still leaving local branch refs available for pushing.
 */
export function preparePendingSeparateReleasePrs(
  cwd = process.cwd(),
  options: {
    logger?: VersionaryPluginContext["logger"];
    "dry-run"?: boolean;
  } = {},
): SeparateReviewCandidate[] {
  const loaded = loadConfig(cwd);
  if (!loaded.config["separate-release-prs"]) {
    throw new Error(
      'preparePendingSeparateReleasePrs requires "separate-release-prs" to be enabled.',
    );
  }
  const cohorts = readPendingReleaseCohorts(cwd);
  if (cohorts.length === 0) {
    throw new Error("No unpublished pending release found to recover.");
  }
  const candidates = cohorts.map((cohort) => {
    const title = formatReleaseCommitTitle(cohort.targets);
    return {
      branch: cohort.branch,
      title,
      updated: true,
      packagePaths: cohort.targets.map((target) => target.path),
      targets: cohort.targets,
      body: renderPendingReleaseReviewRequestBody(cohort.targets),
    };
  });
  if (options["dry-run"]) {
    return candidates;
  }

  ensureCleanWorktree(cwd, options.logger);
  const baselineSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const temporaryRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "versionary-recovery-worktree-"),
  );
  const worktree = path.join(temporaryRoot, "worktree");
  execFileSync("git", ["worktree", "add", "--detach", worktree, baselineSha], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });

  try {
    for (const candidate of candidates) {
      resetTemporaryWorktree(worktree, baselineSha);
      const remoteRef = remoteReleaseBranchExists(cwd, candidate.branch)
        ? fetchRemoteReleaseBranch(cwd, candidate.branch)
        : null;
      execFileSync("git", ["checkout", "-B", candidate.branch, baselineSha], {
        cwd: worktree,
        stdio: ["ignore", "pipe", "ignore"],
      });
      ensureGitIdentity(worktree);
      execFileSync(
        "git",
        [
          "commit",
          "--allow-empty",
          "-m",
          candidate.title,
          "-m",
          recoveryCommitBody(candidate.targets),
        ],
        { cwd: worktree, stdio: ["ignore", "pipe", "ignore"] },
      );
      candidate.updated =
        !remoteRef ||
        getFirstParent(worktree, remoteRef) !== baselineSha ||
        getCommitSubject(worktree, remoteRef) !== candidate.title ||
        gitText(worktree, "show", "-s", "--format=%b", remoteRef) !==
          recoveryCommitBody(candidate.targets);
      resetTemporaryWorktree(worktree, baselineSha);
    }
    return candidates;
  } finally {
    // Cleanup is best effort: a throwing `worktree remove` must neither replace
    // the error we may be unwinding with nor skip the prune that drops the
    // stale administrative entry.
    try {
      execFileSync("git", ["worktree", "remove", "--force", worktree], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      // Ignored; the prune below still clears the registration.
    }
    try {
      execFileSync("git", ["worktree", "prune"], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      // Ignored.
    }
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

export function prepareReleasePr(
  cwd = process.cwd(),
  options: { logger?: VersionaryPluginContext["logger"]; branch?: string } = {},
): {
  branch: string;
  title: string;
  version: string;
  previousVersion: string;
  commits: ParsedCommit[];
  plan: ReleasePlan;
  updated: boolean;
  highlights: string;
} {
  const plan = createReleasePlan(cwd);
  if (!plan.nextVersion) {
    throw new Error(
      "No releasable commits found. Nothing to open a release PR for.",
    );
  }

  ensureCleanWorktree(cwd, options.logger);
  const releaseBaselineSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const {
    files,
    highlights,
    targets: releaseTargets,
  } = materializeCandidateChanges(cwd, plan, {
    baselineSha: releaseBaselineSha,
  });

  const branch = options.branch ?? plan.releaseBranchPrefix;
  const title = formatReleaseCommitTitle(releaseTargets);
  const hasRemoteReleaseBranch = remoteReleaseBranchExists(cwd, branch);
  const remoteReleaseRef = hasRemoteReleaseBranch
    ? fetchRemoteReleaseBranch(cwd, branch)
    : null;

  execFileSync("git", ["checkout", "-B", branch], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  execFileSync("git", ["add", ...files, ...pruneCommitOverrides(cwd, plan)], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  ensureGitIdentity(cwd);
  execFileSync(
    "git",
    ["commit", "-m", title, "-m", VERSIONARY_RELEASE_TRAILER],
    {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const updatedStateFiles = writeBaselineSha(
    cwd,
    releaseBaselineSha,
    releaseTargets,
  );
  execFileSync("git", ["add", ...updatedStateFiles], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  execFileSync("git", ["commit", "--amend", "--no-edit"], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const updated =
    !remoteReleaseRef ||
    getCommitTreeSha(cwd, "HEAD") !== getCommitTreeSha(cwd, remoteReleaseRef);

  return {
    branch,
    title,
    version: plan.nextVersion,
    previousVersion: plan.currentVersion,
    commits: plan.commits,
    plan,
    updated,
    highlights,
  };
}

export interface PreparedSeparateReleasePr {
  branch: string;
  title: string;
  version: string;
  previousVersion: string;
  commits: ParsedCommit[];
  plan: ReleasePlan;
  updated: boolean;
  highlights: string;
  packagePaths: string[];
  targets: ReleaseTargetState[];
  body: string;
}

export interface SeparateReviewCandidate {
  branch: string;
  title: string;
  updated: boolean;
  packagePaths: string[];
  targets: ReleaseTargetState[];
  body: string;
}

export function prepareCorrectiveReleasePr(
  cwd: string,
  intents: ReleaseIntent[],
  options: {
    logger?: VersionaryPluginContext["logger"];
    "dry-run"?: boolean;
  } = {},
): SeparateReviewCandidate {
  const tagged = intents.filter(({ target }) => hasLocalTag(cwd, target.tag));
  if (tagged.length) {
    throw new Error(
      `Cannot regenerate a partially published release. Existing tags: ${tagged.map(({ target }) => target.tag).join(", ")}. Review the published tags and repair the remaining targets manually.`,
    );
  }
  ensureCleanWorktree(cwd, options.logger);
  const baselineSha = gitText(cwd, "rev-parse", "HEAD");
  const branch = intents[0].branch;
  const replaces = [
    ...new Set(intents.flatMap((intent) => [intent.sha, ...intent.replaces])),
  ];
  const affected = new Set(intents.map(({ target }) => target.path));
  return withTemporaryWorktree(cwd, baselineSha, (worktree) => {
    undoReleaseChanges(worktree, replaces);
    const { config } = loadConfig(worktree);
    const separate = config["separate-release-prs"] ?? false;
    let plan = createReleasePlan(worktree, {
      ignoredCommits: new Set(replaces),
    });
    if (separate) {
      for (const cohort of buildInitialReleaseCohorts(plan)) {
        if (cohort.some((packagePath) => affected.has(packagePath))) {
          for (const packagePath of cohort) affected.add(packagePath);
        }
      }
      plan = scopeReleasePlan(plan, [...affected]);
    }

    let targets: ReleaseTargetState[] = [];
    let highlights = "";
    if (plan.nextVersion) {
      const materialized = materializeCandidateChanges(worktree, plan, {
        baselineSha,
        branch,
        separate,
        writePackageState: separate,
        pruneOverrides: true,
        replaces,
      });
      targets = materialized.targets;
      highlights = materialized.highlights;
      const files = separate
        ? materialized.files
        : [
            ...materialized.files,
            ...writeBaselineSha(worktree, baselineSha, targets, replaces),
          ];
      gitText(worktree, "add", "--", ...files);
    }
    const title = targets.length
      ? formatReleaseCommitTitle(targets)
      : "chore: restore release state";
    let updated = true;
    if (!options["dry-run"]) {
      ensureGitIdentity(worktree);
      const trailer = targets.length ? ["-m", VERSIONARY_RELEASE_TRAILER] : [];
      gitText(worktree, "commit", "-m", title, ...trailer);
      const remote = remoteReleaseBranchExists(cwd, branch)
        ? fetchRemoteReleaseBranch(cwd, branch)
        : null;
      updated =
        !remote ||
        getCommitTreeSha(worktree, "HEAD") !==
          getCommitTreeSha(worktree, remote);
      gitText(worktree, "branch", "--force", "--", branch, "HEAD");
    }
    const previous = intents
      .map(({ target }) => `\`${target.tag}\``)
      .join(", ");
    const body = targets.length
      ? `Regenerates the pending release for ${previous} from the last published release state.\n\n${renderSimpleReviewRequestBody(
          plan.nextVersion ?? "",
          plan.currentVersion,
          plan.commits,
          plan,
          worktree,
          highlights,
          config,
          targets,
        )}`
      : `Restores the last published release state for ${previous}. There are no remaining releasable changes.\n\n${renderReviewRequestFooter()}`;
    return {
      branch,
      title,
      body,
      updated,
      packagePaths: [...affected],
      targets,
    };
  });
}

interface MaterializedCandidate {
  files: string[];
  artifactFiles: string[];
  highlights: string;
  targets: ReleaseTargetState[];
}

export function scopeReleasePlan(
  plan: ReleasePlan,
  packagePaths: readonly string[],
): ReleasePlan {
  const selected = new Set(packagePaths);
  const packages = (plan.packages ?? []).map((pkg) =>
    selected.has(pkg.path)
      ? pkg
      : {
          ...pkg,
          releaseType: null,
          nextVersion: null,
          bumpReason: undefined,
          dependencySourcePaths: undefined,
        },
  );
  const releasing = packages.filter((pkg) => pkg.nextVersion);
  const first = releasing[0];
  return {
    ...plan,
    releaseType: first?.releaseType ?? null,
    currentVersion: first?.currentVersion ?? plan.currentVersion,
    nextVersion: first?.nextVersion ?? null,
    commits: releasing.flatMap((pkg) => pkg.commits),
    packages,
  };
}

export function describeCandidateChangelogs(
  cwd: string,
  plan: ReleasePlan,
  separate = false,
  date?: string,
) {
  const loaded = loadConfig(cwd);
  const packageReleaseMetadata = buildPackageReleaseMetadata(
    cwd,
    plan,
    loaded.config,
  );
  const rootIsReleasing =
    !separate ||
    Boolean(plan.packages?.find((pkg) => pkg.path === ".")?.nextVersion);
  const highlights = rootIsReleasing
    ? resolveReleaseHighlights(cwd, plan.changelogFile, plan.changelogFormat)
        .highlights
    : "";
  const notes: {
    file: string;
    section: string;
    format: VersionaryChangelogFormat;
  }[] = [];
  const rootSection = rootIsReleasing
    ? renderReleasePlanChangelog(plan, { highlights, cwd, date })
    : "";
  if (rootSection.length > 0) {
    notes.push({
      file: plan.changelogFile,
      section: rootSection,
      format: plan.changelogFormat,
    });
  }
  for (const packagePlan of plan.packages ?? []) {
    if (!packagePlan.nextVersion || packagePlan.path === ".") {
      continue;
    }
    const packageConfig = loaded.config.packages?.[packagePlan.path] ?? {};
    const packageContext = resolvePackageStrategyContext(
      loaded.config,
      packagePlan.path,
      packageConfig,
    );
    const {
      changelogFile: packageChangelogFile,
      changelogFormat: packageChangelogFormat,
    } = getChangelogDefaults({
      "release-type":
        packageConfig["release-type"] ?? loaded.config["release-type"],
      "changelog-file":
        packageConfig["changelog-file"] ?? loaded.config["changelog-file"],
      "changelog-format":
        packageConfig["changelog-format"] ?? loaded.config["changelog-format"],
      defaultChangelogFormat:
        packageContext.strategy.getDefaultChangelogFormat?.(),
    });
    const metadata = packageReleaseMetadata[packagePlan.path];
    if (!metadata) {
      continue;
    }
    const packageChangelogPath = path.posix.join(
      packagePlan.path,
      packageChangelogFile,
    );
    const packageHighlights = readChangelogHighlights(
      cwd,
      packageChangelogPath,
      packageChangelogFormat,
    );
    const section =
      packageChangelogFormat === "r-news"
        ? renderRNewsReleaseNotes({
            packageName: metadata.packageName,
            nextVersion: packagePlan.nextVersion,
            commits: packagePlan.commits,
            cwd,
            highlights: packageHighlights,
          })
        : renderReleaseNotesSection({
            currentVersion: packagePlan.currentVersion,
            nextVersion: packagePlan.nextVersion,
            commits: packagePlan.commits,
            tagPrefix: metadata.tagPrefix,
            cwd,
            dependencies: resolvePackageDependencies(plan, packagePlan.path),
            highlights: packageHighlights,
            date,
          });
    notes.push({
      file: packageChangelogPath,
      section,
      format: packageChangelogFormat,
    });
  }

  return { highlights, notes };
}

export function materializeCandidateChanges(
  cwd: string,
  plan: ReleasePlan,
  options: {
    baselineSha: string;
    branch?: string;
    writePackageState?: boolean;
    pruneOverrides?: boolean;
    separate?: boolean;
    replaces?: string[];
  },
): MaterializedCandidate {
  const loaded = loadConfig(cwd);
  const finalizeContext: StrategyFinalizeContext = {
    releaseCommitSha: options.baselineSha,
    releaseDate: resolveCommitDate(cwd, options.baselineSha),
  };
  const updatedVersionFiles: string[] = [];
  const writesByStrategy = new Map<
    string,
    {
      strategy: VersionStrategy;
      writes: StrategyVersionWriteContext[];
    }
  >();
  for (const packagePlan of plan.packages ?? [
    { path: ".", nextVersion: plan.nextVersion },
  ]) {
    if (!packagePlan.nextVersion) {
      continue;
    }
    const packageConfig = loaded.config.packages?.[packagePlan.path] ?? {};
    const packageContext = resolvePackageStrategyContext(
      loaded.config,
      packagePlan.path,
      packageConfig,
    );
    updatedVersionFiles.push(
      ...packageContext.strategy.writeVersion(
        cwd,
        packageContext.config,
        packagePlan.nextVersion,
      ),
    );
    const existing = writesByStrategy.get(packageContext.strategy.name);
    const write: StrategyVersionWriteContext = {
      packagePath: packagePlan.path,
      versionFile: packageContext.versionFile,
      version: packagePlan.nextVersion,
    };
    if (existing) {
      existing.writes.push(write);
    } else {
      writesByStrategy.set(packageContext.strategy.name, {
        strategy: packageContext.strategy,
        writes: [write],
      });
    }
  }
  for (const strategyGroup of writesByStrategy.values()) {
    updatedVersionFiles.push(
      ...(strategyGroup.strategy.finalizeVersionWrites?.(
        cwd,
        strategyGroup.writes,
        finalizeContext,
      ) ?? []),
    );
  }

  const updatedArtifactFiles = applyConfiguredArtifactRules(
    cwd,
    loaded.config,
    plan,
    finalizeContext.releaseDate,
  );
  const { highlights, notes } = describeCandidateChangelogs(
    cwd,
    plan,
    options.separate,
  );
  for (const { file, section, format } of notes) {
    prependChangelog(cwd, file, section, format);
  }
  const artifactFiles = [...updatedVersionFiles, ...updatedArtifactFiles];
  const targets = buildReleaseTargets(cwd, plan, loaded.config);
  const updatedConfigFiles = options.pruneOverrides
    ? pruneCommitOverrides(cwd, plan)
    : [];
  const stateFiles =
    options.writePackageState && options.branch
      ? writePackageReleaseState(
          cwd,
          options.baselineSha,
          targets,
          options.branch,
          options.replaces,
        )
      : [];
  return {
    artifactFiles,
    files: [
      ...new Set([
        ...artifactFiles,
        ...notes.map(({ file }) => file),
        ...updatedConfigFiles,
        ...stateFiles,
      ]),
    ].sort((a, b) => a.localeCompare(b)),
    highlights,
    targets,
  };
}

function packageReleaseName(
  cwd: string,
  plan: ReleasePlan,
  packagePath: string,
  config: VersionaryConfig,
): string {
  if (packagePath === ".") {
    return plan.packageName;
  }
  const packageConfig = config.packages?.[packagePath] ?? {};
  const packageContext = resolvePackageStrategyContext(
    config,
    packagePath,
    packageConfig,
  );
  return resolveReleaseName(
    cwd,
    packagePath,
    packageConfig,
    packageContext.strategy,
    packageContext.config,
  );
}

function resetTemporaryWorktree(cwd: string, baselineSha: string): void {
  execFileSync("git", ["checkout", "--detach", baselineSha], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  execFileSync("git", ["reset", "--hard", baselineSha], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
  execFileSync("git", ["clean", "-fdx"], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/**
 * Build every independently mergeable release branch from the same immutable
 * base without moving or modifying the caller's worktree.
 */
export function prepareSeparateReleasePrs(
  cwd = process.cwd(),
  options: {
    logger?: VersionaryPluginContext["logger"];
    "dry-run"?: boolean;
  } = {},
): PreparedSeparateReleasePr[] {
  const plan = createReleasePlan(cwd);
  const loaded = loadConfig(cwd);
  if (!loaded.config["separate-release-prs"]) {
    throw new Error(
      'prepareSeparateReleasePrs requires "separate-release-prs" to be enabled.',
    );
  }
  const initialCohorts = buildInitialReleaseCohorts(plan);
  if (initialCohorts.length === 0) {
    return [];
  }
  // One candidate owns shared config cleanup so cleanup alone cannot couple PRs.
  const cleanupOwner = initialCohorts[0]?.[0];
  buildReleaseTargets(cwd, plan, loaded.config);
  ensureCleanWorktree(cwd, options.logger);
  const baselineSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  const temporaryRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "versionary-release-worktree-"),
  );
  const worktree = path.join(temporaryRoot, "worktree");
  execFileSync("git", ["worktree", "add", "--detach", worktree, baselineSha], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
  });

  try {
    const cohorts = stabilizeReleaseCohorts(initialCohorts, (packagePaths) => {
      resetTemporaryWorktree(worktree, baselineSha);
      return materializeCandidateChanges(
        worktree,
        scopeReleasePlan(plan, packagePaths),
        {
          baselineSha,
          separate: true,
          pruneOverrides: packagePaths.includes(cleanupOwner),
        },
      ).files;
    });
    const prepared: PreparedSeparateReleasePr[] = [];
    for (const packagePaths of cohorts) {
      resetTemporaryWorktree(worktree, baselineSha);
      const leader = packagePaths[0];
      if (!leader) {
        continue;
      }
      const branch = resolveSeparateReleaseBranch(
        plan.releaseBranchPrefix,
        packageReleaseName(worktree, plan, leader, loaded.config),
        leader,
      );
      const remoteRef =
        !options["dry-run"] && remoteReleaseBranchExists(cwd, branch)
          ? fetchRemoteReleaseBranch(cwd, branch)
          : null;
      if (!options["dry-run"]) {
        execFileSync("git", ["checkout", "-B", branch, baselineSha], {
          cwd: worktree,
          stdio: ["ignore", "pipe", "ignore"],
        });
      }
      const scopedPlan = scopeReleasePlan(plan, packagePaths);
      const materialized = materializeCandidateChanges(worktree, scopedPlan, {
        baselineSha,
        branch,
        writePackageState: true,
        separate: true,
        pruneOverrides: packagePaths.includes(cleanupOwner),
      });
      const title = formatReleaseCommitTitle(materialized.targets);
      if (!options["dry-run"]) {
        execFileSync("git", ["add", ...materialized.files], {
          cwd: worktree,
          stdio: ["ignore", "pipe", "ignore"],
        });
        ensureGitIdentity(worktree);
        execFileSync(
          "git",
          ["commit", "-m", title, "-m", VERSIONARY_RELEASE_TRAILER],
          {
            cwd: worktree,
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
      }
      const updated =
        options["dry-run"] ||
        !remoteRef ||
        getCommitTreeSha(worktree, "HEAD") !==
          getCommitTreeSha(worktree, remoteRef);
      const firstPackage = scopedPlan.packages?.find((pkg) => pkg.nextVersion);
      const commits = [
        ...new Map(
          (scopedPlan.packages ?? [])
            .filter((pkg) => pkg.nextVersion)
            .flatMap((pkg) => pkg.commits)
            .map((commit) => [commit.hash, commit]),
        ).values(),
      ];
      const version = materialized.targets[0]?.version ?? "";
      const body = renderSimpleReviewRequestBody(
        version,
        firstPackage?.currentVersion ?? version,
        commits,
        scopedPlan,
        worktree,
        materialized.highlights,
        loaded.config,
        materialized.targets,
        buildInitialReleaseCohorts(scopedPlan).length > 1,
      );
      prepared.push({
        branch,
        title,
        version,
        previousVersion: firstPackage?.currentVersion ?? version,
        commits,
        plan: scopedPlan,
        updated,
        highlights: materialized.highlights,
        packagePaths,
        targets: materialized.targets,
        body,
      });
      resetTemporaryWorktree(worktree, baselineSha);
    }
    return prepared;
  } finally {
    // Cleanup is best effort: a throwing `worktree remove` must neither replace
    // the error we may be unwinding with nor skip the prune that drops the
    // stale administrative entry.
    try {
      execFileSync("git", ["worktree", "remove", "--force", worktree], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      // Ignored; the prune below still clears the registration.
    }
    try {
      execFileSync("git", ["worktree", "prune"], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      // Ignored.
    }
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function renderReleaseReviewPlan(
  plan: ReleasePlan | null,
  targets: ReleaseTargetState[],
  config: VersionaryConfig | undefined,
  previousVersion = "",
  sharedFiles = false,
): string {
  const packages = new Map(plan?.packages?.map((pkg) => [pkg.path, pkg]));
  const label = (packagePath: string) =>
    `\`${(packagePath === "."
      ? (plan?.packageName ?? packagePath)
      : packagePath
    )
      .replaceAll("|", "\\|")
      .replaceAll("`", "&#96;")}\``;
  const currentVersion = (packagePath: string) =>
    packages.get(packagePath)?.currentVersion ??
    plan?.currentVersion ??
    previousVersion;
  if (targets.length === 1) {
    const [target] = targets;
    return `**Release plan** · ${target.path === "." ? "" : `${label(target.path)} `}${currentVersion(target.path)} → ${target.version} (\`${target.tag}\`)`;
  }
  if (targets.length === 0) return "";

  const reasons = targets.flatMap((target) => {
    if (!target.dependencies?.length) return [];
    const follows = config?.packages?.[target.path]?.follows ?? [];
    const followed = target.dependencies.filter((source) =>
      follows.includes(source),
    );
    const dependencies = target.dependencies.filter(
      (source) => !follows.includes(source),
    );
    return [
      ...(followed.length
        ? [
            `- ${label(target.path)} follows release bumps from ${followed.map(label).join(", ")}.`,
          ]
        : []),
      ...(dependencies.length
        ? [
            `- ${label(target.path)} releases alongside ${dependencies.map(label).join(", ")} because its dependencies change.`,
          ]
        : []),
    ];
  });
  if (config?.["monorepo-mode"] === "fixed") {
    reasons.push(
      "- This repository releases these packages at the same version.",
    );
  }
  if (sharedFiles) {
    reasons.push(
      "- These packages share generated files and must merge together.",
    );
  }
  return [
    "## Release plan",
    "",
    "| Package | Current | Next | Tag |",
    "| --- | --- | --- | --- |",
    ...targets.map(
      (target) =>
        `| ${label(target.path)} | ${currentVersion(target.path)} | ${target.version} | \`${target.tag}\` |`,
    ),
    ...(reasons.length ? ["", ...reasons] : []),
  ].join("\n");
}

export function renderSimpleReviewRequestBody(
  version: string,
  previousVersion: string,
  commits: ParsedCommit[],
  plan: ReleasePlan | null = null,
  cwd = process.cwd(),
  highlights = "",
  loadedConfig?: VersionaryConfig,
  targets = plan
    ? buildReleaseTargets(cwd, plan, loadedConfig ?? { version: 1 })
    : [{ path: ".", version, tag: `v${version}` }],
  sharedFiles = false,
): string {
  const summary = renderReleaseReviewPlan(
    plan,
    targets,
    loadedConfig,
    previousVersion,
    sharedFiles,
  );
  const withSummary = (notes: string) =>
    summary ? `${summary}\n\n${notes}` : notes;
  // `cwd` can be a temporary worktree, whose basename would leak into the PR
  // body; the plan carries the repository-derived name.
  const rootPackageLabel = plan?.packageName ?? path.basename(cwd);
  const formatPackageLabel = (packagePath: string): string =>
    packagePath === "." ? rootPackageLabel : packagePath;
  const resolveTagPrefix = (packagePath: string): string | undefined => {
    if (packagePath === ".") {
      return undefined;
    }
    if (!loadedConfig) {
      return normalizeReleaseNameForTag(packagePath);
    }
    const packageConfig = loadedConfig.packages?.[packagePath] ?? {};
    const packageContext = resolvePackageStrategyContext(
      loadedConfig,
      packagePath,
      packageConfig,
    );
    const releaseName = resolveReleaseName(
      cwd,
      packagePath,
      packageConfig,
      packageContext.strategy,
      packageContext.config,
    );
    return normalizeReleaseNameForTag(releaseName);
  };
  if (plan?.packages && plan.packages.length > 1) {
    const sections: string[] = [];
    const rootPackage = plan.packages.find(
      (pkg) => pkg.path === "." && pkg.nextVersion,
    );
    if (rootPackage?.nextVersion) {
      const rootNotes = renderReleasePlanChangelog(plan, {
        headerLabel: `${formatPackageLabel(".")}: ${rootPackage.nextVersion}`,
        cwd,
        highlights,
      });
      sections.push(rootNotes);
    }
    const packageSections = plan.packages
      .filter((pkg) => pkg.path !== "." && pkg.nextVersion)
      .map((pkg) =>
        renderReleaseNotesSection({
          currentVersion: pkg.currentVersion,
          nextVersion: pkg.nextVersion ?? "",
          commits: pkg.commits,
          cwd,
          dependencies: resolvePackageDependencies(plan, pkg.path),
          tagPrefix: resolveTagPrefix(pkg.path),
          headerLabel: `${formatPackageLabel(pkg.path)}: ${pkg.nextVersion ?? ""}`,
        }),
      );
    sections.push(...packageSections);
    const bodySections = sections.join("\n\n");
    if (bodySections.length === 0) {
      return withSummary(renderReviewRequestFooter());
    }
    return withSummary(`${bodySections}\n\n${renderReviewRequestFooter()}`);
  }

  // Honor the plan's changelog format (e.g. r-news) so manual notes, which are
  // authored/extracted relative to that format's heading depth, render at the
  // right level. Falling through to renderReleaseNotesSection would always use
  // the markdown-changelog convention and leave r-news highlights one level too
  // high relative to the auto-generated sections.
  if (plan && plan.changelogFormat === "r-news") {
    const notes = renderReleasePlanChangelog(plan, { cwd, highlights });
    return withSummary(`${notes}\n\n${renderReviewRequestFooter()}`);
  }

  return withSummary(
    renderReleaseNotesSection(
      {
        currentVersion: previousVersion,
        nextVersion: version,
        commits,
        cwd,
        highlights,
      },
      { includeFooter: true },
    ),
  );
}

export async function openOrUpdateReviewRequest(
  cwd: string,
  branch: string,
  title: string,
  version: string,
  previousVersion: string,
  commits: ParsedCommit[],
  plan: ReleasePlan | null = null,
  options: {
    logger?: VersionaryPluginContext["logger"];
    highlights?: string;
    body?: string;
  } = {},
): Promise<string> {
  const loaded = loadConfig(cwd);
  const releaseFlow = loaded.config["review-mode"] ?? "pr";
  if (releaseFlow === "direct") {
    return "Release flow mode is direct; skipping review request creation.";
  }

  const scmClient = getScmClient();
  const result = await scmClient.createOrUpdateReviewRequest(
    {
      baseBranch: process.env.VERSIONARY_BASE_BRANCH ?? "main",
      headBranch: branch,
      title,
      body:
        options.body ??
        renderSimpleReviewRequestBody(
          version,
          previousVersion,
          commits,
          plan,
          cwd,
          options.highlights ?? "",
          loaded.config,
        ),
      labels: ["release"],
    },
    {
      cwd,
      logger: options.logger,
    },
  );

  return result.url;
}

export interface ReviewRequestRunResult {
  packagePaths: string[];
  branch: string;
  title: string;
  reviewUrl?: string;
  status: "prepared" | "up-to-date" | "dry-run" | "recovered";
  targets: ReleaseTargetState[];
}

export async function reconcileSeparateReviewRequests(
  cwd: string,
  prepared: SeparateReviewCandidate[],
  options: {
    logger?: VersionaryPluginContext["logger"];
    "dry-run"?: boolean;
    recovered?: boolean;
  } = {},
): Promise<ReviewRequestRunResult[]> {
  if (options["dry-run"]) {
    return prepared.map((candidate) => ({
      packagePaths: candidate.packagePaths,
      branch: candidate.branch,
      title: candidate.title,
      status: "dry-run",
      targets: candidate.targets,
    }));
  }

  const loaded = loadConfig(cwd);
  const baseBranch = process.env.VERSIONARY_BASE_BRANCH ?? "main";
  const branchPrefix = resolveSeparateReleaseBranchPrefix(
    loaded.config["release-branch"] ?? "versionary/release",
  );
  const scmClient = getScmClient();
  const existing = await scmClient.listOpenReviewRequests(
    {
      baseBranch,
      headBranchPrefix: branchPrefix,
      labels: ["release"],
    },
    { cwd, logger: options.logger },
  );
  const activeBranches = new Set(prepared.map((candidate) => candidate.branch));
  const results: ReviewRequestRunResult[] = [];
  for (const candidate of prepared) {
    const existingRequest = existing.find(
      (request) => request.headBranch === candidate.branch,
    );
    let reviewUrl = existingRequest?.url;
    if (candidate.updated) {
      pushReleaseBranch(cwd, candidate.branch);
    }
    if (candidate.updated || !existingRequest) {
      const result = await scmClient.createOrUpdateReviewRequest(
        {
          baseBranch,
          headBranch: candidate.branch,
          title: candidate.title,
          body: candidate.body,
          labels: ["release"],
        },
        { cwd, logger: options.logger },
      );
      reviewUrl = result.url;
    }
    results.push({
      packagePaths: candidate.packagePaths,
      branch: candidate.branch,
      title: candidate.title,
      reviewUrl,
      status:
        candidate.updated || !existingRequest
          ? options.recovered
            ? "recovered"
            : "prepared"
          : "up-to-date",
      targets: candidate.targets,
    });
  }

  if (!options.recovered) {
    for (const stale of existing) {
      if (activeBranches.has(stale.headBranch)) {
        continue;
      }
      await scmClient.closeReviewRequestIfExists(
        {
          baseBranch,
          headBranch: stale.headBranch,
          reason:
            "Closing stale release PR because its package cohort is no longer releasable for the current baseline/tag state.",
        },
        { cwd, logger: options.logger },
      );
    }
  }
  return results.sort((a, b) => a.branch.localeCompare(b.branch));
}

function hasScmRuntimeContext(): boolean {
  const hasRepository = Boolean(process.env.GITHUB_REPOSITORY);
  const hasToken = Boolean(
    process.env.VERSIONARY_PR_TOKEN ??
      process.env.GH_TOKEN ??
      process.env.GITHUB_TOKEN,
  );
  return hasRepository && hasToken;
}

export async function closeStaleReviewRequestIfExists(
  cwd = process.cwd(),
  options: { logger?: VersionaryPluginContext["logger"] } = {},
): Promise<{ closed: boolean; url?: string; number?: number }> {
  if (!hasScmRuntimeContext()) {
    return { closed: false };
  }
  const loaded = loadConfig(cwd);
  const scmClient = getScmClient();
  const baseBranch = process.env.VERSIONARY_BASE_BRANCH ?? "main";
  const releaseBranch = loaded.config["release-branch"] ?? "versionary/release";
  if (loaded.config["separate-release-prs"]) {
    const branchPrefix = resolveSeparateReleaseBranchPrefix(releaseBranch);
    const openRequests = await scmClient.listOpenReviewRequests(
      {
        baseBranch,
        headBranchPrefix: branchPrefix,
        labels: ["release"],
      },
      { cwd, logger: options.logger },
    );
    let firstClosed: { closed: boolean; url?: string; number?: number } = {
      closed: false,
    };
    for (const request of openRequests) {
      const result = await scmClient.closeReviewRequestIfExists(
        {
          baseBranch,
          headBranch: request.headBranch,
          reason:
            "Closing stale release PR because no releasable commits remain for the current baseline/tag state.",
        },
        { cwd, logger: options.logger },
      );
      if (result.closed && !firstClosed.closed) {
        firstClosed = result;
      }
      if (result.closed && result.number) {
        options.logger?.info(
          `Closed stale release review request #${result.number} for ${request.headBranch}.`,
        );
      }
    }
    return firstClosed;
  }

  const result = await scmClient.closeReviewRequestIfExists(
    {
      baseBranch,
      headBranch: releaseBranch,
      reason:
        "Closing stale release PR because no releasable commits remain for the current baseline/tag state.",
    },
    {
      cwd,
      logger: options.logger,
    },
  );
  if (result.closed && result.number) {
    options.logger?.info(
      `Closed stale release review request #${result.number} for ${releaseBranch}.`,
    );
  }
  return result;
}

export function pushReleaseBranch(cwd: string, branch: string): void {
  try {
    execFileSync("git", ["push", "--force-with-lease", "origin", branch], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Captured stderr is included in the message. Do not retain the original
    // error as a cause: its output buffers may contain credentials.
    throw new Error(redactCredentials(message));
  }
}

export { isReleaseCommitMessage } from "./commit.js";

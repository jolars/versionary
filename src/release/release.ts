import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../config/load-config.js";
import { gitText } from "../git/worktree.js";
import { getScmClient } from "../scm/client.js";
import {
  resolvePackageStrategyContext,
  resolveReleaseName,
} from "../strategy/package-context.js";
import { resolveVersionStrategy } from "../strategy/resolve.js";
import type { VersionaryConfig } from "../types/config.js";
import type { VersionaryPluginContext } from "../types/plugins.js";
import { collectReleaseContributors } from "./contributors.js";
import {
  failOnStaleReleases,
  findStaleReleases,
  groupReleaseIntents,
  releaseRecoveryPaths,
  resolveIntentTagSha,
} from "./freshness.js";
import { hasManagedReleaseMode, resolveTargetReleaseMode } from "./mode.js";
import { getChangelogDefaults } from "./plan.js";
import { isReleaseCommitMessage } from "./pr.js";
import {
  executeIdempotentReleaseTarget,
  pushReleaseTag,
  type ReleaseTargetOutcome,
  type TagStepResult,
} from "./recovery.js";
import { reportReleaseReviewOutcome } from "./review-outcome.js";
import {
  hasLocalTag,
  hasReleaseStateChangeAtHead,
  readExternalReleaseTargets,
  readExternalReleaseWaitPaths,
  readPendingReleaseTargets,
  readRecordedPendingReleaseTargets,
  readReleaseIntents,
} from "./state.js";
import { releaseTargetHandoff } from "./targets.js";

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function resolveTargetPackageName(
  cwd: string,
  config: VersionaryConfig,
  targetPath: string,
): string | undefined {
  const packageConfig = config.packages?.[targetPath] ?? {};
  const { strategy, config: strategyConfig } = resolvePackageStrategyContext(
    config,
    targetPath,
    packageConfig,
  );
  const resolved = resolveReleaseName(
    cwd,
    targetPath,
    packageConfig,
    strategy,
    strategyConfig,
  );
  if (!resolved || resolved === targetPath) {
    return undefined;
  }
  return resolved;
}

export function resolveTargetReleaseDraft(
  config: VersionaryConfig,
  targetPath: string,
): boolean {
  return (
    config.packages?.[targetPath]?.["release-draft"] ??
    config["release-draft"] ??
    false
  );
}

export function resolveTargetReleaseLatest(
  config: VersionaryConfig,
  targetPath: string,
): boolean {
  return (
    config.packages?.[targetPath]?.["release-latest"] ??
    config["release-latest"] ??
    targetPath === "."
  );
}

export function extractReleaseNotes(
  content: string,
  version: string,
  changelogFormat: "markdown-changelog" | "r-news",
): string {
  const lines = content.split("\n");
  const shortVersion = version.replace(/\.\d+$/u, "");
  const start =
    changelogFormat === "r-news"
      ? lines.findIndex((line) => {
          const fullMatch = new RegExp(
            `^#\\s+.+\\s+${escapeRegExp(version)}\\s*$`,
            "u",
          );
          const shortMatch = new RegExp(
            `^#\\s+.+\\s+${escapeRegExp(shortVersion)}\\s*$`,
            "u",
          );
          return fullMatch.test(line) || shortMatch.test(line);
        })
      : lines.findIndex(
          (line) =>
            new RegExp(`^##\\s+${escapeRegExp(version)}(?:\\s|$)`, "u").test(
              line,
            ) ||
            line.startsWith(`## [${version}](`) ||
            line.startsWith(`# ${shortVersion} -`) ||
            line.startsWith(`# [${shortVersion}](`) ||
            new RegExp(`^#\\s+.+\\s+${shortVersion}\\s*$`, "u").test(line),
        );
  if (start < 0) {
    return "";
  }

  let end = lines.length;
  for (let idx = start + 1; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? "";
    if (changelogFormat === "r-news") {
      if (/^#(?!#)\s+/u.test(line)) {
        end = idx;
        break;
      }
      continue;
    }
    if (line.startsWith("## ")) {
      end = idx;
      break;
    }
  }

  return lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
}

function getHeadCommitMessage(cwd: string): string {
  return execFileSync("git", ["log", "-1", "--pretty=%B"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function readReleaseNotes(
  cwd: string,
  version: string,
  changelogFile: string,
  changelogFormat: "markdown-changelog" | "r-news",
  sha?: string,
): string {
  let content: string;
  try {
    content = sha
      ? gitText(cwd, "show", `${sha}:./${changelogFile.replaceAll("\\", "/")}`)
      : fs.readFileSync(path.join(cwd, changelogFile), "utf8");
  } catch {
    return `Automated release for v${version}`;
  }
  const notes = extractReleaseNotes(content, version, changelogFormat);
  return notes.length > 0 ? notes : `Automated release for v${version}`;
}

export function extractClosingReferencesFromNotes(notes: string): number[] {
  const refs = new Set<number>();
  const linkedPattern =
    /\b(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\b\s+\[#(\d+)\]\([^)]+\)/giu;
  for (const match of notes.matchAll(linkedPattern)) {
    const issue = Number(match[2] ?? "");
    if (Number.isInteger(issue) && issue > 0) {
      refs.add(issue);
    }
  }
  const plainPattern =
    /\b(close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)\b\s+#(\d+)/giu;
  for (const match of notes.matchAll(plainPattern)) {
    const issue = Number(match[2] ?? "");
    if (Number.isInteger(issue) && issue > 0) {
      refs.add(issue);
    }
  }
  return [...refs].sort((a, b) => a - b);
}

export function resolveTargetChangelogFile(
  config: VersionaryConfig,
  rootChangelogFile: string,
  targetPath: string,
): string {
  if (targetPath === ".") {
    return rootChangelogFile;
  }

  const packageConfig = config.packages?.[targetPath];
  const packageStrategy = resolveVersionStrategy({
    ...config,
    "release-type": packageConfig?.["release-type"] ?? config["release-type"],
  });
  const { changelogFile: packageChangelogFile } = getChangelogDefaults({
    "release-type": packageConfig?.["release-type"] ?? config["release-type"],
    "changelog-file":
      packageConfig?.["changelog-file"] ?? config["changelog-file"],
    "changelog-format":
      packageConfig?.["changelog-format"] ?? config["changelog-format"],
    defaultChangelogFormat: packageStrategy.getDefaultChangelogFormat?.(),
  });

  return path.posix.join(targetPath, packageChangelogFile);
}

function resolveTargetChangelogFormat(
  config: VersionaryConfig,
  targetPath: string,
): "markdown-changelog" | "r-news" {
  const packageConfig = config.packages?.[targetPath];
  const packageStrategy = resolveVersionStrategy({
    ...config,
    "release-type": packageConfig?.["release-type"] ?? config["release-type"],
  });
  const { changelogFormat } = getChangelogDefaults({
    "release-type": packageConfig?.["release-type"] ?? config["release-type"],
    "changelog-file":
      packageConfig?.["changelog-file"] ?? config["changelog-file"],
    "changelog-format":
      packageConfig?.["changelog-format"] ?? config["changelog-format"],
    defaultChangelogFormat: packageStrategy.getDefaultChangelogFormat?.(),
  });
  return changelogFormat;
}

function getTargetChangelog(config: VersionaryConfig, targetPath: string) {
  const strategy = resolveVersionStrategy(config);
  const { changelogFile } = getChangelogDefaults({
    ...config,
    defaultChangelogFormat: strategy.getDefaultChangelogFormat?.(),
  });
  return {
    file: resolveTargetChangelogFile(config, changelogFile, targetPath),
    format: resolveTargetChangelogFormat(config, targetPath),
  };
}

export async function runRelease(cwd = process.cwd()): Promise<string> {
  const result = await runReleaseDetailed(cwd, { logger: console });
  if (result.action === "release-skipped") {
    return result.reason;
  }
  return result.message;
}

type PublishedReleaseTarget =
  | ReleaseTargetOutcome
  | { tag: string; tagStatus: TagStepResult; metadataStatus: "skipped" };

export type RunReleaseResult = (
  | {
      action: "release-skipped";
      reason: string;
    }
  | ExternalReleaseResult
  | {
      action: "release-dry-run";
      message: string;
      targets: {
        tag: string;
        version: string;
      }[];
      releaseTargets: {
        path: string;
        tag: string;
        version: string;
        dependencies: string[];
      }[];
    }
  | {
      action: "release-published";
      message: string;
      releases: PublishedReleaseTarget[];
      releaseTargets: {
        path: string;
        tag: string;
        version: string;
        dependencies: string[];
      }[];
    }
) & {
  releaseReady?: boolean;
  externalReleaseTargets?: ExternalReleaseResult["releaseTargets"];
};

export type ExternalReleaseResult = {
  message: string;
  releaseTargets: {
    path: string;
    tag: string;
    version: string;
    dependencies: string[];
    sha: string;
    notes: string;
  }[];
} & ({ action: "release-ready" } | { action: "release-waiting" });

export function describeExternalRelease(
  cwd: string,
  config: VersionaryConfig,
  options: RunReleaseOptions,
): RunReleaseResult {
  const targets = readExternalReleaseTargets(cwd);
  if (targets.length === 0) {
    return {
      action: "release-skipped",
      reason: "No untagged external release targets found.",
    };
  }
  failOnStaleReleases(
    findStaleReleases(
      cwd,
      readReleaseIntents(cwd, readPendingReleaseTargets(cwd)),
      { paths: new Set(targets.map(({ path }) => path)) },
    ),
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
  const releaseTargets = releaseTargetHandoff(targets, options.logger).map(
    (target) => {
      const reviewed =
        target.sha === head ? config : loadConfig(cwd, target.sha).config;
      const { file, format } = getTargetChangelog(reviewed, target.path);
      const content = execFileSync(
        "git",
        ["show", `${target.sha}:./${file.replaceAll("\\", "/")}`],
        {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const notes = extractReleaseNotes(content, target.version, format);
      if (!notes) {
        throw new Error(
          `No release notes for ${target.tag} in ${file} at ${target.sha}. Correct the release PR before handing it to external tooling.`,
        );
      }
      return { ...target, notes };
    },
  );
  const ready = targets.some((target) => target.sha === head);
  if (options["dry-run"]) {
    return {
      action: "release-dry-run",
      message: `Dry run: would hand off external releases ${targets.map((target) => target.tag).join(", ")}`,
      targets: targets.map(({ tag, version }) => ({ tag, version })),
      releaseTargets,
    };
  }
  return {
    action: ready ? "release-ready" : "release-waiting",
    message: `${ready ? "Ready for external release" : "Waiting for external release"}: ${targets.map((target) => target.tag).join(", ")}`,
    releaseTargets,
  };
}

export interface RunReleaseOptions {
  logger?: VersionaryPluginContext["logger"];
  "dry-run"?: boolean;
}

export async function runReleaseDetailed(
  cwd = process.cwd(),
  options: RunReleaseOptions = {},
): Promise<RunReleaseResult> {
  const loaded = loadConfig(cwd);
  const external = describeExternalRelease(cwd, loaded.config, options);
  if (!hasManagedReleaseMode(loaded.config)) return external;
  const waitingPaths = readExternalReleaseWaitPaths(cwd);
  const managed = (target: { path: string }) =>
    resolveTargetReleaseMode(loaded.config, target.path) === "versionary" &&
    !waitingPaths.has(target.path);
  const pendingManaged = readPendingReleaseTargets(cwd).filter(
    (target) => managed(target) && !hasLocalTag(cwd, target.tag),
  );
  if (pendingManaged.length === 0 && external.action !== "release-skipped")
    return external;
  const externalHandoff =
    external.action === "release-ready" || external.action === "release-waiting"
      ? {
          externalReleaseTargets: external.releaseTargets,
          releaseReady: external.action === "release-ready",
        }
      : external.action === "release-dry-run"
        ? {
            externalReleaseTargets:
              external.releaseTargets as ExternalReleaseResult["releaseTargets"],
            releaseReady: false,
          }
        : {};
  const head = gitText(cwd, "rev-parse", "HEAD");
  const pending = readPendingReleaseTargets(cwd);
  const intents = readReleaseIntents(
    cwd,
    pending.length ? pending : readRecordedPendingReleaseTargets(cwd),
  );
  const retryPaths = intents.some(({ sha }) => sha !== head)
    ? releaseRecoveryPaths(cwd, head, intents)
    : undefined;
  const commitMessage = getHeadCommitMessage(cwd);
  if (
    !isReleaseCommitMessage(commitMessage) &&
    !hasReleaseStateChangeAtHead(cwd) &&
    !retryPaths?.size
  ) {
    return {
      action: "release-skipped",
      reason: "No release commit context detected; skipping release stage.",
    };
  }

  const strategy = resolveVersionStrategy(loaded.config);
  const referenceCommentMode =
    loaded.config["release-reference-comments"] ?? "off";
  const releaseTargets = readPendingReleaseTargets(cwd).filter(managed);
  if (loaded.config["separate-release-prs"] && releaseTargets.length === 0) {
    return {
      action: "release-skipped",
      reason:
        "No untagged package release targets found; skipping release stage.",
    };
  }
  // Recorded-but-fully-tagged targets mean this release already published, so
  // replaying them keeps a re-run idempotent (and still repairs missing release
  // metadata). Only a repo that never recorded any target may fall back to
  // tagging the root package.
  const recordedTargets =
    releaseTargets.length > 0
      ? releaseTargets
      : readRecordedPendingReleaseTargets(cwd).filter(managed);
  if (
    recordedTargets.length === 0 &&
    readRecordedPendingReleaseTargets(cwd).length > 0
  ) {
    return {
      action: "release-skipped",
      reason: "No Versionary-managed release targets found.",
    };
  }
  const version =
    recordedTargets.length === 0
      ? strategy.readVersion(cwd, loaded.config)
      : undefined;
  const targets =
    recordedTargets.length > 0
      ? recordedTargets
      : [
          {
            path: ".",
            version: version as string,
            tag: `v${version as string}`,
          },
        ];
  const releaseTargetPlan = releaseTargetHandoff(targets, options.logger);
  const committed = new Set(intents.map(({ target }) => target.path));
  const uncommitted = releaseTargets.filter(({ path }) => !committed.has(path));
  if (uncommitted.length) {
    throw new Error(
      `Release state for ${uncommitted.map(({ tag }) => tag).join(", ")} must be committed before publishing. Check out the merged release PR and retry.`,
    );
  }
  failOnStaleReleases(
    findStaleReleases(cwd, intents, {
      paths: new Set(targets.map(({ path }) => path)),
      retryAt: retryPaths?.size ? head : undefined,
      retryPaths,
    }),
  );
  const shaByPath = new Map(
    groupReleaseIntents(intents).flatMap((cohort) => {
      const retryAt = cohort.some(({ target }) => retryPaths?.has(target.path))
        ? head
        : undefined;
      const sha = resolveIntentTagSha(loaded.config, cohort, retryAt);
      return cohort.map(({ target }) => [target.path, sha] as const);
    }),
  );

  if (options["dry-run"]) {
    const targetList = targets.map(
      (target) => `${target.tag} (${target.version})`,
    );
    return {
      action: "release-dry-run",
      targets: targets.map((target) => ({
        tag: target.tag,
        version: target.version,
      })),
      releaseTargets: releaseTargetPlan,
      ...externalHandoff,
      message: `Dry run: would publish releases ${targetList.join(", ")}`,
    };
  }

  const scmClient = getScmClient();
  const intentByPath = new Map(
    intents.map((intent) => [intent.target.path, intent]),
  );

  const releases: PublishedReleaseTarget[] = [];
  const referenceReleases: {
    name?: string;
    tag: string;
    version: string;
    releaseUrl: string;
    references: number[];
  }[] = [];
  for (const target of targets) {
    const sha = shaByPath.get(target.path);
    const createPlatformRelease =
      loaded.config.packages?.[target.path]?.["platform-release"] ??
      loaded.config["platform-release"] ??
      true;
    if (!createPlatformRelease) {
      releases.push({
        tag: target.tag,
        tagStatus: pushReleaseTag(cwd, target.tag, sha),
        metadataStatus: "skipped",
      });
      continue;
    }

    const notesSha =
      sha && hasLocalTag(cwd, target.tag)
        ? `refs/tags/${target.tag}^{commit}`
        : sha;
    const reviewed =
      notesSha && notesSha !== head
        ? loadConfig(cwd, notesSha).config
        : loaded.config;
    const { file: targetChangelogFile, format: targetChangelogFormat } =
      getTargetChangelog(reviewed, target.path);
    const releaseNotes = readReleaseNotes(
      cwd,
      target.version,
      targetChangelogFile,
      targetChangelogFormat,
      notesSha,
    );
    const references = extractClosingReferencesFromNotes(releaseNotes);
    let contributors: ReturnType<typeof collectReleaseContributors>;
    if (
      scmClient.provider === "github" &&
      reviewed["include-commit-authors"] !== false
    ) {
      try {
        contributors = collectReleaseContributors(
          cwd,
          target.path,
          notesSha ?? head,
          intentByPath.get(target.path),
          reviewed["include-commit-authors"] !== true,
        );
      } catch {
        options.logger?.warn(
          `Could not collect contributors for ${target.tag}. Publishing the release without contributor credits.`,
        );
      }
    }
    const outcome = await executeIdempotentReleaseTarget(
      cwd,
      {
        tag: target.tag,
        version: target.version,
        notes: releaseNotes,
        ...(contributors && { contributors }),
        draft: resolveTargetReleaseDraft(loaded.config, target.path),
        makeLatest: resolveTargetReleaseLatest(loaded.config, target.path)
          ? "true"
          : "false",
      },
      {
        sha,
        createReleaseMetadata: (input) =>
          scmClient.createReleaseMetadata(input, {
            cwd,
            logger: options.logger,
          }),
        logger: options.logger,
      },
    );
    releases.push(outcome);
    const releaseWasCreated =
      outcome.tagStatus === "created" || outcome.metadataStatus === "created";
    if (references.length > 0 && releaseWasCreated) {
      referenceReleases.push({
        name: resolveTargetPackageName(cwd, loaded.config, target.path),
        tag: outcome.tag,
        version: target.version,
        releaseUrl: outcome.url,
        references,
      });
    }
  }

  if (loaded.config["review-mode"] !== "direct") {
    await reportReleaseReviewOutcome(cwd, intents, {
      releases: releases.map((outcome) => ({
        tag: outcome.tag,
        url: "url" in outcome ? outcome.url : undefined,
      })),
    });
  }

  if (
    referenceReleases.length > 0 &&
    referenceCommentMode !== "off" &&
    scmClient.createReleaseReferenceComments
  ) {
    await scmClient.createReleaseReferenceComments(
      {
        releases: referenceReleases,
        mode: referenceCommentMode,
      },
      {
        cwd,
        logger: options.logger,
      },
    );
  }

  const published = releases.map((outcome) => {
    const { tag, tagStatus, metadataStatus } = outcome;
    const label = "url" in outcome ? `${tag}: ${outcome.url}` : tag;
    return `${label} (tag=${tagStatus}, metadata=${metadataStatus})`;
  });
  return {
    action: "release-published",
    ...externalHandoff,
    releases,
    releaseTargets: releaseTargetPlan,
    message: `Published releases ${published.join(", ")}`,
  };
}

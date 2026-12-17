#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";
import { type CiDecision, evaluateCi } from "../ci.js";
import { writeCommitOverride } from "../config/commit-overrides.js";
import { loadConfig } from "../config/load-config.js";
import { resolveCommitSha } from "../git/commit-overrides.js";
import { gitText } from "../git/worktree.js";
import {
  prependChangelog,
  renderReleasePlanChangelog,
} from "../release/changelog.js";
import { writeReleaseCheckSummary } from "../release/check-summary.js";
import { runDirectRelease } from "../release/direct.js";
import {
  findStaleReleases,
  hasReleaseRecoveryAtHead,
  type StaleRelease,
  StaleReleaseError,
} from "../release/freshness.js";
import {
  hasExternalReleaseMode,
  resolveTargetReleaseMode,
} from "../release/mode.js";
import { createReleasePlan, type ReleasePlan } from "../release/plan.js";
import {
  closeStaleReviewRequestIfExists,
  isReleaseCommitMessage,
  openOrUpdateReviewRequest,
  prepareCorrectiveReleasePr,
  preparePendingReleasePr,
  preparePendingSeparateReleasePrs,
  prepareReleasePr,
  prepareSeparateReleasePrs,
  pushReleaseBranch,
  type ReviewRequestRunResult,
  reconcileSeparateReviewRequests,
  resolveReleaseHighlights,
} from "../release/pr.js";
import {
  describeExternalRelease,
  type ExternalReleaseResult,
  runRelease,
  runReleaseDetailed,
} from "../release/release.js";
import { reportReleaseReviewOutcome } from "../release/review-outcome.js";
import {
  hasFullyUntaggedPendingRelease,
  hasLocalTag,
  hasReleaseStateChangeAtHead,
  readExternalReleaseWaitPaths,
  readPendingReleaseTargets,
  readReleaseIntents,
} from "../release/state.js";
import { verifyProject } from "../release/verify-project.js";
import type { VersionaryCommitOverride } from "../types/config.js";

function recordCommitOverride(
  command: "exclude" | "correct",
  args: string[],
): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      reason: { type: "string" },
      ...(command === "correct"
        ? { message: { type: "string" as const } }
        : {}),
    },
  });
  if (positionals.length !== 1 || (command === "correct" && !values.message)) {
    throw new Error(
      `Usage: versionary ${command} <sha>${command === "correct" ? ' --message "<commit message>"' : ""} [--reason "<reason>"]`,
    );
  }
  const reason = values.reason?.trim();
  if (values.reason !== undefined && !reason) {
    throw new Error("The exclusion or correction reason must not be empty.");
  }
  const cwd = process.cwd();
  const loaded = loadConfig(cwd);
  const hash = resolveCommitSha(cwd, positionals[0]);
  const override: VersionaryCommitOverride = {
    ...(command === "exclude"
      ? { skip: true as const }
      : { message: values.message as string }),
    ...(reason ? { reason } : {}),
  };
  const plan = createReleasePlan(cwd, {
    commitOverrides: { ...loaded.config["commit-overrides"], [hash]: override },
  });
  if (
    !plan.commitOverrides?.find((entry) => entry.hash === hash)?.packages.length
  ) {
    throw new Error(
      `Commit ${hash} is outside every configured package's unreleased commit window.`,
    );
  }
  writeCommitOverride(loaded, hash, override);
  console.log(
    `${command === "exclude" ? "Excluded" : "Corrected"} ${hash} in ${path.basename(loaded.path)}. Commit the configuration change to share it with CI.`,
  );
  return 0;
}

/**
 * What a dry run would actually release. `plan.nextVersion` is the repository
 * aggregate, which in a monorepo names no real release, so prefer the
 * per-package versions whenever the plan has them.
 */
function formatDryRunReleaseSubject(plan: ReleasePlan): string {
  const releasing = (plan.packages ?? []).filter((pkg) => pkg.nextVersion);
  if (releasing.length === 0) {
    return plan.nextVersion ?? "";
  }
  return releasing
    .map(
      (pkg) =>
        `${pkg.path === "." ? plan.packageName : pkg.path} ${pkg.nextVersion}`,
    )
    .join(", ");
}

function printVerifyResult(): number {
  const result = verifyProject();
  const categories: Array<{
    key: "config" | "paths" | "version-files";
    title: string;
  }> = [
    { key: "config", title: "Config" },
    { key: "paths", title: "Paths" },
    { key: "version-files", title: "Version files" },
  ];

  for (const category of categories) {
    const checks = result.checks.filter(
      (check) => check.category === category.key,
    );
    if (checks.length === 0) {
      continue;
    }
    console.log(`${category.title}:`);
    for (const check of checks) {
      const status = check.ok ? "OK" : "FAIL";
      console.log(`  [${status}] ${check.name} - ${check.details}`);
      if (!check.ok && check.remediation) {
        console.log(`         Fix: ${check.remediation}`);
      }
    }
    console.log("");
  }

  console.log(
    result.ok ? "Summary: all checks passed." : "Summary: checks failed.",
  );
  return result.ok ? 0 : 1;
}

interface CliFlags {
  json: boolean;
  "dry-run": boolean;
}

interface RunJsonResult {
  action:
    | "noop"
    | "pr-prepared"
    | "pr-up-to-date"
    | "pr-dry-run"
    | "release-skipped"
    | "release-dry-run"
    | "release-ready"
    | "release-waiting"
    | "release-published";
  message: string;
  releaseCreated: boolean;
  releaseReady?: boolean;
  externalReleaseTargets?: ExternalReleaseResult["releaseTargets"];
  tagNames: string[];
  reviewUrl?: string;
  branch?: string;
  title?: string;
  reviewRequests?: ReviewRequestRunResult[];
  releaseTargets?: {
    path: string;
    tag: string;
    version: string;
    dependencies: string[];
    sha?: string;
    notes?: string;
  }[];
  targets?: {
    tag: string;
    version: string;
  }[];
}

function parseFlags(args: string[]): CliFlags {
  return {
    json: args.includes("--json"),
    "dry-run": args.includes("--dry-run"),
  };
}

let externalAtStart: ExternalReleaseResult | undefined;

function emitJson(payload: RunJsonResult | CiDecision): void {
  if (
    payload.action !== "ci-evaluated" &&
    externalAtStart &&
    !payload.externalReleaseTargets
  ) {
    payload = {
      ...payload,
      externalReleaseTargets: externalAtStart.releaseTargets,
      releaseReady:
        payload.action === "release-ready" &&
        externalAtStart.action === "release-ready",
    };
  }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function printExternalRelease(
  result: ExternalReleaseResult,
  flags: CliFlags,
): void {
  if (flags.json) {
    emitJson({
      action: result.action,
      message: result.message,
      releaseCreated: false,
      tagNames: [],
      releaseTargets: result.releaseTargets,
      externalReleaseTargets: result.releaseTargets,
      releaseReady: result.action === "release-ready",
    });
  } else {
    console.log(result.message);
  }
}

function reviewResultPayload(
  action: RunJsonResult["action"],
  message: string,
  reviewRequests: ReviewRequestRunResult[],
): RunJsonResult {
  const primary = reviewRequests[0];
  return {
    action,
    message,
    releaseCreated: false,
    tagNames: [],
    reviewUrl: primary?.reviewUrl,
    branch: primary?.branch,
    title: primary?.title,
    reviewRequests,
    targets: reviewRequests.flatMap((request) =>
      request.targets.map((target) => ({
        tag: target.tag,
        version: target.version,
      })),
    ),
  };
}

function printReviewResults(
  message: string,
  reviewRequests: ReviewRequestRunResult[],
): void {
  console.log(message);
  for (const request of reviewRequests) {
    console.log(`${request.branch}: ${request.title}`);
    if (request.reviewUrl) {
      console.log(request.reviewUrl);
    }
  }
}

async function prepareCurrentSeparateReviewRequests(
  flags: CliFlags,
  logger?: Console,
): Promise<{
  reviewRequests: ReviewRequestRunResult[];
  updated: boolean;
}> {
  const cwd = process.cwd();
  const prepared = prepareSeparateReleasePrs(cwd, {
    logger,
    "dry-run": flags["dry-run"],
  });
  const reviewRequests = await reconcileSeparateReviewRequests(cwd, prepared, {
    logger,
    "dry-run": flags["dry-run"],
  });
  return {
    reviewRequests,
    updated: reviewRequests.some((request) => request.status === "prepared"),
  };
}

function skipOutdatedCorrection(
  cwd: string,
  ref: string,
  flags: CliFlags,
): boolean {
  const [remoteSha] = gitText(cwd, "ls-remote", "--refs", "origin", ref).split(
    "\t",
  );
  if (remoteSha === gitText(cwd, "rev-parse", "HEAD")) return false;

  const message = `The push commit is no longer the tip of ${ref}. Skipping corrective release PR preparation.`;
  if (flags.json) {
    emitJson({
      action: "release-skipped",
      message,
      releaseCreated: false,
      tagNames: [],
    });
  } else {
    console.log(message);
  }
  return true;
}

async function prepareCorrectiveReviewRequest(
  cwd: string,
  stale: StaleRelease[],
  flags: CliFlags,
  logger?: Console,
  automatic = false,
): Promise<void> {
  const ref = process.env.GITHUB_REF;
  const pushRef =
    automatic &&
    !flags["dry-run"] &&
    process.env.GITHUB_EVENT_NAME === "push" &&
    ref?.startsWith("refs/heads/")
      ? ref
      : undefined;
  if (pushRef && skipOutdatedCorrection(cwd, pushRef, flags)) return;
  const candidate = prepareCorrectiveReleasePr(
    cwd,
    stale.flatMap(({ intents }) => intents),
    { logger, "dry-run": flags["dry-run"] },
  );
  if (pushRef && skipOutdatedCorrection(cwd, pushRef, flags)) return;
  const reviewRequests = await reconcileSeparateReviewRequests(
    cwd,
    [candidate],
    {
      logger,
      "dry-run": flags["dry-run"],
      recovered: true,
    },
  );
  const correctiveUrl = reviewRequests[0]?.reviewUrl;
  if (correctiveUrl && !flags["dry-run"]) {
    await reportReleaseReviewOutcome(
      cwd,
      stale.flatMap(({ intents }) => intents),
      { correctiveUrl },
    );
  }
  const action = flags["dry-run"]
    ? "pr-dry-run"
    : reviewRequests.some((request) => request.status === "recovered")
      ? "pr-prepared"
      : "pr-up-to-date";
  const message = flags["dry-run"]
    ? `Dry run: would prepare corrective release PR on ${candidate.branch}.`
    : action === "pr-prepared"
      ? `Prepared corrective release PR on ${candidate.branch}.`
      : `Corrective release PR on ${candidate.branch} is already up to date.`;
  if (flags.json) {
    emitJson(reviewResultPayload(action, message, reviewRequests));
  } else {
    printReviewResults(message, reviewRequests);
  }
}

async function recoverPendingReleaseIfNeeded(
  flags: CliFlags,
  logger?: Console,
  automatic = false,
): Promise<boolean> {
  const cwd = process.cwd();
  const loaded = loadConfig(cwd);
  const pending = readPendingReleaseTargets(cwd);
  const intents = readReleaseIntents(cwd, pending);
  let stale = findStaleReleases(cwd, intents);
  if (stale.length === 0 && intents.length > 0) {
    const waiting = readExternalReleaseWaitPaths(cwd);
    const managed = pending.filter(
      (target) =>
        resolveTargetReleaseMode(loaded.config, target.path) === "versionary" &&
        !waiting.has(target.path) &&
        !hasLocalTag(cwd, target.tag),
    );
    if (managed.length > 0) {
      stale = findStaleReleases(cwd, intents, {
        paths: new Set(managed.map(({ path }) => path)),
        retryAt: gitText(cwd, "rev-parse", "HEAD"),
      });
    }
  }
  if (stale.length > 0) {
    await prepareCorrectiveReviewRequest(cwd, stale, flags, logger, automatic);
    return true;
  }
  if (
    hasExternalReleaseMode(loaded.config) &&
    !hasFullyUntaggedPendingRelease(cwd) &&
    !createReleasePlan(cwd).nextVersion
  ) {
    const result = await runReleaseDetailed(cwd, {
      logger,
      "dry-run": flags["dry-run"],
    });
    if (
      result.action === "release-ready" ||
      result.action === "release-waiting"
    ) {
      printExternalRelease(result, flags);
      return true;
    }
    if (result.action === "release-dry-run") {
      if (flags.json) {
        emitJson({
          action: result.action,
          message: result.message,
          releaseCreated: false,
          tagNames: result.targets.map((target) => target.tag),
          releaseTargets: result.releaseTargets,
          targets: result.targets,
        });
      } else {
        console.log(result.message);
      }
      return true;
    }
    return false;
  }
  if (!hasFullyUntaggedPendingRelease(cwd)) {
    return false;
  }

  const pendingTargets = readPendingReleaseTargets(cwd);
  const releaseBranch = loaded.config["release-branch"] ?? "versionary/release";
  if (loaded.config["separate-release-prs"]) {
    const prepared = preparePendingSeparateReleasePrs(cwd, {
      logger,
      "dry-run": flags["dry-run"],
    });
    const reviewRequests = await reconcileSeparateReviewRequests(
      cwd,
      prepared,
      {
        logger,
        "dry-run": flags["dry-run"],
        recovered: true,
      },
    );
    const action = flags["dry-run"]
      ? "pr-dry-run"
      : reviewRequests.some((request) => request.status === "recovered")
        ? "pr-prepared"
        : "pr-up-to-date";
    const message = flags["dry-run"]
      ? `Dry run: would recover ${prepared.length} pending package release PR${prepared.length === 1 ? "" : "s"}.`
      : action === "pr-prepared"
        ? `Prepared ${prepared.length} pending package release recovery PR${prepared.length === 1 ? "" : "s"}.`
        : "Pending package release recovery PRs are already up to date.";
    if (flags.json) {
      emitJson(reviewResultPayload(action, message, reviewRequests));
      return true;
    }
    printReviewResults(message, reviewRequests);
    return true;
  }

  if (flags["dry-run"]) {
    const message = `Dry run: would recover pending releases ${pendingTargets.map((target) => target.tag).join(", ")} on branch ${releaseBranch}`;
    if (flags.json) {
      emitJson({
        action: "pr-dry-run",
        message,
        releaseCreated: false,
        tagNames: [],
        branch: releaseBranch,
        targets: pendingTargets.map((target) => ({
          tag: target.tag,
          version: target.version,
        })),
      });
      return true;
    }
    console.log(message);
    return true;
  }

  const recovery = preparePendingReleasePr(cwd, { logger });
  if (!recovery.updated) {
    const message = `Pending release recovery branch ${recovery.branch} is already up to date.`;
    if (flags.json) {
      emitJson({
        action: "pr-up-to-date",
        message,
        releaseCreated: false,
        tagNames: [],
        branch: recovery.branch,
        title: recovery.title,
      });
      return true;
    }
    console.log(message);
    console.log(`Title: ${recovery.title}`);
    return true;
  }

  pushReleaseBranch(cwd, recovery.branch);
  const primaryVersion = recovery.targets[0]?.version ?? "";
  const reviewResult = await openOrUpdateReviewRequest(
    cwd,
    recovery.branch,
    recovery.title,
    primaryVersion,
    primaryVersion,
    [],
    null,
    { logger, body: recovery.body },
  );
  const message = `Prepared pending release recovery PR branch ${recovery.branch}`;
  if (flags.json) {
    emitJson({
      action: "pr-prepared",
      message,
      releaseCreated: false,
      tagNames: [],
      reviewUrl: reviewResult,
      branch: recovery.branch,
      title: recovery.title,
    });
    return true;
  }
  console.log(message);
  console.log(`Title: ${recovery.title}`);
  console.log(reviewResult);
  return true;
}

async function dispatchCommand(
  command: string | undefined,
  args: string[],
  flags: CliFlags,
): Promise<number> {
  if (
    command === "run" &&
    hasExternalReleaseMode(loadConfig(process.cwd()).config)
  ) {
    // Preparing a PR can check out its branch; only hand off already-merged intent.
    const external = describeExternalRelease(
      process.cwd(),
      loadConfig(process.cwd()).config,
      {},
    );
    if (
      external.action === "release-ready" ||
      external.action === "release-waiting"
    )
      externalAtStart = external;
  }
  const logger = flags.json ? undefined : console;
  if (command === "ci") {
    const decision = evaluateCi();
    if (flags.json) {
      emitJson(decision);
    } else {
      console.log(decision.message);
    }
    return 0;
  }
  if (!command || command === "run") {
    if (loadConfig(process.cwd()).config["review-mode"] === "direct") {
      const release = await runDirectRelease(process.cwd(), {
        logger,
        "dry-run": flags["dry-run"],
      });
      const message =
        release.action === "release-skipped" ? release.reason : release.message;
      if (flags.json) {
        emitJson({
          action: release.action,
          externalReleaseTargets:
            "externalReleaseTargets" in release
              ? release.externalReleaseTargets
              : undefined,
          releaseReady:
            "releaseReady" in release ? release.releaseReady : undefined,
          message,
          releaseCreated:
            release.action === "release-published" &&
            release.releases.some(
              (target) => target.metadataStatus !== "skipped",
            ),
          tagNames:
            release.action === "release-published"
              ? release.releases.map((target) => target.tag)
              : release.action === "release-dry-run"
                ? release.targets.map((target) => target.tag)
                : [],
          ...("releaseTargets" in release
            ? { releaseTargets: release.releaseTargets }
            : {}),
          ...(release.action === "release-dry-run"
            ? { targets: release.targets }
            : {}),
        });
      } else {
        console.log(message);
      }
      return 0;
    }
    const commitMessage = execFileSync("git", ["log", "-1", "--pretty=%B"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

    if (
      isReleaseCommitMessage(commitMessage) ||
      hasReleaseStateChangeAtHead(process.cwd()) ||
      hasReleaseRecoveryAtHead(process.cwd())
    ) {
      const release = await runReleaseDetailed(process.cwd(), {
        logger,
        "dry-run": flags["dry-run"],
      });
      if (
        release.action === "release-ready" ||
        release.action === "release-waiting"
      ) {
        printExternalRelease(release, flags);
        return 0;
      }
      if (release.action === "release-skipped") {
        if (flags.json) {
          emitJson({
            action: "release-skipped",
            message: release.reason,
            releaseCreated: false,
            tagNames: [],
          });
        } else {
          console.log(release.reason);
        }
        return 0;
      }
      if (release.action === "release-dry-run") {
        if (flags.json) {
          emitJson({
            action: "release-dry-run",
            externalReleaseTargets: release.externalReleaseTargets,
            releaseReady: false,
            message: release.message,
            releaseCreated: false,
            tagNames: release.targets.map((target) => target.tag),
            releaseTargets: release.releaseTargets,
            targets: release.targets,
          });
        } else {
          console.log(release.message);
        }
        return 0;
      }

      let reviewRequests: ReviewRequestRunResult[] = [];
      if (loadConfig(process.cwd()).config["separate-release-prs"]) {
        reviewRequests = (
          await prepareCurrentSeparateReviewRequests(
            { ...flags, "dry-run": false },
            logger,
          )
        ).reviewRequests;
      }
      if (flags.json) {
        const primary = reviewRequests[0];
        emitJson({
          action: "release-published",
          externalReleaseTargets: release.externalReleaseTargets,
          releaseReady: release.releaseReady,
          message: release.message,
          releaseCreated: release.releases.some(
            (target) => target.metadataStatus !== "skipped",
          ),
          tagNames: release.releases.map((target) => target.tag),
          releaseTargets: release.releaseTargets,
          reviewUrl: primary?.reviewUrl,
          branch: primary?.branch,
          title: primary?.title,
          reviewRequests,
        });
      } else {
        console.log(release.message);
        if (reviewRequests.length > 0) {
          printReviewResults(
            `Reconciled ${reviewRequests.length} remaining package release PR${reviewRequests.length === 1 ? "" : "s"}.`,
            reviewRequests,
          );
        }
      }
      return 0;
    }

    if (await recoverPendingReleaseIfNeeded(flags, logger, true)) {
      return 0;
    }

    const plan = createReleasePlan();
    if (!plan.nextVersion) {
      if (!flags["dry-run"]) {
        await closeStaleReviewRequestIfExists(process.cwd(), { logger });
      }
      const message = "No releasable commits found. Nothing to do.";
      if (flags.json) {
        emitJson({
          action: "noop",
          message,
          releaseCreated: false,
          tagNames: [],
        });
        return 0;
      }
      console.log(message);
      return 0;
    }

    if (loadConfig(process.cwd()).config["separate-release-prs"]) {
      const { reviewRequests, updated } =
        await prepareCurrentSeparateReviewRequests(flags, logger);
      const action = flags["dry-run"]
        ? "pr-dry-run"
        : updated
          ? "pr-prepared"
          : "pr-up-to-date";
      const message = flags["dry-run"]
        ? `Dry run: would prepare ${reviewRequests.length} package release PR${reviewRequests.length === 1 ? "" : "s"}.`
        : updated
          ? `Prepared ${reviewRequests.length} package release PR${reviewRequests.length === 1 ? "" : "s"}.`
          : "Package release PRs are already up to date.";
      if (flags.json) {
        emitJson(reviewResultPayload(action, message, reviewRequests));
      } else {
        printReviewResults(message, reviewRequests);
      }
      return 0;
    }

    if (flags["dry-run"]) {
      const dryRunMessage = `Dry run: would prepare release PR branch ${plan.releaseBranchPrefix} for ${formatDryRunReleaseSubject(plan)}`;
      if (flags.json) {
        emitJson({
          action: "pr-dry-run",
          message: dryRunMessage,
          releaseCreated: false,
          tagNames: [],
          branch: plan.releaseBranchPrefix,
          targets: plan.packages
            ?.filter((pkg) => pkg.nextVersion)
            .map((pkg) => ({
              tag:
                pkg.path === "."
                  ? `v${pkg.nextVersion ?? ""}`
                  : `${pkg.path}-v${pkg.nextVersion ?? ""}`,
              version: pkg.nextVersion ?? "",
            })) ?? [
            {
              tag: `v${plan.nextVersion}`,
              version: plan.nextVersion,
            },
          ],
        });
        return 0;
      }
      console.log(dryRunMessage);
      return 0;
    }

    const pr = prepareReleasePr(process.cwd(), { logger });
    if (!pr.updated) {
      const message = `Release PR branch ${pr.branch} is already up to date.`;
      if (flags.json) {
        emitJson({
          action: "pr-up-to-date",
          message,
          releaseCreated: false,
          tagNames: [],
          branch: pr.branch,
          title: pr.title,
        });
        return 0;
      }
      console.log(message);
      console.log(`Title: ${pr.title}`);
      return 0;
    }
    pushReleaseBranch(process.cwd(), pr.branch);
    const reviewResult = await openOrUpdateReviewRequest(
      process.cwd(),
      pr.branch,
      pr.title,
      pr.version,
      pr.previousVersion,
      pr.commits,
      pr.plan,
      { logger, highlights: pr.highlights },
    );
    const message = `Prepared release PR branch ${pr.branch}`;
    if (flags.json) {
      emitJson({
        action: "pr-prepared",
        message,
        releaseCreated: false,
        tagNames: [],
        reviewUrl: reviewResult,
        branch: pr.branch,
        title: pr.title,
      });
      return 0;
    }
    console.log(message);
    console.log(`Title: ${pr.title}`);
    console.log(reviewResult);
    return 0;
  }

  if (command === "verify") {
    return printVerifyResult();
  }

  if (command === "exclude" || command === "correct") {
    return recordCommitOverride(command, args);
  }

  if (command === "plan") {
    const plan = createReleasePlan();
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }

  if (command === "changelog") {
    const write = args.includes("--write");
    const plan = createReleasePlan();
    if (!plan.nextVersion) {
      console.log("No releasable commits found.");
      return 0;
    }

    const highlightsResult = resolveReleaseHighlights(
      process.cwd(),
      plan.changelogFile,
      plan.changelogFormat,
    );
    const section = renderReleasePlanChangelog(plan, {
      highlights: highlightsResult.highlights,
    });
    if (!write) {
      console.log(section);
      return 0;
    }

    prependChangelog(
      process.cwd(),
      plan.changelogFile,
      section,
      plan.changelogFormat,
    );
    console.log(`Updated ${plan.changelogFile}`);
    return 0;
  }

  if (command === "pr") {
    if (
      await recoverPendingReleaseIfNeeded({ ...flags, json: false }, console)
    ) {
      return 0;
    }

    const plan = createReleasePlan();
    if (!plan.nextVersion) {
      if (!flags["dry-run"]) {
        await closeStaleReviewRequestIfExists(process.cwd(), {
          logger: console,
        });
      }
      console.log("No releasable commits found. Nothing to do.");
      return 0;
    }

    if (loadConfig(process.cwd()).config["separate-release-prs"]) {
      const { reviewRequests, updated } =
        await prepareCurrentSeparateReviewRequests(flags, console);
      const message = flags["dry-run"]
        ? `Dry run: would prepare ${reviewRequests.length} package release PR${reviewRequests.length === 1 ? "" : "s"}.`
        : updated
          ? `Prepared ${reviewRequests.length} package release PR${reviewRequests.length === 1 ? "" : "s"}.`
          : "Package release PRs are already up to date.";
      printReviewResults(message, reviewRequests);
      return 0;
    }

    if (flags["dry-run"]) {
      console.log(
        `Dry run: would prepare release PR branch ${plan.releaseBranchPrefix} for ${formatDryRunReleaseSubject(plan)}`,
      );
      return 0;
    }
    const pr = prepareReleasePr(process.cwd(), { logger: console });
    if (!pr.updated) {
      console.log(`Release PR branch ${pr.branch} is already up to date.`);
      console.log(`Title: ${pr.title}`);
      return 0;
    }
    pushReleaseBranch(process.cwd(), pr.branch);
    const reviewResult = await openOrUpdateReviewRequest(
      process.cwd(),
      pr.branch,
      pr.title,
      pr.version,
      pr.previousVersion,
      pr.commits,
      pr.plan,
      { highlights: pr.highlights },
    );
    console.log(`Prepared release PR branch ${pr.branch}`);
    console.log(`Title: ${pr.title}`);
    console.log(reviewResult);
    return 0;
  }

  if (command === "release") {
    if (flags["dry-run"]) {
      const cwd = process.cwd();
      const result = await runReleaseDetailed(cwd, {
        logger,
        "dry-run": true,
      }).catch((error: unknown) => {
        writeReleaseCheckSummary(cwd, { error });
        throw error;
      });
      writeReleaseCheckSummary(cwd, { release: result });
      console.log(
        result.action === "release-skipped" ? result.reason : result.message,
      );
      return 0;
    }
    const message = await runRelease(process.cwd());
    console.log(message);
    return 0;
  }

  console.log("Usage: versionary <command>");
  console.log("Commands:");
  console.log(
    "  run [--json] [--dry-run]  Auto-dispatch release PR/update or release publish by context",
  );
  console.log("  verify  Validate config and basic repository shape");
  console.log("  ci [--json]  Decide whether CI should run checks");
  console.log("  plan    Print release plan");
  console.log(
    '  exclude <sha> [--reason "..."]  Exclude a commit from release analysis and notes',
  );
  console.log(
    '  correct <sha> --message "..." [--reason "..."]  Correct a commit for release analysis and notes',
  );
  console.log("  changelog [--write]  Print or write changelog section");
  console.log("  pr [--dry-run]      Prepare release PR commit and branch");
  console.log(
    "  release [--dry-run] Publish release metadata for release commit context",
  );
  return 1;
}

async function main(): Promise<number> {
  const [, , command, ...args] = process.argv;
  const flags = parseFlags(args);
  try {
    return await dispatchCommand(command, args, flags);
  } catch (error) {
    const cwd = process.cwd();
    if (
      !(error instanceof StaleReleaseError) ||
      (command && command !== "run") ||
      loadConfig(cwd).config["review-mode"] === "direct"
    ) {
      throw error;
    }
    await prepareCorrectiveReviewRequest(
      cwd,
      error.releases,
      flags,
      flags.json ? undefined : console,
      true,
    );
    return 0;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });

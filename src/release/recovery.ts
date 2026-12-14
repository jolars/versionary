import { gitText } from "../git/worktree.js";
import type { VersionaryScmReleaseMetadataResult } from "../types/plugins.js";

export type TagStepResult = "created" | "exists";

export interface ReleaseTargetInput {
  tag: string;
  version: string;
  notes: string;
  draft?: boolean;
  makeLatest?: "true" | "false" | "legacy";
}

export interface ReleaseExecutionContext {
  sha?: string;
  createReleaseMetadata: (
    input: ReleaseTargetInput,
  ) => Promise<VersionaryScmReleaseMetadataResult>;
  logger?: {
    info: (message: string) => void;
  };
}

export interface ReleaseTargetOutcome {
  tag: string;
  tagStatus: TagStepResult;
  metadataStatus: "created" | "exists";
  url: string;
}

function readRemoteTagSha(cwd: string, ref: string): string | undefined {
  try {
    const output = gitText(cwd, "ls-remote", "--tags", "origin", ref);
    return output ? output.split(/\s+/u)[0] : undefined;
  } catch {
    return undefined;
  }
}

function hasMatchingRemoteTag(
  cwd: string,
  tag: string,
  localSha: string,
): boolean {
  const remoteSha = readRemoteTagSha(cwd, `refs/tags/${tag}`);
  if (remoteSha && remoteSha !== localSha) {
    throw new Error(
      `Tag drift detected for "${tag}": local tag (${localSha.slice(0, 7)}) differs from remote (${remoteSha.slice(0, 7)}). Resolve the tag mismatch before retrying release.`,
    );
  }
  return remoteSha === localSha;
}

export function pushReleaseTag(
  cwd: string,
  tag: string,
  sha?: string,
): TagStepResult {
  const ref = `refs/tags/${tag}`;
  const localTagExists = gitText(cwd, "tag", "--list", tag).length > 0;

  if (!localTagExists) {
    try {
      gitText(cwd, "tag", tag, ...(sha ? [sha] : []));
    } catch {
      throw new Error(
        `Failed creating local tag "${tag}". Ensure repository is writable and retry.`,
      );
    }
  }

  const localSha = gitText(cwd, "rev-parse", "--verify", ref);
  if (localTagExists) {
    if (hasMatchingRemoteTag(cwd, tag, localSha)) {
      return "exists";
    }
    const targetSha = gitText(
      cwd,
      "rev-parse",
      "--verify",
      `${sha ?? "HEAD"}^{commit}`,
    );
    const taggedCommit = gitText(
      cwd,
      "rev-parse",
      "--verify",
      `${ref}^{commit}`,
    );
    if (taggedCommit !== targetSha) {
      throw new Error(
        `Tag drift detected for "${tag}": the local tag points to ${taggedCommit.slice(0, 7)}, but the release targets ${targetSha.slice(0, 7)}. Resolve the tag mismatch before retrying release.`,
      );
    }
  }

  try {
    gitText(cwd, "push", "origin", ref);
    return "created";
  } catch {
    if (hasMatchingRemoteTag(cwd, tag, localSha)) {
      return "exists";
    }
    // Pending release state uses local tags to recognize completed targets.
    // Remove only the ref this attempt created, keeping later edits intact.
    if (!localTagExists) {
      gitText(cwd, "update-ref", "-d", ref, localSha);
    }
    throw new Error(
      `Failed pushing tag "${tag}" to origin. Check push permissions and remote connectivity, then retry.`,
    );
  }
}

export async function executeIdempotentReleaseTarget(
  cwd: string,
  target: ReleaseTargetInput,
  context: ReleaseExecutionContext,
): Promise<ReleaseTargetOutcome> {
  const tagStatus = pushReleaseTag(cwd, target.tag, context.sha);

  const metadata = await context.createReleaseMetadata(target);
  const metadataStatus = metadata.status ?? "created";

  if (tagStatus === "exists" && metadataStatus === "created") {
    context.logger?.info(
      `Recovered drift for ${target.tag}: tag already existed and release metadata has now been created.`,
    );
  }

  if (!metadata.url) {
    throw new Error(
      `Release metadata for "${target.tag}" did not return a URL. Verify SCM API permissions and retry.`,
    );
  }

  return {
    tag: target.tag,
    tagStatus,
    metadataStatus,
    url: metadata.url,
  };
}

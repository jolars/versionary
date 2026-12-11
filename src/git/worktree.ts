import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function gitText(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

export function withTemporaryWorktree<T>(
  cwd: string,
  revision: string,
  use: (worktree: string) => T,
): T {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "versionary-"));
  const repo = gitText(cwd, "rev-parse", "--show-toplevel");
  const worktree = path.join(directory, path.basename(repo));
  const prefix = gitText(cwd, "rev-parse", "--show-prefix");
  try {
    gitText(cwd, "worktree", "add", "--detach", worktree, revision);
    try {
      return use(path.join(worktree, prefix));
    } finally {
      try {
        gitText(cwd, "worktree", "remove", "--force", worktree);
      } catch {
        fs.rmSync(worktree, { recursive: true, force: true });
        gitText(cwd, "worktree", "prune");
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Restore the inputs to release planning while retaining subsequent source
 * changes and commit history. Apply in first-parent order, newest first.
 */
export function undoReleaseChanges(cwd: string, commits: string[]): void {
  if (commits.length === 0) return;
  const remaining = new Set(commits);
  const history = gitText(cwd, "rev-list", "--first-parent", "HEAD").split(
    "\n",
  );
  for (const sha of history) {
    if (!remaining.delete(sha)) continue;
    const patch = execFileSync(
      "git",
      ["diff", "--binary", "--no-ext-diff", `${sha}^1`, sha],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
    );
    if (patch.length === 0) continue;
    try {
      execFileSync("git", ["apply", "--reverse", "--3way", "--index"], {
        cwd,
        input: patch,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      throw new Error(
        `Could not restore the release files changed by ${sha.slice(0, 7)}. Revert that release commit on a branch, resolve conflicts, and merge the restoration before running Versionary again.`,
        { cause: error },
      );
    }
  }
  if (remaining.size > 0) {
    throw new Error(
      `Cannot restore release commit(s) ${[...remaining].join(", ")} from this checkout. Fetch the full release branch history and retry.`,
    );
  }
}

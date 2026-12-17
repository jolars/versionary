import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gitText as git } from "../src/git/worktree.js";
import {
  preparePendingReleasePr,
  preparePendingSeparateReleasePrs,
  prepareReleasePr,
  prepareSeparateReleasePrs,
} from "../src/release/pr.js";
import { runReleaseDetailed } from "../src/release/release.js";
import { runCli, runCliWithEnv } from "./helpers/cli.js";

const { createReleaseMetadata } = vi.hoisted(() => ({
  createReleaseMetadata: vi.fn(async () => ({
    url: "https://example.test/release",
  })),
}));
vi.mock("../src/scm/client.js", () => ({
  getScmClient: () => ({ createReleaseMetadata }),
}));

const directories: string[] = [];
const pushEnv = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };

function write(cwd: string, file: string, content: string): void {
  const target = path.join(cwd, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
}

function commit(cwd: string, subject: string, body?: string): string {
  git(cwd, "add", ".");
  git(
    cwd,
    "commit",
    "--allow-empty",
    "-m",
    subject,
    ...(body ? ["-m", body] : []),
  );
  return git(cwd, "rev-parse", "HEAD");
}

function setup(config: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "versionary-stale-"));
  directories.push(root);
  const cwd = path.join(root, "work");
  const origin = path.join(root, "origin");
  git(root, "init", "--bare", origin);
  git(root, "init", "-b", "main", cwd);
  git(cwd, "config", "user.name", "Test User");
  git(cwd, "config", "user.email", "test@example.com");
  git(cwd, "remote", "add", "origin", origin);
  write(cwd, "versionary.jsonc", JSON.stringify({ version: 1, ...config }));
  write(cwd, "version.txt", "1.0.0\n");
  write(cwd, "CHANGELOG.md", "# Changelog\n\n## 1.0.0\n\nInitial release.\n");
  for (const pkg of Object.keys(config.packages ?? {})) {
    write(cwd, `${pkg}/version.txt`, "1.0.0\n");
  }
  commit(cwd, "chore: initialize");
  git(cwd, "tag", "v1.0.0");
  git(cwd, "push", "-u", "origin", "main", "--tags");
  return { cwd, origin };
}

function merge(cwd: string, branch: string, squash = false): string {
  if (squash) {
    git(cwd, "merge", "--squash", branch);
    return commit(cwd, "Merge release PR");
  }
  git(cwd, "merge", "--no-ff", branch, "-m", "Merge release PR");
  return git(cwd, "rev-parse", "HEAD");
}

afterEach(() => {
  createReleaseMetadata.mockClear();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("release PR freshness", () => {
  it("summarizes the proposed merge and comments on the merged PR after publishing", () => {
    const { cwd, origin } = setup();
    commit(cwd, "feat: first feature");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    commit(cwd, "docs: landed while reviewing the release");
    git(cwd, "checkout", "-b", "tested-merge");
    const tested = merge(cwd, release.branch);
    const summary = path.join(path.dirname(cwd), "summary.md");
    const comment = path.join(path.dirname(cwd), "comment.jsonl");

    runCliWithEnv(
      cwd,
      { GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary },
      "release",
      "--dry-run",
    );
    expect(fs.readFileSync(summary, "utf8")).toContain(
      "## Release plan checked",
    );
    expect(fs.readFileSync(summary, "utf8")).toContain(tested.slice(0, 7));
    expect(fs.readFileSync(summary, "utf8")).toContain("v1.1.0");
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
    expect(fs.existsSync(comment)).toBe(false);

    git(cwd, "checkout", "main");
    // Apply the single release commit the same way a rebase merge does.
    git(cwd, "cherry-pick", release.branch);
    const rebased = git(cwd, "rev-parse", "HEAD");
    const publishEnv = {
      ...pushEnv,
      TEST_MERGED_RELEASE_SHA: rebased,
      TEST_RELEASE_BRANCH: release.branch,
      TEST_RELEASE_COMMENT_FILE: comment,
    };
    runCliWithEnv(cwd, publishEnv, "run", "--json");
    const published = fs.readFileSync(comment, "utf8");
    expect(JSON.parse(published).body).toContain(
      "[`v1.1.0`](https://example.test/releases/v1.1.0)",
    );
    expect(git(origin, "rev-parse", "v1.1.0")).toBe(rebased);
    runCliWithEnv(cwd, publishEnv, "run", "--json");
    expect(fs.readFileSync(comment, "utf8")).toBe(published);
  });

  it.each([false, true])(
    "blocks a late fix with the same version and regenerates the release (squash=%s)",
    (squash) => {
      const { cwd, origin } = setup();
      write(cwd, "feature.txt", "new feature\n");
      commit(cwd, "feat: add a feature");
      const release = prepareReleasePr(cwd);
      git(cwd, "checkout", "main");
      write(cwd, "fix.txt", "late fix\n");
      commit(cwd, "fix: include the late fix");
      const stale = merge(cwd, release.branch, squash);
      git(cwd, "push", "origin", "main");

      const summary = path.join(path.dirname(cwd), "summary.md");
      const comment = path.join(path.dirname(cwd), "comment.jsonl");
      expect(() =>
        runCliWithEnv(
          cwd,
          { GITHUB_EVENT_NAME: "pull_request", GITHUB_STEP_SUMMARY: summary },
          "release",
          "--dry-run",
        ),
      ).toThrow(/include the late fix/);
      const checkSummary = fs.readFileSync(summary, "utf8");
      expect(checkSummary).toContain("## Release plan is stale");
      expect(checkSummary).toContain("Release notes changed in CHANGELOG.md.");
      expect(checkSummary).toContain("include the late fix");
      expect(checkSummary).toContain("refresh the release PR");
      git(cwd, "tag", "ci-snapshot", stale);
      const prepared = git(cwd, "rev-parse", release.branch);
      expect(
        JSON.parse(runCli(cwd, "run", "--json", "--dry-run")),
      ).toMatchObject({
        action: "pr-dry-run",
        message: expect.stringContaining("would prepare corrective release PR"),
        releaseCreated: false,
        tagNames: [],
        reviewRequests: [{ status: "dry-run", targets: [{ tag: "v1.1.0" }] }],
      });
      expect(git(cwd, "rev-parse", "HEAD")).toBe(stale);
      expect(git(cwd, "rev-parse", release.branch)).toBe(prepared);
      expect(git(origin, "branch", "--list", release.branch)).toBe("");
      expect(git(cwd, "status", "--short")).toBe("");
      expect(
        JSON.parse(
          runCliWithEnv(
            cwd,
            {
              ...pushEnv,
              TEST_MERGED_RELEASE_SHA: stale,
              TEST_RELEASE_BRANCH: release.branch,
              TEST_RELEASE_COMMENT_FILE: comment,
            },
            "run",
            "--json",
          ),
        ),
      ).toMatchObject({
        action: "pr-prepared",
        message: expect.stringContaining("Prepared corrective release PR"),
        releaseCreated: false,
        tagNames: [],
        branch: release.branch,
        reviewUrl: "https://example.test/pull/1",
        reviewRequests: [{ status: "recovered", targets: [{ tag: "v1.1.0" }] }],
      });
      expect(JSON.parse(fs.readFileSync(comment, "utf8")).body).toContain(
        "[corrective release PR](https://example.test/pull/1)",
      );
      expect(git(cwd, "rev-parse", "HEAD")).toBe(stale);
      expect(git(origin, "tag", "--list")).toBe("v1.0.0");
      expect(git(origin, "rev-parse", release.branch)).toBe(
        git(cwd, "rev-parse", release.branch),
      );
      const notes = git(cwd, "show", `${release.branch}:CHANGELOG.md`);
      expect(notes).toContain("add a feature");
      expect(notes).toContain("include the late fix");
      expect(notes).toContain("Initial release.");
      expect(notes.match(/\(1\.1\.0\)|^## 1\.1\.0/gm)).toHaveLength(1);

      write(cwd, "docs.txt", "Late docs.\n");
      commit(cwd, "docs: explain the change");
      const corrected = merge(cwd, release.branch, squash);
      expect(JSON.parse(runCli(cwd, "run", "--json"))).toMatchObject({
        action: "release-published",
        tagNames: ["v1.1.0"],
      });
      expect(git(origin, "rev-parse", "v1.1.0")).toBe(corrected);
      expect(git(cwd, "show", "v1.1.0:fix.txt")).toBe("late fix");
    },
    15_000,
  );

  it("leaves corrective PR preparation to the current push after main advances", () => {
    const { cwd, origin } = setup();
    commit(cwd, "feat: first feature");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    commit(cwd, "fix: landed before merge");
    const stale = merge(cwd, release.branch);
    commit(cwd, "feat: landed after merge");
    git(cwd, "push", "origin", "main");
    git(cwd, "checkout", "--detach", stale);

    expect(
      JSON.parse(runCliWithEnv(cwd, pushEnv, "run", "--json")),
    ).toMatchObject({
      action: "release-skipped",
      releaseCreated: false,
      tagNames: [],
    });
    expect(git(origin, "branch", "--list", release.branch)).toBe("");
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
    git(cwd, "checkout", "main");
    expect(runCliWithEnv(cwd, pushEnv, "run")).toContain(
      "Prepared corrective release PR",
    );
    expect(git(origin, "show", `${release.branch}:CHANGELOG.md`)).toContain(
      "landed after merge",
    );
  });

  it("restores the published state when a late revert cancels the release", () => {
    const { cwd, origin } = setup();
    write(cwd, "feature.txt", "new feature\n");
    const feature = commit(cwd, "feat: add a feature");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    git(cwd, "revert", "--no-commit", feature);
    commit(
      cwd,
      'revert: "feat: add a feature"',
      `This reverts commit ${feature}.`,
    );
    merge(cwd, release.branch);

    expect(() => runCli(cwd, "release")).toThrow(
      /no remaining releasable changes/,
    );
    expect(runCli(cwd, "pr")).toContain("Prepared corrective release PR");
    merge(cwd, release.branch);
    expect(fs.readFileSync(path.join(cwd, "version.txt"), "utf8")).toBe(
      "1.0.0\n",
    );
    expect(fs.existsSync(path.join(cwd, ".versionary-manifest.json"))).toBe(
      false,
    );
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
  });

  it("checks external handoffs before they become ready", () => {
    const { cwd } = setup({ "release-mode": "external" });
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    commit(cwd, "feat: landed before merge");
    merge(cwd, release.branch);
    expect(JSON.parse(runCli(cwd, "run", "--json"))).toMatchObject({
      action: "pr-prepared",
      releaseCreated: false,
      tagNames: [],
      reviewRequests: [{ status: "recovered", targets: [{ tag: "v1.1.0" }] }],
    });
    const corrected = merge(cwd, release.branch);
    expect(JSON.parse(runCli(cwd, "run", "--json"))).toMatchObject({
      action: "release-ready",
      releaseTargets: [{ tag: "v1.1.0", sha: corrected }],
    });
  });

  it("pins independently merged package releases to their own merges", () => {
    const { cwd, origin } = setup({
      "separate-release-prs": true,
      packages: {
        a: { "release-type": "simple" },
        b: { "release-type": "simple" },
      },
    });
    write(cwd, "a/feature.txt", "a\n");
    commit(cwd, "feat: improve a");
    const [a] = prepareSeparateReleasePrs(cwd);
    write(cwd, "b/feature.txt", "b\n");
    commit(cwd, "feat: improve b");
    const b = prepareSeparateReleasePrs(cwd).find((candidate) =>
      candidate.packagePaths.includes("b"),
    );
    if (!b) throw new Error("Missing release PR for b");
    const aMerge = merge(cwd, a.branch);
    const bMerge = merge(cwd, b.branch);
    expect(JSON.parse(runCli(cwd, "run", "--json")).tagNames).toEqual([
      "a-v1.1.0",
      "b-v1.1.0",
    ]);
    expect(git(origin, "rev-parse", "a-v1.1.0")).toBe(aMerge);
    expect(git(origin, "rev-parse", "b-v1.1.0")).toBe(bMerge);
    expect(git(cwd, "show", "a-v1.1.0:b/version.txt")).toBe("1.0.0");
  });

  it("blocks changed artifact rules even when the version and notes match", () => {
    const config = {
      packages: {
        ".": {
          "extra-files": [
            {
              type: "regex",
              path: "artifact.txt",
              pattern: "1\\.0\\.0",
              replacement: "{{version}}",
            },
          ],
        },
      },
    };
    const { cwd, origin } = setup(config);
    write(cwd, "artifact.txt", "Version: 1.0.0\n");
    commit(cwd, "fix: a release change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    config.packages["."]["extra-files"][0].replacement = "v{{version}}";
    write(cwd, "versionary.jsonc", JSON.stringify({ version: 1, ...config }));
    commit(cwd, "chore: change the artifact rule");
    merge(cwd, release.branch);
    expect(() => runCli(cwd, "release")).toThrow(
      /version or artifact rules changed/i,
    );
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
  });

  it("catches an artifact update dropped by merge conflict resolution", () => {
    const { cwd, origin } = setup({
      packages: {
        ".": {
          "extra-files": [
            {
              type: "regex",
              path: "artifact.txt",
              pattern: "1\\.0\\.0",
              replacement: "{{version}}",
            },
          ],
        },
      },
    });
    write(cwd, "artifact.txt", "Version: 1.0.0\n");
    commit(cwd, "fix: a release change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    write(cwd, "artifact.txt", "Release version: 1.0.0\n");
    commit(cwd, "chore: tweak the artifact label");
    git(
      cwd,
      "merge",
      "--no-ff",
      "-X",
      "ours",
      release.branch,
      "-m",
      "Merge release PR",
    );

    expect(() => runCli(cwd, "release", "--dry-run")).toThrow(
      /Generated release files differ in artifact\.txt/,
    );
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
    expect(runCli(cwd, "pr")).toContain("Prepared corrective release PR");
    const corrected = merge(cwd, release.branch);
    expect(git(cwd, "show", `${corrected}:artifact.txt`)).toBe(
      "Release version: 1.0.1",
    );
    expect(JSON.parse(runCli(cwd, "run", "--json")).tagNames).toEqual([
      "v1.0.1",
    ]);
  }, 10_000);

  it("checks a secondary version file even when the merge dropped its update", () => {
    const { cwd } = setup({ "release-type": ["simple", "cmake"] });
    write(cwd, "CMakeLists.txt", "project(Demo VERSION 1.0.0)\n");
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    write(cwd, "CMakeLists.txt", "project(Demo VERSION 1.0.0 LANGUAGES C)\n");
    commit(cwd, "chore: specify the C language");
    git(
      cwd,
      "merge",
      "--no-ff",
      "-X",
      "ours",
      release.branch,
      "-m",
      "Merge release PR",
    );
    expect(() => runCli(cwd, "release", "--dry-run")).toThrow(
      /Generated release files differ in CMakeLists\.txt/,
    );
  });

  it("checks a lockfile added while the release PR was open", () => {
    const { cwd } = setup({ "release-type": "node" });
    write(cwd, "package.json", '{"name":"demo","version":"1.0.0"}\n');
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    write(cwd, "package-lock.json", '{"name":"demo","version":"1.0.0"}\n');
    commit(cwd, "chore: add the npm lockfile");
    merge(cwd, release.branch);
    expect(() => runCli(cwd, "release", "--dry-run")).toThrow(
      /Generated release files differ in package-lock\.json/,
    );
  });

  it("blocks publishing if merge conflict resolution drops the release notes", () => {
    const { cwd, origin } = setup();
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    write(
      cwd,
      "CHANGELOG.md",
      "# Changelog\n\n## 1.0.0\n\nInitial stable release.\n",
    );
    commit(cwd, "docs: clarify the previous release");
    git(cwd, "merge", "--no-commit", "--no-ff", "-X", "ours", release.branch);
    git(cwd, "checkout", "HEAD", "--", "CHANGELOG.md");
    commit(cwd, "Merge release PR");
    expect(() => runCli(cwd, "release", "--dry-run")).toThrow(
      /Generated release notes are missing or incomplete in CHANGELOG\.md/,
    );
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
  });

  it("validates a pending PR if trunk switches to direct mode", () => {
    const { cwd, origin } = setup();
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    write(cwd, "versionary.jsonc", '{"version":1,"review-mode":"direct"}\n');
    commit(cwd, "feat: change the release workflow");
    merge(cwd, release.branch);
    expect(() => runCli(cwd, "run", "--dry-run")).toThrow(
      /current plan calls for v1\.1\.0/i,
    );
    expect(git(origin, "tag", "--list")).toBe("v1.0.0");
  });

  it("checks a synthetic merge of an empty recovery PR in CI", () => {
    const { cwd } = setup();
    commit(cwd, "fix: first change");
    const release = prepareReleasePr(cwd);
    git(cwd, "checkout", "main");
    merge(cwd, release.branch);
    const recovery = preparePendingReleasePr(cwd);
    git(cwd, "checkout", "main");
    commit(cwd, "feat: new capability");
    merge(cwd, recovery.branch);
    expect(() => runCli(cwd, "release", "--dry-run")).toThrow(
      /current plan calls for v1\.1\.0/i,
    );
  });

  it("moves only the cohort named by the merged recovery PR", () => {
    const { cwd, origin } = setup({
      "separate-release-prs": true,
      packages: {
        a: { "release-type": "simple" },
        b: { "release-type": "simple" },
      },
    });
    for (const pkg of ["a", "b"]) {
      write(cwd, `${pkg}/feature.txt`, "new feature\n");
      commit(cwd, `feat: improve ${pkg}`);
    }
    const [a, b] = prepareSeparateReleasePrs(cwd);
    const aMerge = merge(cwd, a.branch);
    merge(cwd, b.branch);
    const recovery = preparePendingSeparateReleasePrs(cwd).find(
      (candidate) => candidate.branch === b.branch,
    );
    if (!recovery) throw new Error("Missing recovery PR for b");
    write(cwd, "a/fix.txt", "late fix for a\n");
    commit(cwd, "fix: change a after its merge");
    const recovered = merge(cwd, recovery.branch);
    expect(JSON.parse(runCli(cwd, "run", "--json")).tagNames).toEqual([
      "a-v1.1.0",
      "b-v1.1.0",
    ]);
    expect(git(origin, "rev-parse", "a-v1.1.0")).toBe(aMerge);
    expect(git(origin, "rev-parse", "b-v1.1.0")).toBe(recovered);
  });

  it("reads each cohort's notes using the config from its tagged commit", async () => {
    const packages = {
      a: { "release-type": "simple" },
      b: { "release-type": "simple" },
    };
    const config = { version: 1, "separate-release-prs": true, packages };
    const { cwd } = setup(config);
    for (const pkg of ["a", "b"]) {
      write(cwd, `${pkg}/feature.txt`, "new feature\n");
      commit(cwd, `feat: improve ${pkg}`);
    }
    const [a, b] = prepareSeparateReleasePrs(cwd);
    merge(cwd, a.branch);
    git(cwd, "mv", "a/CHANGELOG.md", "a/NEWS.md");
    write(
      cwd,
      "versionary.jsonc",
      JSON.stringify({
        ...config,
        packages: {
          ...packages,
          a: { ...packages.a, "changelog-file": "NEWS.md" },
        },
      }),
    );
    commit(cwd, "chore: rename the changelog for a");
    merge(cwd, b.branch);
    expect(await runReleaseDetailed(cwd)).toMatchObject({
      action: "release-published",
    });
    expect(createReleaseMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        tag: "a-v1.1.0",
        notes: expect.stringContaining("improve a"),
      }),
      expect.anything(),
    );
  });
});

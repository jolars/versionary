import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScmReleaseMetadataInput } from "../src/scm/types.js";

const { createReleaseMetadata } = vi.hoisted(() => ({
  createReleaseMetadata: vi.fn(async (input: ScmReleaseMetadataInput) => ({
    url: `https://example.test/releases/${input.tag}`,
    status: "created" as const,
  })),
}));

vi.mock("../src/scm/client.js", () => ({
  getScmClient: () => ({ provider: "github", createReleaseMetadata }),
}));

import { runDirectRelease } from "../src/release/direct.js";
import { prepareReleasePr } from "../src/release/pr.js";
import { runReleaseDetailed } from "../src/release/release.js";

const directories: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function write(cwd: string, file: string, content: string): void {
  const target = path.join(cwd, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function setupRepo(
  mode: "pr" | "direct",
  latest: boolean | undefined,
  rootLatest: boolean | undefined,
  childLatest: boolean | undefined,
  includeCommitAuthors?: boolean,
): string {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "versionary-latest-"),
  );
  directories.push(directory);
  const origin = path.join(directory, "origin");
  const cwd = path.join(directory, "work");
  fs.mkdirSync(origin);
  fs.mkdirSync(cwd);
  git(origin, "init", "--bare");
  git(cwd, "init", "-b", "main");
  git(cwd, "config", "user.name", "Test User");
  git(cwd, "config", "user.email", "test@example.com");
  git(cwd, "remote", "add", "origin", origin);
  write(
    cwd,
    "versionary.jsonc",
    JSON.stringify({
      version: 1,
      "release-type": "node",
      "review-mode": mode,
      "monorepo-mode": "independent",
      "release-latest": latest,
      "include-commit-authors": includeCommitAuthors,
      packages: {
        ".": { "release-latest": rootLatest },
        "packages/child": { "release-latest": childLatest },
      },
    }),
  );
  for (const [packagePath, name] of [
    [".", "root"],
    ["packages/child", "child"],
  ]) {
    write(
      cwd,
      `${packagePath}/package.json`,
      JSON.stringify({ name, version: "1.0.0" }),
    );
  }
  git(cwd, "add", ".");
  git(
    cwd,
    "commit",
    "-m",
    "chore: initialize",
    "-m",
    "Co-authored-by: Ada Alias <old@example.test>",
  );
  git(cwd, "tag", "v1.0.0");
  git(cwd, "tag", "child-v1.0.0");
  write(cwd, "index.js", "export const fixed = true;\n");
  write(cwd, "packages/child/index.js", "export const fixed = true;\n");
  git(cwd, "add", ".");
  git(cwd, "commit", "-m", "fix: repair both packages");
  git(cwd, "push", "origin", "main", "--tags");
  return cwd;
}

beforeEach(() => {
  vi.stubEnv("VERSIONARY_BASE_BRANCH", "main");
  vi.stubEnv("GITHUB_REF", "refs/heads/main");
});

afterEach(() => {
  createReleaseMetadata.mockClear();
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe.each(["pr", "direct"] as const)(
  "Latest policy in %s releases",
  (mode) => {
    it.each([
      {
        name: "existing defaults",
        latest: undefined,
        root: undefined,
        child: undefined,
        expected: ["true", "false"],
      },
      {
        name: "inherited false",
        latest: false,
        root: undefined,
        child: undefined,
        expected: ["false", "false"],
      },
      {
        name: "inherited true",
        latest: true,
        root: undefined,
        child: undefined,
        expected: ["true", "true"],
      },
      {
        name: "root false overrides true",
        latest: true,
        root: false,
        child: undefined,
        expected: ["false", "true"],
      },
      {
        name: "root true overrides false",
        latest: false,
        root: true,
        child: undefined,
        expected: ["true", "false"],
      },
      {
        name: "child false overrides true",
        latest: true,
        root: undefined,
        child: false,
        expected: ["true", "false"],
      },
      {
        name: "child true overrides false",
        latest: false,
        root: undefined,
        child: true,
        expected: ["false", "true"],
      },
    ])("publishes with $name", async ({ latest, root, child, expected }) => {
      const cwd = setupRepo(mode, latest, root, child, false);
      if (mode === "pr") {
        const prepared = prepareReleasePr(cwd);
        git(cwd, "checkout", "main");
        git(cwd, "merge", "--ff-only", prepared.branch);
        git(cwd, "push", "origin", "main");
      }

      const result = await (mode === "pr"
        ? runReleaseDetailed(cwd)
        : runDirectRelease(cwd));

      expect(result.action).toBe("release-published");
      expect(createReleaseMetadata).toHaveBeenCalledTimes(2);
      expect(
        createReleaseMetadata.mock.calls.every(
          ([input]) => !input.contributors,
        ),
      ).toBe(true);
      for (const [index, tag] of ["v1.0.1", "child-v1.0.1"].entries()) {
        expect(createReleaseMetadata).toHaveBeenCalledWith(
          expect.objectContaining({
            tag,
            makeLatest: expected[index],
            notes: expect.not.stringContaining("## Contributors"),
          }),
          expect.objectContaining({ cwd }),
        );
      }
    });

    it.each([undefined, true])(
      "credits contributors with include-commit-authors set to %s",
      async (includeAuthors) => {
        const cwd = setupRepo(
          mode,
          undefined,
          undefined,
          undefined,
          includeAuthors,
        );
        write(
          cwd,
          ".mailmap",
          "Alice Example <alice@example.test> <alias@example.test>\nAda Example <ada@example.test> <old@example.test>\n",
        );
        write(cwd, "README.md", "Project documentation\n");
        git(cwd, "add", ".mailmap", "README.md");
        git(
          cwd,
          "commit",
          "--author=Alice Alias <alias@example.test>",
          "-m",
          "docs: describe the project",
          "-m",
          "Co-authored-by: Ada Example <ada@example.test>\nCo-authored-by: Dependabot[bot] <100+dependabot[bot]@users.noreply.github.com>",
        );
        git(cwd, "push", "origin", "main");
        if (mode === "pr") {
          const prepared = prepareReleasePr(cwd);
          git(cwd, "checkout", "main");
          git(cwd, "merge", "--no-ff", prepared.branch);
          git(cwd, "push", "origin", "main");
        }

        const publish = () =>
          mode === "direct" ? runDirectRelease(cwd) : runReleaseDetailed(cwd);
        expect((await publish()).action).toBe("release-published");
        const credits = [
          [
            "v1.0.1",
            "CHANGELOG.md",
            includeAuthors
              ? ["Ada Example", "Alice Example", "Test User"]
              : ["Alice Example"],
          ],
          [
            "child-v1.0.1",
            "packages/child/CHANGELOG.md",
            includeAuthors ? ["Test User"] : [],
          ],
        ] as const;
        for (const [tag, changelog, names] of credits) {
          const release = createReleaseMetadata.mock.calls.find(
            ([input]) => input.tag === tag,
          )?.[0];
          expect(
            release?.contributors?.authors.map(({ name }) => name).sort() ?? [],
          ).toEqual(names);
          if (!names.length) expect(release?.contributors).toBeUndefined();
          else expect(release?.contributors?.newOnly).toBe(!includeAuthors);
          expect(
            fs.readFileSync(path.join(cwd, changelog), "utf8"),
          ).not.toContain("## Contributors");
        }
      },
    );
  },
);

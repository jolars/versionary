# Monorepos

Versionary can version multiple packages in a single repository. You opt in with
`monorepo-mode` and a `packages` map keyed by package path (use `"."` for the
repository root).

```jsonc
{
  "version": 1,
  "release-type": "rust",
  "monorepo-mode": "independent",
  "packages": {
    ".": { "exclude-paths": ["editors"] },
    "crates/parser": {},
    "editors/code": {
      "release-type": "node",
      "package-name": "my-editor-extension",
      "follows": ["."]
    }
  }
}
```

Each package inherits the top-level config and can override most keys. See
[Configuration → packages](/reference/configuration#packages) for the full list
of per-package keys.

## Independent vs. fixed

- **`independent`** — each package gets its own version, computed from the
  commits that touch it. This is the common monorepo layout.
- **`fixed`** — all configured packages share a single version, computed from
  one combined bump across them.

## Separate release PRs {#separate-release-prs}

Independent monorepos can keep each package release independently mergeable:

```jsonc
{
  "version": 1,
  "monorepo-mode": "independent",
  "separate-release-prs": true,
  "packages": {
    "packages/api": { "release-type": "node" },
    "packages/cli": { "release-type": "node" }
  }
}
```

Each releasable package normally gets its own deterministic branch derived from
the configured `release-branch`, such as
`versionary/release-api-0123456789ab`. The names are siblings of
`release-branch` rather than children of it, so a repository migrating from the
combined release PR can keep its existing `versionary/release` branch; that
leftover PR is closed as stale on the first separate run. Versionary writes
package state to separate files under `<baseline-file>.d`, so merging one
release PR does not claim or publish another package's pending version.

Versionary combines packages into one atomic **cohort** when separating them
would produce invalid or conflicting changes. This happens when packages are
connected by `follows` or strategy dependency propagation, or when their
generated changes touch the same file—for example, a shared lockfile. Cohort
membership is computed to a fixed point, so indirect overlaps are grouped too.
When such a cohort is released, the GitHub Action's `release_targets` output
provides its targets in dependency-first order for an external registry
publisher. Versionary itself does not publish registry artifacts.

After one package PR merges, the same `versionary run` publishes its untagged
targets and rebases the remaining package PRs onto the new trunk state. Stale
cohort PRs are closed. If several package PRs merge before the workflow runs,
all fully untagged cohorts present in the merged state are published together.
Each cohort is checked and tagged at its own merge commit.
Build and publish each package from its release tag.

`separate-release-prs` requires a non-empty `packages` map and cannot be used
with fixed monorepo mode or `review-mode: "direct"`.

To avoid repeating expensive checks for every package PR, use the
[selective CI recipe](/guide/github-actions#skipping-checks-on-release-prs).
Set `release-pr-checks: "skip"` and wire check jobs to the Action's
`run_checks` output. Versionary recognizes release branches and keeps checks
and publication running after merging.

## Per-package strategies

A package may use a different [strategy](/reference/strategies) than the root.
In the example above, the repository is a Rust workspace, but `editors/code` is
a Node package. Set `release-type` on the package to override.

## Tag naming

For independent monorepo targets, tags are derived as:

- root package (`"."`): `v<version>` (e.g. `v1.2.3`)
- non-root package: `<release-name>-v<version>` (e.g. `parser-v0.4.0`)

The `<release-name>` is resolved with this precedence:

1. `packages.<path>.package-name` (explicit override)
2. the strategy-native package name from the version file:
   - Node: `package.json` `name`
   - Rust: `Cargo.toml` `[package].name`
   - R: `DESCRIPTION` `Package:`
3. the package path, as a fallback

If two packages resolve to the same `<release-name>` and version, the run fails
fast with a duplicate-tag error and suggests setting unique `package-name`
values.

## Dependency follows {#follows}

`follows` declares an **asymmetric** version link from one package to one or
more source packages. When any source bumps, the follower releases too, with:

```
follower bump = max(own bump, max(source bumps))
```

The follower's changelog gains a **Dependencies** section listing the followed
sources. Use it when one package bundles another's artifact—for example, an
editor extension that ships the CLI binary built from the root crate:

```jsonc
{
  "version": 1,
  "release-type": "rust",
  "monorepo-mode": "independent",
  "packages": {
    ".": { "exclude-paths": ["editors"] },
    "editors/code": {
      "release-type": "node",
      "package-name": "my-editor-extension",
      "follows": ["."]
    }
  }
}
```

Notes and constraints:

- `follows` is **non-transitive**: if A follows B and B follows C, A does *not*
  follow C automatically.
- Self-references, unknown source paths, and cycles are configuration errors.
- `follows` cannot be combined with `monorepo-mode: "fixed"` (fixed mode already
  pins everything together).

## Published dependency freshness {#stale-dependencies}

For strategies where packages record a version requirement on their siblings
(currently Rust), Versionary enforces one invariant when it plans a release: **a
package that is being published never points at a stale published copy of a
sibling.**

Two rules produce that guarantee, applied together until they settle:

- **Dependency propagation.** If package A bumps and package B records a version
  requirement on A, B's requirement is rewritten, so B gets at least a patch
  bump. The rewrite would otherwise ship without a version to publish it under.
- **Stale dependencies.** If package A changed since its own last release but
  produced no bump, and some publishable package being released depends on
  A—directly or through intermediates—A gets at least a patch bump, recorded as
  `stale-dependency`.

The second rule deliberately ignores commit type. A commit like
`refactor: upgrade rowan to 0.17.0` maps to no release type, but it can still
change what A's *published* manifest would say. If a dependent then ships
against the old published copy, the registry ends up holding a dependency graph
that cannot build, even though the workspace builds fine—in-repo builds resolve
through `path`, so the recorded `version` requirement is never exercised until
someone installs from the registry.

Because the trigger is "A changed at all", a documentation- or test-only commit
in A is enough to force a release when a dependent goes out. Use
[`exclude-paths`](#path-scoped-commit-filtering) on A to narrow what counts as a
change.

Packages that never reach a registry are exempt, both as the stale package and
as the dependent that would trigger the rule: Cargo crates with
`publish = false` (or an empty registry list, including via
`publish.workspace = true`), and npm packages with `"private": true`.

A release forced this way often has no release-worthy commits to describe. Its
changelog entry falls back to an **Other changes** section listing the commits
that are shipping, so the version is never published under a bare heading.

Set `"rust-dependency-updates": "path-only"` when clients adopt registry versions
after publication. Both rules then use versioned dependencies whose Cargo
`path` points to a sibling crate.

## Path-scoped commit filtering

`exclude-paths` drops commits that **only** touch the listed paths from a
package's bump and changelog. Paths are relative to the package.

- A top-level `exclude-paths` applies to every package (and to a single-package
  repository).
- A package's effective excludes are the **union** of the top-level list and its
  own list.

This is how a root package avoids reacting to commits that only touch a
subpackage's directory (see `"."` excluding `editors` above).

## Per-package version policy

`allow-stable-major` can be set per package to override the top-level
[pre-1.0 policy](./versioning#pre-1-0-policy) for that package's own bump. A
local setting overrides the inherited policy. The deprecated
`bump-minor-pre-major` key remains available as an input alias for
compatibility.

In `fixed` mode, the single shared version is governed only by the top-level
pre-1.0 policy; package-level settings do not change the shared version.

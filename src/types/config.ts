export type ConfigFileFormat = "jsonc" | "json" | "toml" | "js";
export type VersionaryChangelogFormat = "markdown-changelog" | "r-news";
export type ReleaseReferenceCommentsMode = "off" | "best-effort" | "strict";
export type RustDependencyUpdates = "by-name" | "path-only";

export type VersionaryCommitOverride = (
  | { skip: true; message?: never }
  | { message: string; skip?: never }
) & { reason?: string };

export interface VersionaryArtifactRule {
  type: "json" | "toml" | "yaml" | "nix" | "regex";
  path: string;
  "field-path"?: string;
  pattern?: string;
  replacement?: string;
  "expected-matches"?: number;
}

export interface VersionaryPackage {
  "release-mode"?: "versionary" | "external";
  "release-type"?: string | string[];
  "package-name"?: string;
  "changelog-file"?: string;
  "changelog-format"?: VersionaryChangelogFormat;
  "release-draft"?: boolean;
  "release-latest"?: boolean;
  "platform-release"?: boolean;
  /** @deprecated Use `allow-stable-major` with the inverse value. */
  "bump-minor-pre-major"?: boolean;
  "allow-stable-major"?: boolean;
  "exclude-paths"?: string[];
  "extra-files"?: VersionaryArtifactRule[];
  follows?: string[];
}

export interface VersionaryConfig {
  version: 1;
  "review-mode"?: "direct" | "pr";
  "release-mode"?: "versionary" | "external";
  "release-pr-checks"?: "run" | "skip";
  "version-file"?: string;
  "changelog-file"?: string;
  "changelog-format"?: VersionaryChangelogFormat;
  "release-draft"?: boolean;
  "release-latest"?: boolean;
  "platform-release"?: boolean;
  "release-reference-comments"?: ReleaseReferenceCommentsMode;
  "release-branch"?: string;
  "separate-release-prs"?: boolean;
  "baseline-file"?: string;
  "bootstrap-sha"?: string;
  "monorepo-mode"?: "independent" | "fixed";
  "rust-dependency-updates"?: RustDependencyUpdates;
  /** @deprecated Use `allow-stable-major` with the inverse value. */
  "bump-minor-pre-major"?: boolean;
  "allow-stable-major"?: boolean;
  "include-commit-authors"?: boolean | "new";
  "exclude-paths"?: string[];
  "commit-overrides"?: Record<string, VersionaryCommitOverride>;
  "release-type"?: string | string[];
  packages?: Record<string, VersionaryPackage>;
}

export interface LoadedConfig {
  path: string;
  format: ConfigFileFormat;
  config: VersionaryConfig;
}

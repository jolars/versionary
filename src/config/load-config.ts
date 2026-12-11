import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { parseCommitOverrideMessage } from "../git/commit-overrides.js";
import { gitText } from "../git/worktree.js";
import {
  listKnownReleaseTypes,
  resolveVersionStrategy,
} from "../strategy/resolve.js";
import type {
  ConfigFileFormat,
  LoadedConfig,
  VersionaryConfig,
} from "../types/config.js";
import { type ConfigSchema, configSchema } from "./schema.js";

const SUPPORTED_FILES: Array<{ file: string; format: ConfigFileFormat }> = [
  { file: "versionary.jsonc", format: "jsonc" },
  { file: "versionary.json", format: "json" },
];

const warnedDeprecatedConfigPaths = new Set<string>();

function parseConfig(raw: string, format: ConfigFileFormat): unknown {
  if (format === "json" || format === "jsonc") {
    return parseJsonc(raw);
  }

  throw new Error(
    "Unsupported config format. Use versionary.jsonc or versionary.json.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeConfig(config: ConfigSchema): {
  config: VersionaryConfig;
  usedDeprecatedPreMajorKey: boolean;
} {
  const {
    "bump-minor-pre-major": rootBumpMinorPreMajor,
    packages,
    ...rootConfig
  } = config;
  let usedDeprecatedPreMajorKey = rootBumpMinorPreMajor !== undefined;
  const normalizedPackages = packages
    ? Object.fromEntries(
        Object.entries(packages).map(([packagePath, packageConfig]) => {
          const {
            "bump-minor-pre-major": packageBumpMinorPreMajor,
            ...canonicalPackageConfig
          } = packageConfig;
          usedDeprecatedPreMajorKey ||= packageBumpMinorPreMajor !== undefined;
          return [
            packagePath,
            {
              ...canonicalPackageConfig,
              ...(packageBumpMinorPreMajor === undefined
                ? {}
                : { "allow-stable-major": !packageBumpMinorPreMajor }),
            },
          ];
        }),
      )
    : undefined;

  return {
    config: {
      ...rootConfig,
      ...(rootBumpMinorPreMajor === undefined
        ? {}
        : { "allow-stable-major": !rootBumpMinorPreMajor }),
      ...(normalizedPackages ? { packages: normalizedPackages } : {}),
    },
    usedDeprecatedPreMajorKey,
  };
}

function warnForDeprecatedConfig(path: string): void {
  // Release commands can load the same configuration in several stages.
  if (warnedDeprecatedConfigPaths.has(path)) {
    return;
  }
  warnedDeprecatedConfigPaths.add(path);
  console.warn(
    'Warning: "bump-minor-pre-major" is deprecated; use "allow-stable-major" with the inverse value instead.',
  );
}

function validateReleaseTypes(config: VersionaryConfig): void {
  try {
    resolveVersionStrategy(config);
  } catch (error) {
    if (error instanceof Error) {
      throw error;
    }
    const known = listKnownReleaseTypes().join(", ");
    throw new Error(
      `Unsupported release-type. Supported release types: ${known}.`,
    );
  }

  for (const [packagePath, packageConfig] of Object.entries(
    config.packages ?? {},
  )) {
    const packageReleaseType = packageConfig["release-type"];
    if (!packageReleaseType) {
      continue;
    }
    try {
      resolveVersionStrategy({ ...config, "release-type": packageReleaseType });
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(`${error.message} (in packages["${packagePath}"])`);
      }
      const known = listKnownReleaseTypes().join(", ");
      throw new Error(
        `Unsupported release-type in packages["${packagePath}"]. Supported release types: ${known}.`,
      );
    }
  }
}

export function findConfigFile(
  cwd: string,
): { path: string; format: ConfigFileFormat } | null {
  for (const candidate of SUPPORTED_FILES) {
    const candidatePath = path.join(cwd, candidate.file);
    if (fs.existsSync(candidatePath)) {
      return { path: candidatePath, format: candidate.format };
    }
  }

  return null;
}

export function loadConfig(
  cwd = process.cwd(),
  revision?: string,
): LoadedConfig {
  const committed = revision
    ? SUPPORTED_FILES.flatMap(({ file, format }) => {
        try {
          return [
            {
              path: path.join(cwd, file),
              format,
              raw: gitText(cwd, "show", `${revision}:./${file}`),
            },
          ];
        } catch {
          return [];
        }
      })[0]
    : undefined;
  const found = revision ? committed : findConfigFile(cwd);
  if (!found) {
    throw new Error(
      "No Versionary config found. Create versionary.jsonc (preferred) or versionary.json.",
    );
  }

  const raw = committed?.raw ?? fs.readFileSync(found.path, "utf8");
  const parsed = parseConfig(raw, found.format);
  if (!isRecord(parsed)) {
    throw new Error("Invalid config: expected an object at the root.");
  }
  if (Object.hasOwn(parsed, "plugins")) {
    throw new Error(
      'The "plugins" config key is no longer supported. Versionary uses built-in integrations only.',
    );
  }
  const validated = configSchema.parse(parsed);
  const normalized = normalizeConfig(validated);
  if (normalized.usedDeprecatedPreMajorKey) {
    warnForDeprecatedConfig(found.path);
  }
  validateReleaseTypes(normalized.config);
  for (const [hash, override] of Object.entries(
    normalized.config["commit-overrides"] ?? {},
  )) {
    if (override.message !== undefined) {
      try {
        parseCommitOverrideMessage(override.message);
      } catch (error) {
        throw new Error(
          `Invalid commit-overrides["${hash}"]: ${(error as Error).message}`,
        );
      }
    }
  }

  return {
    path: found.path,
    format: found.format,
    config: normalized.config,
  };
}

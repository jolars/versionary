import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parse as parseToml, type TomlTable } from "smol-toml";
import type {
  RustDependencyUpdates,
  VersionaryConfig,
} from "../types/config.js";
import type {
  StrategyPackagePlanContext,
  StrategyVersionWriteContext,
  VersionStrategy,
} from "./types.js";

interface ParsedCargoManifest {
  packageTable: Record<string, unknown> | null;
  workspaceTable: Record<string, unknown> | null;
}

const ROOT_DEPENDENCY_SECTIONS = new Set([
  "dependencies",
  "dev-dependencies",
  "build-dependencies",
]);

function normalizeSlashPath(input: string): string {
  return input.replaceAll("\\", "/");
}

function hasGlobPattern(pattern: string): boolean {
  return /[*?]/u.test(pattern);
}

function escapeRegex(input: string): string {
  return input.replace(/[.+^${}()|\\]/gu, "\\$&");
}

function globToRegex(pattern: string): RegExp {
  const normalized = normalizeSlashPath(pattern);
  let source = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const current = normalized[index] ?? "";
    const next = normalized[index + 1] ?? "";
    if (current === "*" && next === "*") {
      source += ".*";
      index += 1;
      continue;
    }
    if (current === "*") {
      source += "[^/]*";
      continue;
    }
    if (current === "?") {
      source += "[^/]";
      continue;
    }
    source += escapeRegex(current);
  }
  source += "$";
  return new RegExp(source, "u");
}

function findCargoManifestDirectories(rootDir: string): string[] {
  const results = new Set<string>();
  const queue: string[] = [rootDir];

  while (queue.length > 0) {
    const currentDir = queue.shift();
    if (!currentDir) {
      continue;
    }

    const entries = fs.readdirSync(currentDir, {
      withFileTypes: true,
    });
    let hasCargoManifest = false;

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isFile() && entry.name === "Cargo.toml") {
        hasCargoManifest = true;
        continue;
      }
      if (entry.isDirectory()) {
        queue.push(fullPath);
      }
    }

    if (hasCargoManifest) {
      const rel = normalizeSlashPath(path.relative(rootDir, currentDir));
      results.add(rel === "" ? "." : rel);
    }
  }

  return [...results].sort((a, b) => a.localeCompare(b));
}

function collectAllCrateManifests(cwd: string): string[] {
  const manifests: string[] = [];
  const cargoDirs = findCargoManifestDirectories(cwd);
  for (const dir of cargoDirs) {
    const manifest =
      dir === "."
        ? "Cargo.toml"
        : normalizeSlashPath(path.posix.join(dir, "Cargo.toml"));
    const manifestPath = path.join(cwd, manifest);
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
    if (!isCrateManifest(manifest, cargoTomlRaw)) {
      continue;
    }
    manifests.push(manifest);
  }
  return manifests.sort((a, b) => a.localeCompare(b));
}

function listCargoLockFiles(cwd: string): string[] {
  const lockfiles: string[] = [];
  const queue: string[] = [cwd];

  while (queue.length > 0) {
    const currentDir = queue.shift();
    if (!currentDir) {
      continue;
    }
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
        continue;
      }
      if (!entry.isFile() || entry.name !== "Cargo.lock") {
        continue;
      }
      lockfiles.push(normalizeSlashPath(path.relative(cwd, fullPath)));
    }
  }

  return lockfiles.sort((a, b) => a.localeCompare(b));
}

function ensureCargoLockUpToDate(cwd: string): string[] {
  const lockfiles = listCargoLockFiles(cwd);
  if (lockfiles.length === 0) {
    return [];
  }

  const updatedLockfiles: string[] = [];
  for (const lockfile of lockfiles) {
    const lockfilePath = path.join(cwd, lockfile);
    const before = fs.readFileSync(lockfilePath, "utf8");
    try {
      // Preserve locked external dependencies while updating local package versions.
      execFileSync("cargo", ["update", "--workspace"], {
        cwd: path.dirname(lockfilePath),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to refresh ${lockfile} via "cargo update --workspace". Ensure cargo is installed and available in PATH. Details: ${message}`,
      );
    }
    const after = fs.readFileSync(lockfilePath, "utf8");
    if (after !== before) {
      updatedLockfiles.push(lockfile);
    }
  }

  return updatedLockfiles;
}

function parseCargoManifest(
  versionFile: string,
  cargoTomlRaw: string,
): ParsedCargoManifest {
  let parsed: unknown;
  try {
    parsed = parseToml(cargoTomlRaw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse ${versionFile}: ${message}`);
  }

  const parsedRecord = parsed as {
    package?: unknown;
    workspace?: unknown;
  };

  const packageTable =
    parsedRecord.package && typeof parsedRecord.package === "object"
      ? (parsedRecord.package as Record<string, unknown>)
      : null;
  const workspaceTable =
    parsedRecord.workspace && typeof parsedRecord.workspace === "object"
      ? (parsedRecord.workspace as Record<string, unknown>)
      : null;

  return { packageTable, workspaceTable };
}

function isCrateManifest(versionFile: string, cargoTomlRaw: string): boolean {
  const parsed = parseCargoManifest(versionFile, cargoTomlRaw);
  return parsed.packageTable !== null;
}

function readWorkspaceMemberPatterns(
  workspaceTable: Record<string, unknown> | null,
): string[] {
  if (!workspaceTable) {
    return [];
  }
  const members = workspaceTable.members;
  if (!Array.isArray(members)) {
    return [];
  }

  return members
    .filter((member): member is string => typeof member === "string")
    .map((member) => normalizeSlashPath(member.trim()))
    .filter((member) => member.length > 0);
}

function readWorkspaceExcludes(
  workspaceTable: Record<string, unknown> | null,
): string[] {
  if (!workspaceTable) {
    return [];
  }
  const excludes = workspaceTable.exclude;
  if (!Array.isArray(excludes)) {
    return [];
  }

  return excludes
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => normalizeSlashPath(entry.trim()))
    .filter((entry) => entry.length > 0);
}

function resolveWorkspaceMemberManifests(
  rootDir: string,
  workspaceTable: Record<string, unknown> | null,
): string[] {
  const memberPatterns = readWorkspaceMemberPatterns(workspaceTable);
  if (memberPatterns.length === 0) {
    return [];
  }

  const excludes = readWorkspaceExcludes(workspaceTable);
  const excludeRegexes = excludes.map((pattern) => globToRegex(pattern));
  const cargoDirs = findCargoManifestDirectories(rootDir);
  const manifests = new Set<string>();

  for (const pattern of memberPatterns) {
    if (hasGlobPattern(pattern)) {
      const regex = globToRegex(pattern);
      for (const dir of cargoDirs) {
        if (regex.test(dir)) {
          manifests.add(normalizeSlashPath(path.posix.join(dir, "Cargo.toml")));
        }
      }
      continue;
    }

    const candidateDir = normalizeSlashPath(pattern);
    if (excludeRegexes.some((regex) => regex.test(candidateDir))) {
      continue;
    }
    const cargoPath = path.join(rootDir, candidateDir, "Cargo.toml");
    if (fs.existsSync(cargoPath)) {
      manifests.add(
        normalizeSlashPath(path.posix.join(candidateDir, "Cargo.toml")),
      );
    }
  }

  const filtered = [...manifests].filter((manifestPath) => {
    const dir = normalizeSlashPath(path.posix.dirname(manifestPath));
    return !excludeRegexes.some((regex) => regex.test(dir));
  });

  return filtered.sort((a, b) => a.localeCompare(b));
}

function collectRustTargetManifests(
  cwd: string,
  versionFile: string,
  includeWorkspaceMembers: boolean,
): string[] {
  if (path.basename(versionFile) !== "Cargo.toml") {
    throw new Error(
      `Rust strategy requires "version-file" to point to a Cargo.toml manifest (received "${versionFile}").`,
    );
  }

  const rootManifestPath = path.join(cwd, versionFile);
  if (!fs.existsSync(rootManifestPath)) {
    throw new Error(`Versionary requires ${versionFile} to exist.`);
  }

  const rootRaw = fs.readFileSync(rootManifestPath, "utf8");
  const parsedRoot = parseCargoManifest(versionFile, rootRaw);
  const rootIsCrate = parsedRoot.packageTable !== null;
  const rootDir = path.dirname(rootManifestPath);
  const augmentingMembers = includeWorkspaceMembers
    ? resolveWorkspaceMemberManifests(rootDir, parsedRoot.workspaceTable)
    : [];

  if (rootIsCrate) {
    const relRoot = normalizeSlashPath(path.relative(cwd, rootManifestPath));
    return [...new Set([relRoot, ...augmentingMembers])].sort((a, b) =>
      a.localeCompare(b),
    );
  }

  const fallbackMembers = includeWorkspaceMembers
    ? augmentingMembers
    : resolveWorkspaceMemberManifests(rootDir, parsedRoot.workspaceTable);
  if (fallbackMembers.length > 0) {
    return fallbackMembers;
  }

  const isWorkspaceOnly = parsedRoot.workspaceTable !== null;
  const detail = isWorkspaceOnly
    ? `Workspace root "${versionFile}" has no [workspace].members resolving to crate Cargo.toml files.`
    : `"${versionFile}" has neither [package] nor [workspace].`;
  throw new Error(
    `Configured rust target "${versionFile}" is not a Rust crate manifest. ${detail} Either remove the "packages" config so the workspace is auto-discovered, or point a package at a member crate path (e.g. "packages": { "crates/foo": {} }).`,
  );
}

function isWorkspaceInheritedValue(rawVersion: unknown): boolean {
  if (!rawVersion || typeof rawVersion !== "object") {
    return false;
  }
  const versionRecord = rawVersion as Record<string, unknown>;
  return versionRecord.workspace === true;
}

function isPublishValueUnpublishable(rawPublish: unknown): boolean {
  // Cargo treats both `publish = false` and an empty registry list as
  // "never publish"; a non-empty list still reaches a registry.
  return (
    rawPublish === false ||
    (Array.isArray(rawPublish) && rawPublish.length === 0)
  );
}

function readManifestPublishable(cwd: string, manifest: string): boolean {
  const manifestPath = path.join(cwd, manifest);
  if (!fs.existsSync(manifestPath)) {
    return true;
  }
  const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
  let packageTable: Record<string, unknown> | null;
  try {
    ({ packageTable } = parseCargoManifest(manifest, cargoTomlRaw));
  } catch {
    return true;
  }
  if (!packageTable) {
    return true;
  }
  const rawPublish = packageTable.publish;
  if (!isWorkspaceInheritedValue(rawPublish)) {
    return !isPublishValueUnpublishable(rawPublish);
  }

  let workspaceManifest: string;
  try {
    workspaceManifest = findWorkspaceManifestForMember(cwd, manifest);
  } catch {
    return true;
  }
  const workspaceRaw = fs.readFileSync(
    path.join(cwd, workspaceManifest),
    "utf8",
  );
  const { workspaceTable } = parseCargoManifest(
    workspaceManifest,
    workspaceRaw,
  );
  const workspacePackage =
    workspaceTable?.package && typeof workspaceTable.package === "object"
      ? (workspaceTable.package as Record<string, unknown>)
      : null;
  return !isPublishValueUnpublishable(workspacePackage?.publish);
}

function readWorkspacePackageVersion(
  cargoTomlRaw: string,
  versionFile: string,
): string {
  const { workspaceTable } = parseCargoManifest(versionFile, cargoTomlRaw);
  if (!workspaceTable || typeof workspaceTable !== "object") {
    throw new Error(
      `${versionFile} is missing [workspace.package].version required by members using version.workspace = true.`,
    );
  }
  const workspacePackage =
    workspaceTable.package && typeof workspaceTable.package === "object"
      ? (workspaceTable.package as Record<string, unknown>)
      : null;
  const rawVersion = workspacePackage?.version;
  if (typeof rawVersion !== "string" || rawVersion.trim().length === 0) {
    throw new Error(
      `${versionFile} is missing [workspace.package].version required by members using version.workspace = true.`,
    );
  }

  return rawVersion.trim();
}

function findWorkspaceManifestForMember(
  cwd: string,
  memberManifest: string,
): string {
  const cwdAbs = path.resolve(cwd);
  let currentDir = path.resolve(cwd, path.dirname(memberManifest));

  while (true) {
    const relativeDir = path.relative(cwdAbs, currentDir);
    if (relativeDir.startsWith("..")) {
      break;
    }

    const candidatePath = path.join(currentDir, "Cargo.toml");
    if (fs.existsSync(candidatePath)) {
      const relativeManifest = normalizeSlashPath(
        path.relative(cwdAbs, candidatePath),
      );
      const cargoTomlRaw = fs.readFileSync(candidatePath, "utf8");
      const parsed = parseCargoManifest(relativeManifest, cargoTomlRaw);
      if (parsed.workspaceTable) {
        return relativeManifest;
      }
    }

    if (currentDir === cwdAbs) {
      break;
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  throw new Error(
    `${memberManifest} uses version.workspace = true, but no workspace Cargo.toml with [workspace.package].version was found between that crate and repository root.`,
  );
}

function readResolvedCargoVersion(
  cwd: string,
  manifest: string,
  cargoTomlRaw: string,
): string {
  const { packageTable } = parseCargoManifest(manifest, cargoTomlRaw);
  if (!packageTable || typeof packageTable !== "object") {
    throw new Error(
      `${manifest} is missing [package].version. Add [package] with a SemVer version.`,
    );
  }
  const rawVersion = (packageTable as { version?: unknown }).version;
  if (rawVersion === undefined) {
    throw new Error(
      `${manifest} is missing [package].version. Add [package] with a SemVer version.`,
    );
  }
  if (typeof rawVersion === "string" && rawVersion.trim().length > 0) {
    return rawVersion.trim();
  }
  if (!isWorkspaceInheritedValue(rawVersion)) {
    throw new Error(
      `${manifest} has invalid [package].version. Expected a non-empty SemVer string or version.workspace = true.`,
    );
  }

  const workspaceManifest = findWorkspaceManifestForMember(cwd, manifest);
  const workspaceRaw = fs.readFileSync(
    path.join(cwd, workspaceManifest),
    "utf8",
  );
  return readWorkspacePackageVersion(workspaceRaw, workspaceManifest);
}

function readCargoPackageName(
  cargoTomlRaw: string,
  versionFile: string,
): string {
  const { packageTable } = parseCargoManifest(versionFile, cargoTomlRaw);
  if (!packageTable || typeof packageTable !== "object") {
    throw new Error(
      `${versionFile} is missing [package].name. Add [package] with a crate name.`,
    );
  }

  const rawName = (packageTable as { name?: unknown }).name;
  if (typeof rawName !== "string" || rawName.trim().length === 0) {
    throw new Error(
      `${versionFile} has invalid [package].name. Expected a non-empty crate name.`,
    );
  }

  return rawName.trim();
}

function writeCargoVersion(
  cargoTomlRaw: string,
  versionFile: string,
  version: string,
): string {
  const lineEnding = cargoTomlRaw.includes("\r\n") ? "\r\n" : "\n";
  const hasFinalLineEnding =
    cargoTomlRaw.endsWith("\n") || cargoTomlRaw.endsWith("\r\n");
  const lines = cargoTomlRaw.split(/\r?\n/u);
  let inPackageSection = false;
  let foundPackageSection = false;
  let replacedVersion = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (sectionMatch) {
      const section = sectionMatch[1]?.trim();
      inPackageSection = section === "package";
      if (inPackageSection) {
        foundPackageSection = true;
      }
      continue;
    }

    if (!inPackageSection) {
      continue;
    }

    const versionMatch = line.match(
      /^(\s*version\s*=\s*)(["'])([^"']*)(\2)(\s*(?:#.*)?)?$/u,
    );
    if (!versionMatch) {
      continue;
    }

    const [, prefix = "", quote = '"', , , suffix = ""] = versionMatch;
    lines[index] = `${prefix}${quote}${version}${quote}${suffix}`;
    replacedVersion = true;
    break;
  }

  if (!foundPackageSection) {
    throw new Error(
      `${versionFile} is missing [package].version. Add [package] with a SemVer version.`,
    );
  }
  if (!replacedVersion) {
    throw new Error(
      `${versionFile} is missing [package].version. Add [package] with a SemVer version.`,
    );
  }

  let updated = lines.join(lineEnding);
  if (hasFinalLineEnding && !updated.endsWith(lineEnding)) {
    updated += lineEnding;
  }
  if (!hasFinalLineEnding && updated.endsWith(lineEnding)) {
    updated = updated.slice(0, -lineEnding.length);
  }

  return updated;
}

function writeWorkspacePackageVersion(
  cargoTomlRaw: string,
  versionFile: string,
  version: string,
): string {
  const lineEnding = cargoTomlRaw.includes("\r\n") ? "\r\n" : "\n";
  const hasFinalLineEnding =
    cargoTomlRaw.endsWith("\n") || cargoTomlRaw.endsWith("\r\n");
  const lines = cargoTomlRaw.split(/\r?\n/u);
  let inWorkspacePackageSection = false;
  let foundWorkspacePackageSection = false;
  let replacedVersion = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (sectionMatch) {
      const section = sectionMatch[1]?.trim();
      inWorkspacePackageSection = section === "workspace.package";
      if (inWorkspacePackageSection) {
        foundWorkspacePackageSection = true;
      }
      continue;
    }

    if (!inWorkspacePackageSection) {
      continue;
    }

    const versionMatch = line.match(
      /^(\s*version\s*=\s*)(["'])([^"']*)(\2)(\s*(?:#.*)?)?$/u,
    );
    if (!versionMatch) {
      continue;
    }

    const [, prefix = "", quote = '"', , , suffix = ""] = versionMatch;
    lines[index] = `${prefix}${quote}${version}${quote}${suffix}`;
    replacedVersion = true;
    break;
  }

  if (!foundWorkspacePackageSection || !replacedVersion) {
    throw new Error(
      `${versionFile} is missing [workspace.package].version required by members using version.workspace = true.`,
    );
  }

  let updated = lines.join(lineEnding);
  if (hasFinalLineEnding && !updated.endsWith(lineEnding)) {
    updated += lineEnding;
  }
  if (!hasFinalLineEnding && updated.endsWith(lineEnding)) {
    updated = updated.slice(0, -lineEnding.length);
  }

  return updated;
}

function usesWorkspaceInheritedVersion(
  cargoTomlRaw: string,
  versionFile: string,
): boolean {
  const { packageTable } = parseCargoManifest(versionFile, cargoTomlRaw);
  if (!packageTable || typeof packageTable !== "object") {
    return false;
  }
  const rawVersion = (packageTable as { version?: unknown }).version;
  return isWorkspaceInheritedValue(rawVersion);
}

function isDependencySection(section: string): boolean {
  if (ROOT_DEPENDENCY_SECTIONS.has(section)) {
    return true;
  }

  if (!section.startsWith("target.")) {
    return false;
  }

  return (
    section.endsWith(".dependencies") ||
    section.endsWith(".dev-dependencies") ||
    section.endsWith(".build-dependencies")
  );
}

function parseDependencyName(line: string): string | null {
  const match = line.match(/^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=/u);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function isTomlTable(value: unknown): value is TomlTable {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readTomlSection(
  manifest: TomlTable,
  section: TomlTable,
): TomlTable | undefined {
  const entry = Object.entries(section)[0];
  if (!entry) {
    return manifest;
  }
  const [key, nestedSection] = entry;
  const nestedTable = manifest[key];
  if (isTomlTable(nestedTable) && isTomlTable(nestedSection)) {
    return readTomlSection(nestedTable, nestedSection);
  }
  return undefined;
}

function dependencyManifestPath(
  manifestPath: string,
  dependency: unknown,
): string | undefined {
  if (
    !isTomlTable(dependency) ||
    typeof dependency.path !== "string" ||
    typeof dependency.version !== "string"
  ) {
    return undefined;
  }
  return path.resolve(
    path.dirname(manifestPath),
    dependency.path,
    "Cargo.toml",
  );
}

function rewriteCargoVersionRequirement(
  currentRequirement: string,
  nextVersion: string,
): string {
  const simpleRequirementMatch = currentRequirement.match(
    /^(\s*)(\^|~|>=|<=|>|<|=)?(\s*)([0-9A-Za-z.+-]+)(\s*)$/u,
  );
  if (!simpleRequirementMatch) {
    return nextVersion;
  }

  const [
    ,
    leadingWhitespace = "",
    operator = "",
    operatorWhitespace = "",
    ,
    trailingWhitespace = "",
  ] = simpleRequirementMatch;
  return `${leadingWhitespace}${operator}${operatorWhitespace}${nextVersion}${trailingWhitespace}`;
}

function writeInternalDependencyVersionInLine(
  line: string,
  nextVersion: string,
): string {
  const stringVersionMatch = line.match(
    /^(\s*(?:"[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*)(["'])([^"']*)(\2)(\s*(?:#.*)?)?$/u,
  );
  if (stringVersionMatch) {
    const [, prefix = "", quote = '"', current = "", , suffix = ""] =
      stringVersionMatch;
    const rewrittenRequirement = rewriteCargoVersionRequirement(
      current,
      nextVersion,
    );
    return `${prefix}${quote}${rewrittenRequirement}${quote}${suffix}`;
  }

  const inlineTableMatch = line.match(
    /^(\s*(?:"[^"]+"|'[^']+'|[A-Za-z0-9_-]+)\s*=\s*\{)(.*)(\}\s*(?:#.*)?)$/u,
  );
  if (inlineTableMatch) {
    const [, prefix = "", tableBody = "", suffix = ""] = inlineTableMatch;
    const updatedTableBody = tableBody.replace(
      /(\bversion\s*=\s*)(["'])([^"']*)(\2)/u,
      (_match, versionPrefix, quote, currentVersion) =>
        `${versionPrefix}${quote}${rewriteCargoVersionRequirement(
          String(currentVersion),
          nextVersion,
        )}${quote}`,
    );

    if (updatedTableBody === tableBody) {
      return line;
    }

    return `${prefix}${updatedTableBody}${suffix}`;
  }

  const updatedTableLine = line.replace(
    /(\bversion\s*=\s*)(["'])([^"']*)(\2)/u,
    (_match, versionPrefix, quote, currentVersion) =>
      `${versionPrefix}${quote}${rewriteCargoVersionRequirement(
        String(currentVersion),
        nextVersion,
      )}${quote}`,
  );
  if (updatedTableLine === line) {
    return line;
  }
  return updatedTableLine;
}

function writeMappedDependencyVersions(
  manifestPath: string,
  cargoTomlRaw: string,
  versionByDependency: ReadonlyMap<string, string>,
  updates: RustDependencyUpdates,
): string {
  if (versionByDependency.size === 0) {
    return cargoTomlRaw;
  }

  const lineEnding = cargoTomlRaw.includes("\r\n") ? "\r\n" : "\n";
  const hasFinalLineEnding =
    cargoTomlRaw.endsWith("\n") || cargoTomlRaw.endsWith("\r\n");
  const lines = cargoTomlRaw.split(/\r?\n/u);

  const parsed = updates === "path-only" ? parseToml(cargoTomlRaw) : null;
  let currentSection: string | null = null;
  let dependencyTable: TomlTable | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/u);
    if (sectionMatch) {
      currentSection = sectionMatch[1]?.trim() ?? null;
      dependencyTable =
        parsed && currentSection && isDependencySection(currentSection)
          ? readTomlSection(parsed, parseToml(`[${currentSection}]`))
          : undefined;
      continue;
    }

    if (!currentSection || !isDependencySection(currentSection)) {
      continue;
    }

    const dependencyName = parseDependencyName(line);
    if (!dependencyName) {
      continue;
    }

    const dependencyKey = parsed
      ? dependencyManifestPath(manifestPath, dependencyTable?.[dependencyName])
      : dependencyName;
    const nextVersion = dependencyKey && versionByDependency.get(dependencyKey);
    if (nextVersion) {
      lines[index] = writeInternalDependencyVersionInLine(line, nextVersion);
    }
  }

  let updated = lines.join(lineEnding);
  if (hasFinalLineEnding && !updated.endsWith(lineEnding)) {
    updated += lineEnding;
  }
  if (!hasFinalLineEnding && updated.endsWith(lineEnding)) {
    updated = updated.slice(0, -lineEnding.length);
  }

  return updated;
}

function readPackageNameForManifest(cwd: string, manifest: string): string {
  const manifestPath = path.join(cwd, manifest);
  const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
  if (!isCrateManifest(manifest, cargoTomlRaw)) {
    throw new Error(
      `Configured rust target "${manifest}" is not a Rust crate manifest to update.`,
    );
  }
  return readCargoPackageName(cargoTomlRaw, manifest);
}

function expandWorkspaceOnlyManifests(
  cwd: string,
  manifestToVersion: Record<string, string>,
): Record<string, string> {
  const expanded: Record<string, string> = {};
  for (const [manifest, version] of Object.entries(manifestToVersion)) {
    const manifestPath = path.join(cwd, manifest);
    if (!fs.existsSync(manifestPath)) {
      expanded[manifest] = version;
      continue;
    }
    const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
    const parsed = parseCargoManifest(manifest, cargoTomlRaw);
    if (parsed.packageTable !== null || parsed.workspaceTable === null) {
      expanded[manifest] = version;
      continue;
    }
    const rootDir = path.dirname(manifestPath);
    const memberManifests = resolveWorkspaceMemberManifests(
      rootDir,
      parsed.workspaceTable,
    );
    if (memberManifests.length === 0) {
      expanded[manifest] = version;
      continue;
    }
    const manifestDir = normalizeSlashPath(path.posix.dirname(manifest));
    for (const memberManifest of memberManifests) {
      const joined =
        manifestDir === "." || manifestDir === ""
          ? memberManifest
          : normalizeSlashPath(path.posix.join(manifestDir, memberManifest));
      expanded[joined] = version;
    }
  }
  return expanded;
}

function collectDependencyVersions(
  cwd: string,
  manifestToVersion: Record<string, string>,
  updates: RustDependencyUpdates,
): Map<string, string> {
  const expandedManifestToVersion = expandWorkspaceOnlyManifests(
    cwd,
    manifestToVersion,
  );
  const versionByDependency = new Map<string, string>();
  for (const [manifest, version] of Object.entries(expandedManifestToVersion)) {
    if (!version) {
      continue;
    }
    const key =
      updates === "path-only"
        ? path.resolve(cwd, manifest)
        : readPackageNameForManifest(cwd, manifest);
    versionByDependency.set(key, version);
  }
  return versionByDependency;
}

export function applyRustWorkspaceDependencyUpdates(
  cwd: string,
  manifestToVersion: Record<string, string>,
  updates: RustDependencyUpdates = "by-name",
): string[] {
  const versionByDependency = collectDependencyVersions(
    cwd,
    manifestToVersion,
    updates,
  );
  if (versionByDependency.size === 0) {
    return [];
  }

  const updatedFiles: string[] = [];
  const manifests = collectAllCrateManifests(cwd);
  for (const manifest of manifests) {
    const manifestPath = path.join(cwd, manifest);
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
    if (!isCrateManifest(manifest, cargoTomlRaw)) {
      continue;
    }
    const next = writeMappedDependencyVersions(
      manifestPath,
      cargoTomlRaw,
      versionByDependency,
      updates,
    );
    if (next !== cargoTomlRaw) {
      fs.writeFileSync(manifestPath, next, "utf8");
      updatedFiles.push(manifest);
    }
  }

  return updatedFiles;
}

export function detectRustDependencyImpact(
  cwd: string,
  manifestToVersion: Record<string, string>,
  candidateManifests: string[],
  updates: RustDependencyUpdates = "by-name",
): string[] {
  const versionByDependency = collectDependencyVersions(
    cwd,
    manifestToVersion,
    updates,
  );
  if (versionByDependency.size === 0) {
    return [];
  }

  const impacted: string[] = [];
  for (const manifest of [...new Set(candidateManifests)].sort((a, b) =>
    a.localeCompare(b),
  )) {
    const manifestPath = path.join(cwd, manifest);
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const cargoTomlRaw = fs.readFileSync(manifestPath, "utf8");
    if (!isCrateManifest(manifest, cargoTomlRaw)) {
      continue;
    }
    const next = writeMappedDependencyVersions(
      manifestPath,
      cargoTomlRaw,
      versionByDependency,
      updates,
    );
    if (next !== cargoTomlRaw) {
      impacted.push(manifest);
    }
  }

  return impacted;
}

export function toCargoManifestPath(packagePath: string): string {
  return packagePath === "."
    ? "Cargo.toml"
    : normalizeSlashPath(path.posix.join(packagePath, "Cargo.toml"));
}

const rustVersionFiles: VersionStrategy = {
  name: "rust",
  getVersionFile(config: VersionaryConfig): string {
    return config["version-file"] ?? "Cargo.toml";
  },
  readVersion(cwd: string, config: VersionaryConfig): string {
    const versionFile = this.getVersionFile(config);
    const manifests = collectRustTargetManifests(
      cwd,
      versionFile,
      !config.packages,
    );
    const selectedManifest = manifests[0];
    if (!selectedManifest) {
      throw new Error(
        `Configured rust target "${versionFile}" did not resolve to a Rust crate manifest.`,
      );
    }
    const cargoTomlRaw = fs.readFileSync(
      path.join(cwd, selectedManifest),
      "utf8",
    );
    return readResolvedCargoVersion(cwd, selectedManifest, cargoTomlRaw);
  },
  validateProject(cwd: string, config: VersionaryConfig): string | null {
    try {
      const versionFile = this.getVersionFile(config);
      const manifests = collectRustTargetManifests(
        cwd,
        versionFile,
        !config.packages,
      );
      const selectedManifest = manifests[0];
      if (!selectedManifest) {
        return null;
      }
      const versionPath = path.join(cwd, selectedManifest);
      if (!fs.existsSync(versionPath)) {
        return null;
      }
      const cargoTomlRaw = fs.readFileSync(versionPath, "utf8");
      readResolvedCargoVersion(cwd, selectedManifest, cargoTomlRaw);
      return null;
    } catch (error: unknown) {
      return error instanceof Error ? error.message : String(error);
    }
  },
  writeVersion(
    cwd: string,
    config: VersionaryConfig,
    version: string,
  ): string[] {
    const versionFile = this.getVersionFile(config);
    const manifests = collectRustTargetManifests(
      cwd,
      versionFile,
      !config.packages,
    );
    const updatedFiles: string[] = [];
    const updates = config["rust-dependency-updates"] ?? "by-name";
    const versionByDependency = new Map<string, string>();
    const workspaceManifestsToUpdate = new Set<string>();

    for (const manifest of manifests) {
      const versionPath = path.join(cwd, manifest);
      if (!fs.existsSync(versionPath)) {
        continue;
      }
      const cargoTomlRaw = fs.readFileSync(versionPath, "utf8");
      if (!isCrateManifest(manifest, cargoTomlRaw)) {
        continue;
      }
      const key =
        updates === "path-only"
          ? path.resolve(versionPath)
          : readCargoPackageName(cargoTomlRaw, manifest);
      versionByDependency.set(key, version);
      readResolvedCargoVersion(cwd, manifest, cargoTomlRaw);
    }

    for (const manifest of manifests) {
      const versionPath = path.join(cwd, manifest);
      if (!fs.existsSync(versionPath)) {
        continue;
      }
      const cargoTomlRaw = fs.readFileSync(versionPath, "utf8");
      if (!isCrateManifest(manifest, cargoTomlRaw)) {
        continue;
      }
      let updatedCargoToml = cargoTomlRaw;
      if (usesWorkspaceInheritedVersion(cargoTomlRaw, manifest)) {
        workspaceManifestsToUpdate.add(
          findWorkspaceManifestForMember(cwd, manifest),
        );
      } else {
        updatedCargoToml = writeCargoVersion(
          updatedCargoToml,
          manifest,
          version,
        );
      }
      updatedCargoToml = writeMappedDependencyVersions(
        versionPath,
        updatedCargoToml,
        versionByDependency,
        updates,
      );
      if (updatedCargoToml !== cargoTomlRaw) {
        fs.writeFileSync(versionPath, updatedCargoToml, "utf8");
        updatedFiles.push(manifest);
      }
    }

    for (const workspaceManifest of workspaceManifestsToUpdate) {
      const workspacePath = path.join(cwd, workspaceManifest);
      if (!fs.existsSync(workspacePath)) {
        continue;
      }
      const workspaceRaw = fs.readFileSync(workspacePath, "utf8");
      const updatedWorkspaceToml = writeMappedDependencyVersions(
        workspacePath,
        writeWorkspacePackageVersion(workspaceRaw, workspaceManifest, version),
        versionByDependency,
        updates,
      );
      if (updatedWorkspaceToml !== workspaceRaw) {
        fs.writeFileSync(workspacePath, updatedWorkspaceToml, "utf8");
        updatedFiles.push(workspaceManifest);
      }
    }

    if (updatedFiles.length === 0) {
      throw new Error(
        `Configured rust target "${versionFile}" did not resolve to a Rust crate manifest to update.`,
      );
    }

    return updatedFiles.sort((a, b) => a.localeCompare(b));
  },
  readPackageName(cwd: string, config: VersionaryConfig): string | null {
    const versionFile = this.getVersionFile(config);
    const versionPath = path.join(cwd, versionFile);
    if (!fs.existsSync(versionPath)) {
      throw new Error(`Versionary requires ${versionFile} to exist.`);
    }
    const cargoTomlRaw = fs.readFileSync(versionPath, "utf8");
    // A virtual workspace has no package name of its own to return.
    if (!isCrateManifest(versionFile, cargoTomlRaw)) {
      return null;
    }
    return readCargoPackageName(cargoTomlRaw, versionFile);
  },
  isPublishable(
    cwd: string,
    pkg: StrategyPackagePlanContext,
  ): boolean | undefined {
    const manifest = normalizeSlashPath(pkg.versionFile);
    if (path.posix.basename(manifest) !== "Cargo.toml") {
      return undefined;
    }
    return readManifestPublishable(cwd, manifest);
  },
};

function rustStrategyWithDependencyUpdates(
  updates: RustDependencyUpdates,
): VersionStrategy {
  return {
    ...rustVersionFiles,
    propagateDependentPatchImpacts(
      cwd: string,
      packages: StrategyPackagePlanContext[],
    ): string[] {
      const manifestToVersion: Record<string, string> = {};
      const candidateManifests: string[] = [];
      const manifestToPath = new Map<string, string>();
      for (const pkg of packages) {
        const manifest = pkg.versionFile;
        if (
          path.posix.basename(normalizeSlashPath(manifest)) !== "Cargo.toml"
        ) {
          continue;
        }
        candidateManifests.push(manifest);
        manifestToPath.set(manifest, pkg.packagePath);
        if (pkg.nextVersion) {
          manifestToVersion[manifest] = pkg.nextVersion;
        }
      }
      const impactedManifests = detectRustDependencyImpact(
        cwd,
        manifestToVersion,
        candidateManifests,
        updates,
      );
      return impactedManifests
        .map((manifest) => manifestToPath.get(manifest))
        .filter((pkgPath): pkgPath is string => Boolean(pkgPath))
        .sort((a, b) => a.localeCompare(b));
    },
    finalizeVersionWrites(
      cwd: string,
      writes: StrategyVersionWriteContext[],
    ): string[] {
      const manifestToVersion: Record<string, string> = {};
      for (const write of writes) {
        if (
          path.posix.basename(normalizeSlashPath(write.versionFile)) !==
          "Cargo.toml"
        ) {
          continue;
        }
        manifestToVersion[write.versionFile] = write.version;
      }
      return [
        ...applyRustWorkspaceDependencyUpdates(cwd, manifestToVersion, updates),
        ...ensureCargoLockUpToDate(cwd),
      ];
    },
  };
}

export const rustVersionStrategy = rustStrategyWithDependencyUpdates("by-name");
export const rustPathOnlyVersionStrategy =
  rustStrategyWithDependencyUpdates("path-only");

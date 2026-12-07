import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/**
 * Runs a command and returns its standard output. A failure prints the
 * command's whole output and throws, so a passing run prints nothing.
 *
 * @param {string} command
 * @param {readonly string[]} args
 * @param {string} [cwd]
 * @returns {string}
 */
function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    process.stderr.write(`${result.stdout ?? ""}${result.stderr ?? ""}`);
    throw new Error(
      `${command} ${args.join(" ")} failed in ${cwd ?? process.cwd()} (${result.error?.message ?? `exit ${result.status}`})`,
    );
  }
  return result.stdout;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isString(value) {
  return typeof value === "string";
}

/**
 * The value `keys` reaches below `root`, or `undefined` where the path leaves
 * the objects the manifest holds.
 *
 * @param {unknown} root
 * @param {string[]} keys
 * @returns {unknown}
 */
function valueAt(root, ...keys) {
  let current = root;
  for (const key of keys) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/**
 * The name and the GitHub repository of the interface package.
 *
 * @param {string} interfaceDirectory
 * @returns {{ name: string, owner: string, repository: string }}
 */
function interfacePackage(interfaceDirectory) {
  const manifestPath = path.join(interfaceDirectory, "package.json");
  /** @type {unknown} */
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const name = valueAt(manifest, "name");
  const url = valueAt(manifest, "repository", "url");
  const github = isString(url)
    ? /github\.com\/([^/]+)\/([^/]+?)(\.git)?$/.exec(url)
    : null;
  if (!isString(name) || github === null) {
    throw new Error(
      `${manifestPath} must hold a name and a GitHub repository.url.`,
    );
  }
  return { name, owner: github[1], repository: github[2] };
}

/**
 * Whether a manifest of the repository's default branch declares the package
 * in one of its dependency fields. Fetches the trees and the manifests alone.
 *
 * @param {string} url
 * @param {string} packageName
 * @param {string} checkout
 * @returns {boolean}
 */
function dependsOn(url, packageName, checkout) {
  run("git", [
    "clone",
    "--quiet",
    "--depth=1",
    "--filter=blob:none",
    "--no-checkout",
    url,
    checkout,
  ]);
  const manifests = run(
    "git",
    ["ls-tree", "-r", "--name-only", "HEAD"],
    checkout,
  )
    .split("\n")
    .filter(
      (file) =>
        path.basename(file) === "package.json" &&
        !file.split("/").includes("node_modules"),
    );
  return manifests.some((file) => {
    /** @type {unknown} */
    const manifest = JSON.parse(run("git", ["show", `HEAD:${file}`], checkout));
    return DEPENDENCY_FIELDS.some(
      (field) => valueAt(manifest, field, packageName) !== undefined,
    );
  });
}

/**
 * Points every resolution of the package in the checkout at the tarball,
 * through the `overrides` of its `pnpm-workspace.yaml`.
 *
 * @param {string} checkout
 * @param {string} packageName
 * @param {string} tarball
 */
function overrideWithTarball(checkout, packageName, tarball) {
  const workspaceFile = path.join(checkout, "pnpm-workspace.yaml");
  const workspace = fs.readFileSync(workspaceFile, "utf8");
  if (workspace.includes(packageName)) {
    throw new Error(
      `${workspaceFile} already names ${packageName}: the override would be ambiguous.`,
    );
  }
  const entry = `${JSON.stringify(packageName)}: ${JSON.stringify(`file:${tarball}`)}`;
  const lines = workspace.split("\n");
  const overrides = lines.findIndex((line) => /^overrides:\s*$/.test(line));
  if (overrides === -1) {
    if (/^overrides:/m.test(workspace)) {
      throw new Error(
        `${workspaceFile} writes its overrides inline: write them as a block.`,
      );
    }
    fs.writeFileSync(
      workspaceFile,
      `${workspace.trimEnd()}\noverrides:\n  ${entry}\n`,
    );
    return;
  }
  const indent = /^(\s+)\S/.exec(lines[overrides + 1] ?? "")?.[1] ?? "  ";
  lines.splice(overrides + 1, 0, `${indent}${entry}`);
  fs.writeFileSync(workspaceFile, lines.join("\n"));
}

/**
 * Clones the module, resolves it against the tarball of the interface, then
 * prepares it as the shared `ci-node.yml` does and runs its `build` and
 * `typecheck` scripts.
 *
 * @param {string} url
 * @param {string} packageName
 * @param {string} tarball
 * @param {string} checkout
 */
function checkConsumer(url, packageName, tarball, checkout) {
  run("git", ["clone", "--quiet", "--depth=1", url, checkout]);
  overrideWithTarball(checkout, packageName, tarball);
  run("pnpm", ["install", "--no-frozen-lockfile"], checkout);
  run("pnpm", ["run", "--if-present", "checks:prepare"], checkout);
  run("pnpm", ["run", "build"], checkout);
  run("pnpm", ["run", "typecheck"], checkout);
}

const usage = [
  "Usage:",
  "  interface-consumers.mjs discover <interface-directory> <workdir> <repository>...",
  "    prints the JSON array of the repositories, other than the interface's own, whose manifests depend on it",
  "  interface-consumers.mjs check <interface-directory> <tarball> <workdir> <repository>",
  "    builds and typechecks the repository with the interface resolved to the tarball",
].join("\n");

const [command, interfaceDirectory, ...rest] = process.argv.slice(2);
if (interfaceDirectory === undefined) throw new Error(usage);
const { name, owner, repository: own } = interfacePackage(interfaceDirectory);
/** @param {string} repository */
const urlOf = (repository) => `https://github.com/${owner}/${repository}.git`;

if (command === "discover" && rest.length >= 2) {
  const [workdir, ...repositories] = rest;
  const consumers = repositories.filter(
    (repository) =>
      repository !== own &&
      dependsOn(urlOf(repository), name, path.join(workdir, repository)),
  );
  process.stdout.write(`${JSON.stringify(consumers)}\n`);
} else if (command === "check" && rest.length === 3) {
  const [tarball, workdir, repository] = rest;
  checkConsumer(
    urlOf(repository),
    name,
    path.resolve(tarball),
    path.join(workdir, repository),
  );
} else {
  throw new Error(usage);
}

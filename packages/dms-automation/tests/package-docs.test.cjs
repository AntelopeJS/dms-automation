const nodePath = require("node:path");
const { test } = require("node:test");
const { check, same, assertChecks } = require("./helpers/checks.cjs");
const {
  INTERFACE,
  MODULE,
  ROOT,
  anchorsOf,
  exists,
  filesBelow,
  read,
  statDirectory,
} = require("./helpers/package-files.cjs");

/** @typedef {import("./helpers/checks.cjs").Check} Check */

/**
 * The repository file a markdown link points to.
 *
 * @param {string} target The link's target
 * @param {string} source The file holding the link
 * @param {Map<string, string>} pageFiles The docs page file by site slug
 * @returns {string | undefined} The file, `missing` for a target nothing can resolve to, undefined for a link that is not checked
 */
function linkedFile(target, source, pageFiles) {
  const [pathPart] = target.split("#");
  const site =
    /^(?:https:\/\/dms\.antelopejs\.com)?\/docs\/modules\/automation(?:\/(.*))?$/.exec(
      pathPart,
    );
  const repo =
    /^https:\/\/github\.com\/AntelopeJS\/dms-automation\/(?:tree|blob)\/main\/(.*)$/.exec(
      pathPart,
    );
  if (target.startsWith("#")) return source;
  if (site) {
    const slug = site[1] ?? "";
    return slug === "" ? undefined : (pageFiles.get(slug) ?? "missing");
  }
  if (repo) return repo[1];
  if (/^https?:\/\//.test(target) || target.startsWith("/docs/"))
    return undefined;
  if (pathPart.startsWith("/")) return "missing";
  const folder = source.split("/").slice(0, -1).join("/");
  return nodePath.join(folder, pathPart).replace(/\\/g, "/");
}

/**
 * The checks on every link of one markdown file.
 *
 * @param {string} source The markdown file under the checkout
 * @param {Map<string, string>} pageFiles The docs page file by site slug
 * @returns {{ count: number, checks: Check[] }} The links seen and the checks
 */
function linkChecks(source, pageFiles) {
  const markdown = read(source);
  const own = anchorsOf(markdown);
  /** @type {Check[]} */
  const checks = [];
  let count = 0;
  for (const match of markdown
    .replace(/```[\s\S]*?```/g, "")
    .matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    count += 1;
    const file = linkedFile(target, source, pageFiles);
    if (file === undefined) continue;
    const anchor = target.split("#")[1];
    const isDirectory = exists(file) && statDirectory(file);
    const found = file !== "missing" && exists(file);
    checks.push(
      check(
        `${source}: ${target} points to something that exists`,
        found,
        file,
      ),
    );
    if (anchor && found) {
      const document = isDirectory ? `${file}/README.md` : file;
      const anchors =
        document === source
          ? own
          : exists(document) && document.endsWith(".md")
            ? anchorsOf(read(document))
            : new Set();
      checks.push(
        check(
          `${source}: ${target} anchor exists in ${document}`,
          anchors.has(anchor),
          [...anchors].slice(0, 12),
        ),
      );
    }
  }
  return { count, checks };
}

void test("docs and README links: fails on a link, anchor or file this repository lost", async (t) => {
  const moduleDocs = filesBelow(
    nodePath.join(ROOT, MODULE, "docs"),
    (path) => path.startsWith("images") || path.startsWith("design"),
  ).filter((file) => file.endsWith(".md"));
  /** @type {Map<string, string>} */
  const pageFiles = new Map(
    moduleDocs.map((file) => [
      file.replace(/\d+\./g, "").replace(/\.md$/, ""),
      `${MODULE}/docs/${file}`,
    ]),
  );
  const sources = [
    ...moduleDocs.map((file) => `${MODULE}/docs/${file}`),
    `${MODULE}/README.md`,
    `${INTERFACE}/README.md`,
    "README.md",
    `${MODULE}/skills/dms-automation/SKILL.md`,
    `${INTERFACE}/skills/dms-automation-interface/SKILL.md`,
  ].filter((path) => exists(path));
  /** @type {Check[]} */
  const checks = [];
  let count = 0;
  for (const source of sources) {
    const found = linkChecks(source, pageFiles);
    count += found.count;
    checks.push(...found.checks);
  }
  await assertChecks(t, "links", [
    check("there are links to check", count > 40, count),
    ...checks.filter((entry) => !entry.pass),
    same(
      "every link and anchor resolved",
      checks.filter((entry) => !entry.pass).length,
      0,
    ),
  ]);
});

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
  splitFrontMatter,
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
 * The checks on every link and image of one markdown file.
 *
 * @param {string} source The markdown file under the checkout
 * @param {Map<string, string>} pageFiles The docs page file by site slug
 * @returns {{ count: number, checks: Check[] }} The links seen and the checks
 */
function linkChecks(source, pageFiles) {
  const markdown = read(source);
  const own = anchorsOf(markdown);
  const folder = source.split("/").slice(0, -1).join("/");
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
  for (const match of markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const image = nodePath.join(folder, match[1]).replace(/\\/g, "/");
    checks.push(
      check(`${source}: image ${match[1]} exists`, exists(image), image),
    );
  }
  return { count, checks };
}

void test("docs front matter and navigation: fails on a page without title, description or mode, or a gap in the numbering", async (t) => {
  const root = nodePath.join(ROOT, MODULE, "docs");
  const top = filesBelow(
    root,
    (path) => path.startsWith("images") || path.startsWith("design"),
  )
    .filter((file) => file.endsWith(".md"))
    .sort();
  /** @type {Check[]} */
  const checks = [];
  const titles = new Map();
  for (const page of top) {
    const { frontMatter } = splitFrontMatter(read(`${MODULE}/docs/${page}`));
    checks.push(
      check(
        `${page}: title, description and mode`,
        Boolean(frontMatter.title) &&
          (frontMatter.description ?? "").length > 20 &&
          ["explanation", "how-to", "reference", "tutorial"].includes(
            frontMatter.mode ?? "",
          ),
        frontMatter,
      ),
      check(
        `${page}: the description is one sentence ending with a full stop`,
        (frontMatter.description ?? "").endsWith("."),
        frontMatter.description,
      ),
    );
    titles.set(frontMatter.title, page);
  }
  checks.push(same("the titles are unique", titles.size, top.length));
  await assertChecks(t, "front matter", checks);
  await assertChecks(t, "navigation order", [
    same("the pages, in the order of the sidebar", top, [
      "1.introduction.md",
      "2.configuration.md",
      "3.procedures.md",
      "4.builder.md",
      "5.runs.md",
      "6.extending.md",
      "7.faq.md",
    ]),
    same(
      "the navigation group",
      read(`${MODULE}/docs/.navigation.yml`),
      "title: Automation\nicon: i-lucide-workflow\n",
    ),
    same(
      "the titles the README documentation list shows",
      [
        "Introduction and install",
        "Configuration",
        "Procedures and library",
        "Builder",
        "Runs",
        "Extending",
        "Troubleshooting",
      ].filter((title) => !titles.has(title)),
      [],
    ),
  ]);
});

void test("docs and README links: fails on a link, anchor, file or image this repository lost", async (t) => {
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

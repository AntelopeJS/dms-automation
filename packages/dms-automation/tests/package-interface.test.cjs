const { test } = require("node:test");
const { check, same, assertChecks } = require("./helpers/checks.cjs");
const { INTERFACE, read } = require("./helpers/package-files.cjs");

const skill = read(`${INTERFACE}/skills/dms-automation-interface/SKILL.md`);
const declarations = read(`${INTERFACE}/dist/index.d.ts`);

void test("interface skill imports: fails on an import the interface does not export or an exported function left out", async (t) => {
  const imports = (
    /import \{([\s\S]*?)\} from "@antelopejs\/interface-dms-automation"/.exec(
      skill,
    )?.[1] ?? ""
  )
    .split(",")
    .map((entry) => entry.replace(/type /, "").trim())
    .filter(Boolean);
  const exported = new Set(
    [
      ...declarations.matchAll(
        /export (?:declare )?(?:const|function|interface|type|class) (\w+)/g,
      ),
    ].map((match) => match[1]),
  );
  await assertChecks(t, "the skill's import list", [
    check(
      "it lists the functions and types",
      imports.length >= 24,
      imports.length,
    ),
    same(
      "each one is exported",
      imports.filter((name) => !exported.has(name)),
      [],
    ),
    same(
      "every exported function is listed",
      [
        ...declarations.matchAll(
          /export (?:declare )?(?:const|function) (\w+)/g,
        ),
      ]
        .map((match) => match[1])
        .filter(
          (name) =>
            /^(Register|Unregister|List|Invoke|Run|Declare)/.test(name) &&
            !imports.includes(name),
        ),
      [],
    ),
  ]);
});

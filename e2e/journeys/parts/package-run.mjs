import { auto, check, list, same } from "../../auto.mjs";
import { actionNode, chainGraph, triggerNode } from "./interface-calls.mjs";
import { MODULE, read } from "./package-files.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */
/** @typedef {import("../../auto.mjs").Check} Check */

export const runJourneys = [
  {
    id: "the-module-skill-webhook-prefixes-are-refused",
    integration: true,
    title: "a webhook path that is /api, /auth, /dms, /modules or /settings, or starts with one of them and a slash, is refused; a path that merely begins with the same letters is not",
    entryPoint: "POST /procedures/validate with a webhook trigger",
    async run(/** @type {Ctx} */ ctx) {
      const skill = read(ctx, `${MODULE}/skills/dms-automation/SKILL.md`);
      const prefixes = [...(/start with ([^;.]+)/.exec(skill)?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      /** @param {string} path */
      const validate = async (path) => {
        const graph = chainGraph([triggerNode("w", "webhook", { path, method: "POST" }), actionNode("l", "log.message", { message: "x" })]);
        const answer = await auto(ctx, `validate ${path}`, "POST", "/procedures/validate", { body: { graph, enabled: true } });
        return list(answer.body, "issues").filter((issue) => issue.severity === "error");
      };
      /** @type {Check[]} */
      const checks = [same("the skill lists five prefixes", prefixes, ["/api", "/auth", "/dms", "/modules", "/settings"])];
      for (const prefix of prefixes) {
        checks.push(check(`${prefix} is refused`, (await validate(prefix)).length > 0, prefix));
        checks.push(check(`${prefix}/x is refused`, (await validate(`${prefix}/x`)).length > 0, prefix));
        checks.push(
          same(
            `${prefix}x is allowed`,
            (await validate(`${prefix}x/y`)).map((issue) => issue.code),
            [],
          ),
        );
      }
      checks.push(
        same(
          "an ordinary path is allowed",
          (await validate("/verify-skill/hook")).map((issue) => issue.code),
          [],
        ),
      );
      await ctx.verify("reserved prefixes", checks);
    },
  },
];

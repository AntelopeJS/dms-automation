import { same } from "../../auto.mjs";
import { MODULE, read } from "./package-files.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */

export const runJourneys = [
  {
    id: "the-module-skill-webhook-prefixes-are-refused",
    integration: true,
    title: "the module skill lists the five reserved webhook prefixes (/api, /auth, /dms, /modules, /settings)",
    entryPoint: "skills/dms-automation/SKILL.md",
    async run(/** @type {Ctx} */ ctx) {
      const skill = read(ctx, `${MODULE}/skills/dms-automation/SKILL.md`);
      const prefixes = [...(/start with ([^;.]+)/.exec(skill)?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      await ctx.verify("reserved prefixes", [same("the skill lists five prefixes", prefixes, ["/api", "/auth", "/dms", "/modules", "/settings"])]);
    },
  },
];

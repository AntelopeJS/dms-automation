import { auto, pick } from "../../auto.mjs";
import { withEachConfig } from "../../procs.mjs";

/** @typedef {import("../../auto.mjs").Ctx} Ctx */

/**
 * The origin webhooks are shown on, as the Library and the Builder read it.
 *
 * @param {Ctx} ctx The journey
 * @returns {Promise<{ url: unknown, configured: unknown, status: number | null }>} The answer
 */
export async function webhookBase(ctx) {
  const answer = await auto(ctx, "the webhook base", "GET", "/library/webhook-base");
  return { url: pick(answer.body, "url"), configured: pick(answer.body, "configured"), status: answer.status };
}

/**
 * Runs `body` with each `apiBaseUrl` setting (`default`, `empty` or a URL, see `VERIFY_AUTO_API_BASE_URL`) in force.
 *
 * @param {Ctx} ctx The journey
 * @param {string[]} settings The settings, one backend start each
 * @param {(setting: string) => Promise<void>} body What to do with each setting in force
 * @returns {Promise<void>}
 */
export async function withApiBase(ctx, settings, body) {
  await withEachConfig(
    ctx,
    settings.map((setting) => ({ VERIFY_AUTO_API_BASE_URL: setting })),
    (env) => body(env.VERIFY_AUTO_API_BASE_URL),
  );
}

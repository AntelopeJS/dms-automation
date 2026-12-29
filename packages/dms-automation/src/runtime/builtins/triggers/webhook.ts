import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import {
  Controller,
  getRegisteredRouteHandlers,
  HTTPResult,
  ReadBody,
  RegisterRoute,
  type RequestContext,
  type RouteHandler,
  routesProxy,
} from "@antelopejs/interface-api";
import type {
  TriggerType,
  JsonObject,
} from "@antelopejs/interface-dms-automation";
import { TriggerArmError } from "../../armErrors";
import type { ConfigProblem } from "../../validate";
import { type DataValue, parseJsonText } from "../../../types/dataValue";
import { isString } from "../../../types/guards";

interface WebhookConfig {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
  secret?: string;
}

type WebhookOutput = {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string | string[]>;
  body: DataValue;
  params: Record<string, string>;
};

interface WebhookHandle {
  routeId: string;
}

const DEFAULT_METHOD = "POST";

/** The header a call carries the webhook's secret in. */
const SECRET_HEADER = "x-webhook-secret";
const MIN_SECRET_LENGTH = 16;
/** Visible ASCII: what a header value carries unchanged. */
const SECRET_PATTERN = /^[\x21-\x7e]+$/;

/**
 * A webhook without a secret answers anyone: it must never shadow a
 * route of the server's API or of the DMS. These prefixes are refused even
 * before their routes are registered; any other registered route is found in
 * the router (see webhookRouteConflict).
 */
const RESERVED_PREFIXES = ["/api", "/auth", "/dms", "/modules", "/settings"];
/** Letters, digits, `-._~`, `/` between segments and `:` for route parameters. */
const PATH_PATTERN = /^\/[A-Za-z0-9._~:/-]*$/;
const UNSAFE_SEGMENTS = /\/\/|(^|\/)\.\.?(\/|$)/;

/**
 * Whether the router refuses a segment holding a `:param`: a name ends only at
 * a separator such as `-`, and `~` cannot stand beside one.
 */
function isUnreadable(segment: string): boolean {
  return (
    segment.includes(":") &&
    !segment.startsWith("::") &&
    (segment.includes("~") || /:[A-Za-z0-9]*:/.test(segment))
  );
}

function isReserved(path: string): boolean {
  const lower = path.toLowerCase();
  return RESERVED_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}/`),
  );
}

/** Why a webhook path cannot be served, or undefined when it can. */
export function webhookPathProblem(path: DataValue): ConfigProblem | undefined {
  const value = isString(path) ? path.trim() : "";
  if (!PATH_PATTERN.test(value) || UNSAFE_SEGMENTS.test(value)) {
    return {
      code: "webhookPathInvalid",
      params: { path: value },
      message: `webhook path must start with "/" and use only letters, digits and - . _ ~ : / (got ${JSON.stringify(path ?? "")})`,
    };
  }
  const unreadable = value.split("/").find(isUnreadable);
  if (unreadable !== undefined) {
    return {
      code: "webhookPathParameterInvalid",
      params: { segment: unreadable },
      message: `webhook path segment "${unreadable}" cannot be read: separate two parameters with - . or _ and use no ~ beside one`,
    };
  }
  if (isReserved(value)) {
    return {
      code: "webhookPathReserved",
      params: { path: value },
      message: `webhook path ${value} is reserved for the API`,
    };
  }
  return undefined;
}

/** A `:name` that a `-` or `_` ends in the middle of a word, and what follows it. */
const CUT_PARAMETER = /:([A-Za-z0-9]+)([-_][A-Za-z0-9].*)$/;

/**
 * A parameter named with a `-` or `_`, which the router ends there: `:order_id`
 * is `:order` followed by the text `_id`, so it answers `/42_id` and not `/42`.
 */
export function webhookParameterCut(path: string): ConfigProblem | undefined {
  for (const segment of path.split("/")) {
    const [, name, rest] = CUT_PARAMETER.exec(segment) ?? [];
    if (name === undefined || rest === undefined) continue;
    return {
      code: "webhookParameterCut",
      params: { segment, name, rest },
      message: `"${segment}" only matches a segment ending in "${rest}": a parameter name has only letters and digits`,
    };
  }
  return undefined;
}

/** Why a webhook cannot use a secret, or undefined when it can or has none. */
function webhookSecretProblem(secret: DataValue): ConfigProblem | undefined {
  if (secret === undefined || secret === null || secret === "") {
    return undefined;
  }
  if (
    isString(secret) &&
    secret.length >= MIN_SECRET_LENGTH &&
    SECRET_PATTERN.test(secret)
  ) {
    return undefined;
  }
  return {
    code: "webhookSecretInvalid",
    params: { min: MIN_SECRET_LENGTH },
    message: `webhook secret must have at least ${MIN_SECRET_LENGTH} characters, only unaccented letters, digits and punctuation, without spaces`,
  };
}

const digestOf = (text: string) => createHash("sha256").update(text).digest();

/** Whether a call carries `secret`, compared in constant time. */
function carriesSecret(headers: IncomingHttpHeaders, secret: string): boolean {
  const sent = headers[SECRET_HEADER];
  return isString(sent) && timingSafeEqual(digestOf(sent), digestOf(secret));
}

/**
 * The route a webhook config answers on, as two webhooks compare: the method,
 * and the path without its trailing slash.
 */
export function webhookRouteOf(config: JsonObject | undefined) {
  const configuredMethod = config?.method;
  const configuredPath = config?.path;
  const method = isString(configuredMethod) ? configuredMethod : DEFAULT_METHOD;
  const path = isString(configuredPath) ? configuredPath.trim() : "";
  return { method, path: path.length > 1 ? path.replace(/\/+$/, "") : path };
}

/**
 * The ids of the routes this module's webhooks registered: the save check
 * leaves them out (a procedure's armed webhook is not a conflict with
 * itself), while arming counts them (two webhooks on one route are refused
 * when the second arms).
 */
const armedRoutes = new Set<string>();

const segmentsOf = (path: string) => path.split("/").filter(Boolean);

/** `segments` with a catch-all (`::rest`) standing for as many as make `length`. */
function spreadTo(segments: string[], length: number): string[] {
  const at = segments.findIndex((segment) => segment.startsWith("::"));
  const covered = length - segments.length + 1;
  if (at === -1 || covered < 1) return segments;
  return segments.flatMap((segment, i) =>
    i === at ? Array.from({ length: covered }, () => ":") : [segment],
  );
}

/** Whether two route paths match the same requests (`:param` matches any). */
function pathsOverlap(a: string, b: string): boolean {
  const left = spreadTo(segmentsOf(a), segmentsOf(b).length);
  const right = spreadTo(segmentsOf(b), left.length);
  return (
    left.length === right.length &&
    left.every((segment, i) => {
      const other = right[i] ?? "";
      return (
        segment === other || segment.startsWith(":") || other.startsWith(":")
      );
    })
  );
}

/**
 * The route already registered on the server (a controller of the DMS, of a
 * module, or another webhook) that answers the same requests, as a problem:
 * the webhook would shadow it, or never be called.
 */
export function webhookRouteConflict(
  method: string,
  path: string,
  ownRouteIds: ReadonlySet<string> = new Set(),
): ConfigProblem | undefined {
  const verb = method.toUpperCase();
  const taken = getRegisteredRouteHandlers().some(
    ({ id, handler }) =>
      !ownRouteIds.has(id) &&
      handler.mode === "handler" &&
      [verb, "ANY", "ALL", "*"].includes(handler.method.toUpperCase()) &&
      pathsOverlap(handler.location, path),
  );
  if (!taken) return undefined;
  return {
    code: "webhookRouteTaken",
    params: { method: verb, path },
    message: `${verb} ${path} already answers for another route of the server`,
  };
}

/** An armed webhook of a procedure: its settings, and whose it is. */
export interface ArmedWebhook {
  config: JsonObject;
  procedure: string;
}

/**
 * A webhook refused for a route another procedure's webhook already holds,
 * reworded to name that procedure (the router knows routes, not
 * procedures). Any other refusal is returned as it is.
 */
export function namedRouteConflict(
  problem: ConfigProblem,
  config: JsonObject,
  armed: Iterable<ArmedWebhook>,
): ConfigProblem {
  if (problem.code !== "webhookRouteTaken") return problem;
  const { method, path } = webhookRouteOf(config);
  for (const other of armed) {
    const route = webhookRouteOf(other.config);
    if (route.method !== method || !pathsOverlap(route.path, path)) continue;
    return {
      code: "webhookPathTaken",
      params: { method, path, procedure: other.procedure },
      message: `${method} ${path} already answers for the procedure "${other.procedure}"`,
    };
  }
  return problem;
}

/** The routes of this module's armed webhooks. */
export function armedWebhookRouteIds(): ReadonlySet<string> {
  return armedRoutes;
}

/** Why a webhook's settings cannot arm, or undefined when they can. */
export function webhookConfigProblem(
  config: JsonObject,
  ownRouteIds?: ReadonlySet<string>,
): ConfigProblem | undefined {
  const { method, path } = webhookRouteOf(config);
  return (
    webhookPathProblem(config.path) ??
    webhookSecretProblem(config.secret) ??
    webhookRouteConflict(method, path, ownRouteIds)
  );
}

/** A query string or a form, a key given several times read as a list. */
export function fieldsOf(params: URLSearchParams) {
  return Object.fromEntries(
    [...new Set(params.keys())].map((key) => {
      const values = params.getAll(key);
      return [key, values.length > 1 ? values : (values[0] ?? "")];
    }),
  );
}

/** The body as JSON, a decoded form, or the raw text. */
function parseBody(text: string, contentType: string | undefined): DataValue {
  if (
    contentType?.toLowerCase().includes("application/x-www-form-urlencoded")
  ) {
    return fieldsOf(new URLSearchParams(text));
  }
  try {
    return parseJsonText(text);
  } catch {
    return text;
  }
}

/** The controller every webhook route registers under: a route armed at run time has no class of its own. */
const WebhookController = Controller("");

export const webhookTrigger: TriggerType<WebhookConfig, WebhookOutput> = {
  id: "webhook",
  name: "$dms_automation.types.webhook.name",
  description: "$dms_automation.types.webhook.description",
  icon: "i-ph-webhooks-logo",
  cluster: "replicated",
  configSchema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Path to register, e.g. /webhooks/my-event",
      },
      method: {
        type: "string",
        enum: ["GET", "POST", "PUT", "DELETE", "PATCH"],
        default: DEFAULT_METHOD,
      },
      secret: {
        type: "string",
        description: "$dms_automation.types.webhookFields.secret",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      method: { type: "string" },
      headers: { type: "object" },
      query: { type: "object" },
      body: {},
      params: { type: "object" },
    },
  },
  async activate(config, emit) {
    const { method, path } = webhookRouteOf({ ...config });
    const problem = webhookConfigProblem({ ...config });
    if (problem) throw new TriggerArmError(problem);
    const { secret } = config;

    const handler: RouteHandler = {
      mode: "handler",
      method,
      location: path,
      parameters: [{ provider: (ctx) => ctx, modifiers: [] }],
      properties: {},
      controller: WebhookController,
      callback: async (ctx: RequestContext) => {
        const headers = { ...ctx.rawRequest.headers };
        if (secret) {
          if (!carriesSecret(headers, secret)) {
            return new HTTPResult(401, { error: "invalid webhook secret" });
          }
          delete headers[SECRET_HEADER];
        }
        const buf = await ReadBody(ctx);
        const body =
          buf.length > 0
            ? parseBody(buf.toString("utf8"), headers["content-type"])
            : undefined;

        emit({
          method: ctx.rawRequest.method ?? method,
          headers,
          query: fieldsOf(ctx.url.searchParams),
          body,
          params: ctx.routeParameters,
        });

        return new HTTPResult(200, { ok: true });
      },
    };

    const routeId = String(RegisterRoute(handler));
    armedRoutes.add(routeId);
    return { routeId } satisfies WebhookHandle;
  },
  async deactivate(h: WebhookHandle | undefined) {
    if (!h?.routeId) return;
    routesProxy.unregister(h.routeId);
    armedRoutes.delete(h.routeId);
  },
};

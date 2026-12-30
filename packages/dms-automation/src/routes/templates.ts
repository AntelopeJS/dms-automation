import {
  Controller,
  Delete,
  Get,
  HTTPResult,
  JSONBody,
  Parameter,
  Post,
  Put,
  type QueryValue,
} from "@antelopejs/interface-api";
import { GetModel } from "@antelopejs/interface-database-decorators";
import { AuthUserWithPermission } from "@antelopejs/interface-dms/guards";
import { AuthOwnerOnly, AuthRawUser } from "@antelopejs/interface-dms/auth";
import type { User } from "@antelopejs/interface-dms/auth/db";
import { z } from "zod";
import {
  AutomationTemplateModel,
  type AutomationTemplateRow,
  PLACING_FIELDS,
  type TemplateNesting,
  type TemplateUsage,
  templateInstancesOf,
} from "../db/models/automation_template.model";
import { parsedProcedures } from "../db/models/parsed_procedures.model";
import { ProcedureModel } from "../db/models/procedure.model";
import { BuilderPageController } from "../pages/builder";
import { TEMPLATES_TOPIC } from "../pages/library";
import { notifyTopic } from "../realtime";
import { parseGraphSafe } from "../runtime/describe";
import { forkTemplateInstances } from "../runtime/resolveSubgraph";
import { runsDiffer } from "../runtime/graphVersion";
import { subscriptions } from "../runtime/subscriptions";
import { sentinelProblems, validateGraph } from "../runtime/validate";
import { findTemplateRefCycle } from "../runtime/validateTemplate";
import { DATABASE_NAME } from "../types/constants";
import type { Paginated } from "../types/pagination";
import { groupPortSchema, procedureGraphSchema } from "./graphSchema";
import { API_MESSAGES, namedFields, pageParams, parseBody } from "./requests";
import type { DataValue } from "../types/dataValue";

/** An Iconify name, `i-<set>-<icon>`; empty keeps the default icon. */
const ICON_PATTERN = /^i-[a-z0-9]+-[a-z0-9-]+$/;

const templateBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  icon: z
    .string()
    .regex(ICON_PATTERN, "expected an icon name like i-ph-package")
    .or(z.literal(""))
    .optional(),
  ports: z.array(groupPortSchema).superRefine((ports, ctx) => {
    const seen = new Set<string>();
    for (const [index, port] of ports.entries()) {
      const key = `${port.direction}/${port.kind}/${port.name}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `duplicate port ${key}`,
        });
      }
      seen.add(key);
    }
  }),
  subgraph: procedureGraphSchema,
  /** The `updated_at` the edit was made on; without it, the save overwrites. */
  expectedUpdatedAt: z.iso.datetime().optional(),
});

/**
 * Templates are few and every caller wants them all (the library, the
 * builder's palette), so a page holds up to 1000 of them by default.
 */
const TEMPLATE_PAGE_SIZES = { defaultSize: 1000, maxSize: 1000 };

/**
 * A template's graph is a group's: a run enters it by its input node and leaves
 * by its output node, and fails before its first step without them.
 */
function parseTemplateBody(body: DataValue) {
  const data = parseBody(templateBodySchema, body);
  const verdict = validateGraph(data.subgraph);
  if (!verdict.ok) {
    throw new HTTPResult(400, {
      error: "invalid graph",
      issues: verdict.errors,
    });
  }
  const problems = sentinelProblems(data.subgraph, data.name);
  if (problems.length > 0) {
    throw new HTTPResult(400, {
      error: "invalid graph",
      issues: problems.map((p) => p.message),
    });
  }
  return data;
}

/** The 409 of a save made on a template written since it was read. */
function staleTemplate(): HTTPResult {
  return new HTTPResult(409, {
    error: "stale",
    message: `${API_MESSAGES}.staleTemplate`,
    code: "stale",
  });
}

async function loadTemplate(id: string): Promise<AutomationTemplateRow> {
  const template = await GetModel(
    AutomationTemplateModel,
    DATABASE_NAME,
  ).getById(id);
  if (!template) {
    throw new HTTPResult(404, { error: `template "${id}" not found` });
  }
  return template;
}

/**
 * How many procedures and other templates place each template, via a single
 * scan of both (avoids N round-trips through `findUsages`). An owner placing
 * a template twice counts once, as the library's catalogs count procedures.
 */
async function computeUsageCounts(
  templates: AutomationTemplateRow[],
): Promise<Map<string, number>> {
  const procedures = await parsedProcedures();
  const graphs = [
    ...templates.map((t) => t.subgraph),
    ...procedures.flatMap(({ graph }) => graph ?? []),
  ];
  const counts = new Map<string, number>();
  for (const graph of graphs) {
    const placed = new Set<string>();
    for (const { node } of templateInstancesOf(graph)) {
      placed.add(node.templateId);
    }
    for (const id of placed) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Where a template is placed: in procedures, and in other templates. */
type TemplateUsages = {
  procedures: TemplateUsage[];
  templates: TemplateNesting[];
};

async function usagesOf(id: string): Promise<TemplateUsages> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  const [procedures, templates] = await Promise.all([
    templateModel.findUsages(id),
    templateModel.findNestings(id),
  ]);
  return { procedures, templates };
}

function usageTotal(usages: TemplateUsages): number {
  return usages.procedures.length + usages.templates.length;
}

/** 409 when another of the `templates` already has this name, whatever its case. */
function assertNameFree(
  templates: AutomationTemplateRow[],
  name: string,
  exceptId?: string,
): void {
  const wanted = name.toLocaleLowerCase();
  const taken = templates.some(
    (t) => t._id !== exceptId && t.name.trim().toLocaleLowerCase() === wanted,
  );
  if (taken) {
    throw new HTTPResult(409, {
      error: `a template named "${name}" already exists`,
      code: "name-taken",
    });
  }
}

/**
 * Turn the instances of `template` placed in procedures into local groups
 * holding a copy of its graph, bumping each procedure's version and revision.
 */
async function forkProcedures(
  usages: TemplateUsage[],
  template: AutomationTemplateRow,
): Promise<void> {
  const procedureModel = GetModel(ProcedureModel, DATABASE_NAME);
  for (const procedureId of new Set(usages.map((u) => u.procedureId))) {
    const procedure = await procedureModel.get(procedureId);
    const graph = procedure && parseGraphSafe(procedure.graph);
    if (!procedure || !graph || forkTemplateInstances(graph, template) === 0) {
      continue;
    }
    await procedureModel.update(procedureId, {
      graph: JSON.stringify(graph),
      version: procedure.version + 1,
      revision: procedure.revision + 1,
      updated_at: new Date(),
    });
  }
}

/**
 * Turn the instances of `template` that other templates place into local
 * groups holding a copy of its graph, so those templates keep working once it
 * is gone.
 */
async function forkNestings(
  nestings: TemplateNesting[],
  template: AutomationTemplateRow,
): Promise<void> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  for (const hostId of new Set(nestings.map((n) => n.templateId))) {
    const host = await templateModel.getById(hostId);
    if (!host || forkTemplateInstances(host.subgraph, template) === 0) {
      continue;
    }
    await templateModel.updateById(hostId, { subgraph: host.subgraph });
    await subscriptions.onTemplateChange(hostId);
  }
}

interface TemplateWithUsage extends AutomationTemplateRow {
  usageCount: number;
}

/** Result of DELETE /templates/:id — the removed id and how many usages forked. */
interface RemoveTemplateResult {
  _id: string;
  forked: number;
}

@AuthOwnerOnly()
export class TemplatesController extends Controller(
  "/api/automation/templates",
) {
  /**
   * A page of the templates, the last edited first. `fields` keeps only the
   * fields it names (see `PLACING_FIELDS`), and reads no graph.
   */
  @Get("")
  async list(
    @AuthRawUser() _user: User,
    @Parameter("page", "query") page?: QueryValue,
    @Parameter("limit", "query") limit?: QueryValue,
    @Parameter("fields", "query") fields?: QueryValue,
  ): Promise<Paginated<Partial<TemplateWithUsage>>> {
    const query = pageParams(page, limit, TEMPLATE_PAGE_SIZES);
    const kept = fields && namedFields(fields, PLACING_FIELDS);
    const start = query.page * query.limit;
    const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
    if (kept) {
      const placeable = await templateModel.listPlaceable();
      return {
        results: placeable
          .slice(start, start + query.limit)
          .map((t) =>
            Object.fromEntries(kept.map((field) => [field, t[field]])),
          ),
        total: placeable.length,
        ...query,
      };
    }
    const all = await templateModel.listAll(["updated_at", "desc"]);
    const usageCounts = await computeUsageCounts(all);
    return {
      results: all.slice(start, start + query.limit).map((t) => ({
        ...t,
        usageCount: usageCounts.get(t._id) ?? 0,
      })),
      total: all.length,
      ...query,
    };
  }

  @Get("/:id")
  async getOne(
    @AuthRawUser() _user: User,
    @Parameter("id", "param") id: string,
  ): Promise<AutomationTemplateRow> {
    return await loadTemplate(id);
  }

  @Post("")
  async create(
    @AuthUserWithPermission(BuilderPageController) _user: User,
    @JSONBody() body: DataValue,
  ): Promise<AutomationTemplateRow> {
    const data = parseTemplateBody(body);
    const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
    assertNameFree(await templateModel.listAll(), data.name);
    const created = await templateModel.create({
      name: data.name,
      description: data.description ?? "",
      icon: data.icon ?? "",
      ports: data.ports,
      subgraph: data.subgraph,
    });
    await subscriptions.onTemplateChange(created._id, false);
    notifyTopic(TEMPLATES_TOPIC, "created", { id: created._id });
    return created;
  }

  @Put("/:id")
  async update(
    @AuthUserWithPermission(BuilderPageController) _user: User,
    @Parameter("id", "param") id: string,
    @JSONBody() body: DataValue,
  ): Promise<AutomationTemplateRow> {
    const data = parseTemplateBody(body);
    const existing = await loadTemplate(id);
    const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
    const templates = await templateModel.listAll();
    assertNameFree(templates, data.name, id);
    const cycle = findTemplateRefCycle(
      id,
      data.subgraph,
      new Map(templates.map((t) => [t._id, t])),
    );
    if (cycle) {
      throw new HTTPResult(400, {
        error: "template reference cycle",
        cycle,
      });
    }
    const { expectedUpdatedAt } = data;
    const expected = expectedUpdatedAt
      ? new Date(expectedUpdatedAt)
      : undefined;
    const updated = await templateModel.updateById(
      id,
      {
        name: data.name,
        description: data.description ?? "",
        icon: data.icon ?? "",
        ports: data.ports,
        subgraph: data.subgraph,
      },
      expected,
    );
    if (!updated) throw staleTemplate();
    await subscriptions.onTemplateChange(
      id,
      runsDiffer(existing.subgraph, data.subgraph),
    );
    notifyTopic(TEMPLATES_TOPIC, "updated", { id });
    return updated;
  }

  /**
   * Delete a template. One still in use is refused (409) unless `force` is
   * given, which turns each usage into a local group first.
   *
   * Forking rewrote those procedures' graphs in the DB. Propagate a
   * procedure change so this instance AND peers refresh their live
   * graph for the forked procedures.
   *
   * A usage left behind would fail its procedure at the next run, with the
   * template's graph gone: keep the template, and name what is left.
   */
  @Delete("/:id")
  async remove(
    @AuthUserWithPermission(BuilderPageController) _user: User,
    @Parameter("id", "param") id: string,
    @Parameter("force", "query") force?: QueryValue,
  ): Promise<RemoveTemplateResult> {
    const existing = await loadTemplate(id);
    const usages = await usagesOf(id);
    const forced = force === "1" || force === "true";
    if (usageTotal(usages) > 0 && !forced) {
      throw new HTTPResult(409, {
        error: "template has usages; pass ?force=1 to fork them",
        code: "in-use",
        ...usages,
      });
    }
    if (forced) {
      await forkProcedures(usages.procedures, existing);
      await forkNestings(usages.templates, existing);
      if (usages.procedures.length > 0) {
        await subscriptions.onProcedureChange();
      }
    }
    const left = await usagesOf(id);
    if (usageTotal(left) > 0) {
      throw new HTTPResult(409, {
        error:
          "some usages could not be turned into local groups; the template was kept",
        code: "fork-incomplete",
        ...left,
      });
    }
    await GetModel(AutomationTemplateModel, DATABASE_NAME).delete(id);
    await subscriptions.onTemplateDelete(id);
    notifyTopic(TEMPLATES_TOPIC, "deleted", { id });
    return { _id: id, forked: forced ? usageTotal(usages) : 0 };
  }

  @Get("/:id/usages")
  async usages(
    @AuthRawUser() _user: User,
    @Parameter("id", "param") id: string,
  ): Promise<TemplateUsages> {
    await loadTemplate(id);
    return await usagesOf(id);
  }
}

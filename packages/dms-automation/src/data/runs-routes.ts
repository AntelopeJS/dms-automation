import {
  Context,
  HTTPResult,
  MultiParameter,
  Parameter,
  type RequestContext,
} from "@antelopejs/interface-api";
import { GetMetadata } from "@antelopejs/interface-core";
import {
  type DataControllerInstance,
  GetDataControllerMeta,
} from "@antelopejs/interface-data-api";
import { Parameters, Query } from "@antelopejs/interface-data-api/components";
import { GetModel } from "@antelopejs/interface-database-decorators";
import { AuthUser } from "@antelopejs/interface-dms/auth";
import type { User } from "@antelopejs/interface-dms/auth/db";
import {
  DEFAULT_EXPORT_FORMAT,
  downloadExportJob,
  getExporter,
  getExportJobStatus,
  runExportJob,
} from "@antelopejs/interface-dms/base/export-jobs";
import { TableViewMeta } from "@antelopejs/interface-dms/base/table-view";
import { RoleModel, TenantMemberModel } from "@antelopejs/interface-dms/db";
import {
  GetEffectiveUserPermissions,
  GrantsEveryPermission,
  HasAnyPermission,
} from "@antelopejs/interface-dms/permissions";
import { getRequestTenantId } from "@antelopejs/interface-dms/request-tenant";
import { AssertTenantAccess } from "@antelopejs/interface-dms/tenant-access";
import {
  LISTED_FIELDS,
  type ListedField,
  procedureRuns,
  type RunRow,
} from "../db/models/procedure_run.model";
import {
  type ProcedureNow,
  proceduresNow,
} from "../db/models/procedures_now.model";
import { procedureRunsTableName } from "../db/tables/procedure_run.table";
import { findRun } from "../runtime/recentRuns";
import { batchEntries } from "./count-batch";
import {
  listRuns,
  matchOf,
  type ReadProcedures,
  readProceduresOnce,
} from "./runs-query";

const DEFAULT_PAGE_SIZE = 10;

const EXPORT_PAGE_SIZE = 1000;

/** The export jobs of the run list, told from those of other tables. */
const EXPORT_SCOPE = "dms-automation:runs";

const EXPORTED_FIELDS = [
  "startedAt",
  "procedureId",
  "procedureName",
  "triggerType",
  "status",
  "durationMs",
  "kind",
  "procedureVersion",
] as const satisfies readonly ListedField[];

/**
 * Lets through a member who holds the permission of a table view action, and
 * the platform owner alone when the table view does not offer it: what the
 * routes the DMS builds over a database table check.
 */
async function authorize(
  controller: DataControllerInstance,
  actionId: "list" | "view" | "export",
  ctx: RequestContext,
  user: User,
): Promise<void> {
  const tenantId = getRequestTenantId(ctx);
  await AssertTenantAccess(user._id, tenantId);
  const member = await GetModel(TenantMemberModel, tenantId).getByUser(
    user._id,
  );
  const permissions = await GetEffectiveUserPermissions(
    user,
    tenantId,
    member?.roleIds ?? [],
    GetModel(RoleModel, tenantId),
  );
  const [permissionId, ...others] = GetMetadata(
    controller.constructor,
    TableViewMeta,
  ).actionPermissionIds(actionId);
  if (permissionId === undefined) {
    if (GrantsEveryPermission(permissions)) return;
    throw new HTTPResult(403, {
      message: "$dms.refusals.permissions.action_declares_no_permission",
      params: { actionId },
    });
  }
  if (await HasAnyPermission(permissions, [permissionId, ...others])) return;
  throw new HTTPResult(403, {
    message: "$dms.refusals.permissions.missing_permission",
    params: { permissionId },
  });
}

/** {@link proceduresNow}, asking for each procedure once over all its calls. */
function proceduresNowOnce() {
  const known = new Map<string, ProcedureNow | undefined>();
  return async (ids: readonly string[]) => {
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      const found = await proceduresNow(unknown);
      for (const id of unknown) known.set(id, found.get(id));
    }
    return known;
  };
}

/** Runs as the columns read them, with what their procedures are now. */
async function rowsOf(
  controller: DataControllerInstance,
  runs: readonly RunRow[],
  readProcedures: ReturnType<typeof proceduresNowOnce> = proceduresNow,
) {
  const now = await readProcedures(
    runs.flatMap(({ procedureId }) => procedureId ?? []),
  );
  const meta = GetDataControllerMeta(controller);
  return await Promise.all(
    runs.map(async (run) => {
      const { triggerSummary, failedStep } = run;
      const procedure = now.get(run.procedureId ?? "");
      return await Query.ReadProperties(controller, meta, {
        ...run,
        triggerSummary: triggerSummary && { ...triggerSummary },
        failedStep: failedStep && { ...failedStep },
        procedureName: procedure?.name ?? run.procedureName,
        procedureCurrentVersion: procedure?.version,
      });
    }),
  );
}

/** When the table froze the rows it holds, which the DMS sends while a page is paused. */
function heldAt({ url }: RequestContext): Date | undefined {
  const held = new Date(url.searchParams.get("liveHeldAt") ?? "");
  return Number.isNaN(held.getTime()) ? undefined : held;
}

async function countRuns(
  controller: DataControllerInstance,
  ctx: RequestContext,
  procedures: ReadProcedures,
): Promise<number> {
  const filters = Parameters.ExtractFilters(
    ctx,
    GetDataControllerMeta(controller),
  );
  const search = ctx.url.searchParams.get("search");
  const match = await matchOf(
    { filters, search, startedBy: heldAt(ctx) },
    procedures,
  );
  return await procedureRuns.count(match);
}

async function listingOf(
  ctx: RequestContext,
  params: Parameters.ListParameters,
  ids: readonly string[],
  fields: readonly ListedField[],
  startedBy = heldAt(ctx),
) {
  const procedures = readProceduresOnce();
  const search = ctx.url.searchParams.get("search");
  const match = await matchOf({ ...params, search, startedBy }, procedures);
  if (ids.length > 0) {
    match.filter = [
      ...(match.filter ?? []),
      { field: "_id", op: "in", value: ids },
    ];
  }
  return await listRuns(match, params, fields);
}

/**
 * The routes of the run list. The runs are in the project's event store, not
 * in a table the DMS could read, so the list, its counters and its export are
 * read from there, over the same requests and behind the same permissions.
 */
export const runRoutes = {
  get: {
    method: "GET",
    args: [Context(), Parameters.Get(), AuthUser()],
    func: async function (
      this: DataControllerInstance,
      ctx: RequestContext,
      { id }: Parameters.GetParameters,
      user: User,
    ) {
      await authorize(this, "view", ctx, user);
      const run = await findRun(id);
      if (!run) throw new HTTPResult(404, { error: `run "${id}" not found` });
      const [row] = await rowsOf(this, [run]);
      return row;
    },
  },
  list: {
    method: "GET",
    args: [
      Context(),
      Parameters.List(),
      MultiParameter("ids", "query"),
      AuthUser(),
    ],
    func: async function (
      this: DataControllerInstance,
      ctx: RequestContext,
      params: Parameters.ListParameters,
      ids: string[],
      user: User,
    ) {
      await authorize(this, "list", ctx, user);
      const offset = params.offset || 0;
      const limit = params.limit || DEFAULT_PAGE_SIZE;
      const listing = await listingOf(ctx, params, ids, LISTED_FIELDS);
      const [total, page] = await Promise.all([
        listing.total(),
        listing.read(offset, limit),
      ]);
      return {
        results: await rowsOf(this, page),
        total,
        offset,
        limit,
      };
    },
  },
  count: {
    method: "GET",
    args: [Context(), AuthUser()],
    func: async function (
      this: DataControllerInstance,
      ctx: RequestContext,
      user: User,
    ) {
      await authorize(this, "list", ctx, user);
      return { total: await countRuns(this, ctx, readProceduresOnce()) };
    },
  },
  /** The counters of the tabs and of each day: one count per `query` value. */
  countBatch: {
    endpoint: "/count/batch",
    callback: {
      method: "GET",
      args: [Context(), MultiParameter("query", "query"), AuthUser()],
      func: async function (
        this: DataControllerInstance,
        ctx: RequestContext,
        entries: string[],
        user: User,
      ) {
        const queries = batchEntries(entries);
        await authorize(this, "list", ctx, user);
        const procedures = readProceduresOnce();
        return Object.fromEntries(
          await Promise.all(
            queries.map(async ({ id, params }) => {
              const url = new URL(ctx.url);
              url.search = params.toString();
              const total = await countRuns(this, { ...ctx, url }, procedures);
              return [id, total] as const;
            }),
          ),
        );
      },
    },
  },
  exportStart: {
    endpoint: "/export/start",
    callback: {
      method: "GET",
      args: [
        Context(),
        Parameters.List(),
        Parameter("format", "query"),
        Parameter("delivery", "query"),
        MultiParameter("ids", "query"),
        AuthUser(),
      ],
      func: async function (
        this: DataControllerInstance,
        ...[ctx, params, format, delivery, ids, user]: [
          RequestContext,
          Parameters.ListParameters,
          string | undefined,
          string | undefined,
          string[],
          User,
        ]
      ) {
        await authorize(this, "export", ctx, user);
        const exporter = await getExporter(format || DEFAULT_EXPORT_FORMAT);
        const headers = [...GetDataControllerMeta(this).pluck.export];
        const { jobId, extension } = await runExportJob({
          ctx,
          user,
          scope: EXPORT_SCOPE,
          filename: procedureRunsTableName,
          extension: exporter.extension,
          contentType: exporter.contentType,
          delivery,
          generate: async ({ localPath, reportProgress, signal }) => {
            const writer = exporter.createWriter(localPath);
            try {
              writer.writeHeaders(headers);
              const listing = await listingOf(
                ctx,
                params,
                ids,
                EXPORTED_FIELDS,
                new Date(),
              );
              const total = await listing.total();
              const readProcedures = proceduresNowOnce();
              let written = 0;
              for await (const page of listing.pages(total, EXPORT_PAGE_SIZE)) {
                signal.throwIfAborted();
                for (const row of await rowsOf(this, page, readProcedures)) {
                  writer.appendRow(headers, row);
                }
                written += page.length;
                await reportProgress(Math.floor((written / total) * 100));
              }
            } finally {
              writer.close();
            }
          },
        });
        return { jobId, format: format || DEFAULT_EXPORT_FORMAT, extension };
      },
    },
  },
  exportStatus: {
    endpoint: "/export/status/:exportId",
    callback: {
      method: "GET",
      args: [Context(), Parameter("exportId", "param"), AuthUser()],
      func: async function (
        this: DataControllerInstance,
        ctx: RequestContext,
        exportId: string,
        user: User,
      ) {
        await authorize(this, "export", ctx, user);
        const access = { scope: EXPORT_SCOPE };
        return await getExportJobStatus(ctx, user, exportId, access);
      },
    },
  },
  exportDownload: {
    endpoint: "/export/download/:exportId",
    callback: {
      method: "GET",
      args: [Context(), Parameter("exportId", "param"), AuthUser()],
      func: async function (
        this: DataControllerInstance,
        ctx: RequestContext,
        exportId: string,
        user: User,
      ) {
        await authorize(this, "export", ctx, user);
        await downloadExportJob(ctx, user, exportId, { scope: EXPORT_SCOPE });
      },
    },
  },
};

import { GetModel } from "@antelopejs/interface-database-decorators";
import { parseGraphSafe } from "../../runtime/describe";
import { DATABASE_NAME } from "../../types/constants";
import type { ProcedureGraph } from "../../types/graph";
import type { Procedure } from "../tables/procedure.table";
import {
  ProcedureModel,
  type ProcedureOrder,
  type ProcedureRow,
} from "./procedure.model";

export interface ParsedProcedure {
  procedure: ProcedureRow;
  /**
   * None when the stored graph cannot be read. Every reader gets the same
   * object, so none may change it.
   */
  graph: ProcedureGraph | undefined;
}

let lastRead = new Map<string, ParsedProcedure>();

function isSameWrite(a: ProcedureRow, b: ProcedureRow): boolean {
  return (
    a.revision === b.revision &&
    new Date(a.updated_at).getTime() === new Date(b.updated_at).getTime()
  );
}

export function parsedProcedure(stored: Procedure): ParsedProcedure {
  const { graph, ...procedure } = stored;
  const last = lastRead.get(stored._id);
  return last && isSameWrite(last.procedure, stored)
    ? { procedure, graph: last.graph }
    : { procedure, graph: parseGraphSafe(graph) };
}

/**
 * Every procedure with its graph parsed, the most recently updated first by
 * default.
 *
 * A graph is read and parsed again once its procedure has another revision or
 * update date, which every write of a graph moves on, on any instance.
 */
export async function parsedProcedures(
  order?: ProcedureOrder,
): Promise<ParsedProcedure[]> {
  const model = GetModel(ProcedureModel, DATABASE_NAME);
  const rows = await model.rows(order);
  const parsed = new Map<string, ParsedProcedure>();
  for (const procedure of rows) {
    const last = lastRead.get(procedure._id);
    if (last && isSameWrite(last.procedure, procedure)) {
      parsed.set(procedure._id, { procedure, graph: last.graph });
    }
  }
  const ids = rows.map(({ _id }) => _id);
  const written = await model.byIds(ids.filter((id) => !parsed.has(id)));
  for (const stored of written) parsed.set(stored._id, parsedProcedure(stored));
  lastRead = parsed;
  return ids.flatMap((id) => parsed.get(id) ?? []);
}

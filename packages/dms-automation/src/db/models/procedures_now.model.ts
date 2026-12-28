import { GetModel } from "@antelopejs/interface-database-decorators";
import { DATABASE_NAME } from "../../types/constants";
import { ProcedureModel } from "./procedure.model";
import { procedureRuns } from "./procedure_run.model";

/** What a run shows of its procedure. */
export interface ProcedureNow {
  /** Its name, the last one a run was stored with once it is gone. */
  name: string;
  /** Its version, the highest one of its runs once it is gone. */
  version?: number;
}

/**
 * What the runs of the procedures given show of them, or the runs of every
 * procedure. Read each time, so a rename and a new version show on the runs
 * already stored, which never change.
 */
export async function proceduresNow(
  procedureIds?: readonly string[],
): Promise<Map<string, ProcedureNow>> {
  const wanted = procedureIds && [...new Set(procedureIds)];
  const found = await GetModel(ProcedureModel, DATABASE_NAME).named(wanted);
  const now = new Map<string, ProcedureNow>(
    found.map(({ _id, name, version }) => [_id, { name, version }]),
  );
  const shown =
    wanted ?? (await procedureRuns.countByProcedure({})).map(([id]) => id);
  const gone = await procedureRuns.lastStored(
    shown.filter((id) => id && !now.has(id)),
  );
  return new Map([...gone, ...now]);
}

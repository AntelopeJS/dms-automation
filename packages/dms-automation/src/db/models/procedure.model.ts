import { BasicDataModel } from "@antelopejs/interface-database-decorators";
import { Procedure, proceduresTableName } from "../tables/procedure.table";

export class ProcedureModel extends BasicDataModel(
  Procedure,
  proceduresTableName,
) {
  /**
   * The enabled procedures, the oldest first: of those with the same webhook
   * path, the first to arm answers on it.
   */
  async listEnabled(): Promise<Procedure[]> {
    return await this.table
      .filter((doc) => doc.key("enabled").eq(true))
      .orderBy("created_at", "asc")
      .run();
  }

  /**
   * Apply `patch` only while the procedure is still at `revision`: of two
   * saves made on the same revision, the second finds it moved on. Returns
   * whether the patch was applied.
   */
  async updateAtRevision(
    id: string,
    revision: number,
    patch: Partial<Procedure>,
  ): Promise<boolean> {
    const updated = await this.table
      .filter((doc) =>
        doc.key("_id").eq(id).and(doc.key("revision").eq(revision)),
      )
      .update(patch)
      .run();
    return updated > 0;
  }

  /**
   * Clear who paused the procedures a member paused, found by their id. A
   * pause recorded by version 0.15.0 or earlier kept a name and no id, so
   * nothing tells whose it is: deleting any member clears it too. Returns how
   * many procedures changed.
   */
  async forgetPauser(userId: string): Promise<number> {
    return await this.table
      .filter((doc) =>
        doc
          .key("pausedById")
          .default("")
          .eq(userId)
          .or(
            doc
              .key("pausedById")
              .default("")
              .eq("")
              .and(doc.key("pausedBy").default("").ne("")),
          ),
      )
      .update({ pausedBy: null, pausedById: null })
      .run();
  }

  /**
   * The name and version of the procedures given that still exist, or of every
   * procedure.
   */
  async named(
    ids?: string[],
  ): Promise<Pick<Procedure, "_id" | "name" | "version">[]> {
    return await (ids ? this.table.getAll(ids) : this.table)
      .pluck("_id", "name", "version")
      .run();
  }

  /** Every procedure, the most recently updated first. */
  async newestFirst(): Promise<Procedure[]> {
    return await this.table.orderBy("updated_at", "desc").run();
  }

  /** Every procedure, by name. */
  async byName(): Promise<Procedure[]> {
    return await this.table.orderBy("name", "asc").run();
  }
}

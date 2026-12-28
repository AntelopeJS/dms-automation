import { AsyncResource } from "node:async_hooks";
import { HTTPResult } from "@antelopejs/interface-api";
import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type { JsonValue } from "@antelopejs/interface-dms-automation";
import type { BusMessage, ChangeMessage } from "../cluster/bus";
import * as bus from "../cluster/bus";
import { instanceId } from "../cluster/instance";
import { AutomationTemplateModel } from "../db/models/automation_template.model";
import type { ProcedureRun } from "../db/tables/procedure_run.table";
import { DATABASE_NAME } from "../types/constants";
import type { DataValue } from "../types/dataValue";
import type { ProcedureGraph } from "../types/graph";
import { MANUAL_TRIGGER_ID } from "./builtins/triggers/manual";
import {
  executeProcedure,
  findTriggerNode,
  noTriggerToRun,
  loadProcedure,
  parseStoredGraph,
} from "./runProcedure";
import {
  activationErrors,
  reconcile,
  useLeadershipSource as useLeader,
} from "./reconcile";
import { runningStep } from "./runCause";
import { dropRunsMentioning } from "./runStore";
import { type SerialQueue, serialQueue } from "./serialQueue";
import { type RealEffectStep, realEffectStepsOf } from "./sideEffects";
import { getTemplate, templateCache, templates } from "./templateCacheState";
import {
  bumpVersionOfUsages,
  disableInvalidUsages,
  forkUsage,
} from "./templateUsages";
import { handles, key, release, teardown } from "./triggerHandles";
import { withTimeout } from "./withTimeout";

/** Runs `op` in the async context of the last hydrate(), once one ran. */
let inBootContext = <T>(op: () => T): T => op();

/**
 * Serialize reconciles: a leadership transition, a route edit, and a bus
 * message can land near-simultaneously, and reconcile mutates the shared
 * handle map. Callers (route handlers, leadership promotion) get THIS
 * reconcile's real outcome. Tearing down the handles of an unregistered
 * trigger type goes through the same queue, so a reconcile queued after it
 * never sees them.
 *
 * Each operation runs in the async context of the last hydrate(), the
 * module's boot, never in its caller's: a step that enables a procedure
 * queues a reconcile, and a trigger armed in the step's context would read
 * that step as the origin of every event it emits later.
 */
const reconciles: SerialQueue = (() => {
  const queue = serialQueue();
  return {
    run: (op) => queue.run(() => inBootContext(op)),
    request: (op) => queue.request(() => inBootContext(op)),
  };
})();

/** Whether the template cache has to be read again before the next reconcile. */
let templatesStale = true;
/** Counts the template changes, so a list read across one is read again. */
let templateChanges = 0;

async function reconcileFresh(): Promise<void> {
  if (templatesStale) await hydrateTemplates();
  await reconcile();
}

function queueReconcile(): Promise<void> {
  return reconciles.run(reconcileFresh);
}

/**
 * How long shutdown waits for the pending reconciles before it returns; the
 * queued teardown still runs once they settle.
 */
const PENDING_RECONCILES_WAIT_MS = 2_000;

/** Tear every trigger handle down and forget its arm error. */
async function tearDownAll(): Promise<void> {
  for (const [k, entry] of handles) {
    await teardown(k, entry);
    release(k, entry);
  }
  activationErrors.clear();
}

/**
 * Whether hydrate() ran and the module has not stopped since: before it, the
 * database may not be ready and the boot reconcile arms everything anyway;
 * after the stop, the database may be gone and destroy() tears everything down.
 */
let hydrated = false;

/**
 * Reconcile this instance only (a type registration is local to it); a
 * burst of registrations (a module starting, a hot reload) shares one.
 */
function requestReconcile(reason: string): void {
  if (!hydrated) return;
  reconciles.request(reconcileFresh).catch((err: unknown) => {
    Logging.Error(`[dms-automation] reconcile after ${reason} failed:`, err);
  });
}

async function hydrateTemplates(): Promise<void> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  const changes = templateChanges;
  const all = await templateModel.listAll();
  if (changes !== templateChanges) return await hydrateTemplates();
  templateCache.clear();
  for (const t of all) {
    templateCache.set(t._id, t);
  }
  templatesStale = false;
}

/**
 * Disable the procedures a template change leaves invalid, then reconcile
 * trigger subscriptions so the live cache picks up the latest graph (and
 * drops handles for now-disabled procedures). One reconcile covers every
 * affected procedure — reconcile() rebuilds the full desired-handle map from
 * `listEnabled()`. Queued so it serializes with bus/leadership reconciles
 * against the shared handle map.
 */
async function revalidateProceduresUsingTemplate(
  templateId: string,
): Promise<void> {
  if (await disableInvalidUsages(templateId)) await queueReconcile();
}

/**
 * Refresh this instance's template cache for a created/updated template.
 * Drops the entry if the row vanished between write and refresh, so executor
 * calls fail loudly rather than serving stale data. Shared by the local
 * onTemplateChange hook and the bus replay path.
 */
async function refreshTemplateCache(id: string): Promise<void> {
  const templateModel = GetModel(AutomationTemplateModel, DATABASE_NAME);
  const t = await templateModel.getById(id);
  if (t) {
    templateCache.set(id, t);
  } else {
    templateCache.delete(id);
  }
}

/**
 * Apply a change to THIS instance's live state. The single source of truth for
 * what each change kind means locally, shared by the route hooks (via
 * notifyChange) and the bus replay path (onBusMessage) so the two can never
 * drift. For templates the cache is refreshed FIRST so re-validation of usages
 * sees the new shape (a removed port's now-invalid edge would otherwise be
 * missed); a delete drops the entry so dangling references fail validation and
 * auto-disable their consumer.
 * Per-kind cache update for a template change. "template-change" refreshes the
 * affected entry; "template-delete" drops it. Both then re-validate usages.
 */
const templateCacheUpdateByKind: Record<
  Exclude<ChangeMessage["kind"], "procedure">,
  (id: string) => Promise<void> | void
> = {
  "template-change": (id) => refreshTemplateCache(id),
  "template-delete": (id) => {
    templateCache.delete(id);
  },
};

async function applyChange(msg: ChangeMessage): Promise<void> {
  if (msg.kind === "procedure") {
    await queueReconcile();
    return;
  }
  templateChanges += 1;
  try {
    await templateCacheUpdateByKind[msg.kind](msg.id);
  } catch (err) {
    templatesStale = true;
    throw err;
  }
  await revalidateProceduresUsingTemplate(msg.id);
}

/**
 * Apply a change locally AND fan it out to peers. The one choke point every
 * mutation path goes through, so propagation can't be forgotten per call site.
 * Publish happens in `finally`: the route has already committed the change to
 * the DB before calling this, so peers must be told to reconcile even if THIS
 * instance's local apply throws (a local DB hiccup) — otherwise the cluster
 * diverges. A local failure still propagates to the caller after publishing.
 */
async function notifyChange(msg: ChangeMessage): Promise<void> {
  try {
    await applyChange(msg);
  } finally {
    await bus.publish(msg);
  }
}

export const subscriptions = {
  /**
   * Boot-time entry point. Loads every template into the in-memory cache so
   * the executor can resolve template-instance group nodes synchronously,
   * then reconciles trigger subscriptions from the enabled-procedure set.
   *
   * Once it ran, a trigger type registered late (a module starting after us)
   * re-arms the procedures waiting for it.
   *
   * Through the chain so a bus replay arriving during boot (the subscriber is
   * live before hydrate in redis mode) can't race this initial reconcile.
   */
  async hydrate(): Promise<void> {
    inBootContext = AsyncResource.bind(<T>(op: () => T): T => op());
    templatesStale = true;
    hydrated = true;
    await queueReconcile();
  },
  /**
   * Called from start() on EVERY boot, in both modes (before hydrate). Redis
   * mode points the leadership gate at the leader module's live lock state —
   * the single source of truth; memory mode injects `() => true` so the sole
   * instance is permanently leader. Re-setting it each boot keeps a restart
   * from inheriting a stale source.
   */
  useLeadershipSource(check: () => boolean): void {
    useLeader(check);
  },
  /**
   * Promotion hook: the leader module has already flipped its lock state to
   * held, so reconcile reads `amLeader() === true` and arms singletons. We let a
   * failure propagate (don't swallow): the leader module catches it, releases
   * the lock, and a fresh election retries — otherwise the cluster would have a
   * leader that never armed its singletons. No local flag to reset; leadership
   * lives in the leader module.
   */
  async onBecameLeader(): Promise<void> {
    await queueReconcile();
  },
  /**
   * The leader module has cleared its lock state, so reconcile now reads
   * `amLeader() === false` and deactivates singletons; replicated untouched.
   */
  async onLostLeadership(): Promise<void> {
    await queueReconcile();
  },
  async onProcedureChange(_procedureId?: string): Promise<void> {
    await notifyChange({ kind: "procedure" });
  },
  async onProcedureDelete(_procedureId: string): Promise<void> {
    await notifyChange({ kind: "procedure" });
  },
  /**
   * Called by the templates routes after a template is created or updated;
   * `isGraphChanged` tells an edit of what it runs from one of its name,
   * description, icon or layout, which leaves the versions as they are.
   */
  async onTemplateChange(id: string, isGraphChanged = true): Promise<void> {
    if (isGraphChanged) await bumpVersionOfUsages(id);
    await notifyChange({ kind: "template-change", id });
  },
  /**
   * Called by the templates routes after a template is deleted.
   *
   * IMPORTANT: the force-delete path in routes/templates.ts calls
   * `forkUsageToLocal` BEFORE this hook so the cache is still populated when
   * the fork helper does its lookup. See `forkUsageToLocal` below.
   */
  async onTemplateDelete(id: string): Promise<void> {
    await notifyChange({ kind: "template-delete", id });
  },
  /**
   * Wired as the bus subscriber in redis mode. Replays a peer's change locally
   * via the same applyChange path the local hooks use (so the two never drift),
   * minus the re-publish. The handler is invoked fire-and-forget
   * (`void onBusMessage(...)`), so it must never reject — a DB hiccup while
   * replaying a peer edit would otherwise surface as an unhandledRejection.
   * Failures are logged and dropped; the edit self-heals on the next reconcile.
   */
  async onBusMessage(msg: BusMessage): Promise<void> {
    if (msg.origin === instanceId) return;
    if (msg.kind === "member-deleted") {
      dropRunsMentioning(msg.identifiers);
      return;
    }
    try {
      await applyChange(msg);
    } catch (err) {
      Logging.Error("[dms-automation] bus replay failed:", msg, err);
    }
  },
  /** The changes peers published while the bus was down are lost: read them all. */
  onBusReconnect(): void {
    templateChanges += 1;
    templatesStale = true;
    requestReconcile("the bus reconnected");
  },
  /**
   * Convert a template-instance group node into a local group with its own
   * inline subgraph (a deep clone of the template's). Used by the DELETE
   * route's force-fork path to detach every usage before the template row is
   * removed.
   *
   * Order constraint: this MUST run while the template is still in the
   * cache. The DELETE route's loop runs this BEFORE `onTemplateDelete`, which
   * removes the cache entry. If the cache lookup fails, the fork is a no-op
   * — the route caller then proceeds with delete and the dangling reference
   * surfaces as a validation failure on next change (auto-disabling the
   * consumer).
   *
   * The instance may sit inside local groups: `groupPath` (the usage's, ids
   * outermost first) finds it there; without it, the first node with that id
   * at any depth is forked.
   */
  async forkUsageToLocal(
    procedureId: string,
    nodeId: string,
    groupPath?: readonly string[],
  ): Promise<void> {
    await forkUsage(procedureId, nodeId, groupPath, getTemplate);
  },
  /**
   * A trigger type was registered: arm the enabled procedures that wait for
   * it. Without this, a type registered after the boot reconcile (its module
   * started after ours, or was hot-reloaded) left them "not available" until
   * the next procedure change or restart.
   */
  onTriggerTypeRegistered(typeId: string): void {
    requestReconcile(`trigger type "${typeId}" registered`);
  },
  /**
   * A trigger type was unregistered: tear down each handle with its own
   * definition, then reconcile so its procedures report it gone, or re-arm
   * with the replacement. The teardown of the handles armed so far starts at
   * once: a module unregisters its types as it stops, and the core
   * invalidates its context right after, when its `deactivate` can no longer
   * run. A pass already running can have armed handles from both definitions
   * before the queued teardown starts.
   */
  async onTriggerTypeUnregistered(typeId: string): Promise<void> {
    for (const [k, entry] of handles) {
      if (entry.typeId === typeId) void teardown(k, entry);
    }
    await reconciles.run(async () => {
      for (const [k, entry] of handles) {
        if (entry.typeId !== typeId) continue;
        await teardown(k, entry);
        release(k, entry);
      }
    });
    requestReconcile(`trigger type "${typeId}" unregistered`);
  },
  async invokeManual(
    procedureId: string,
    payload?: JsonValue,
  ): Promise<string> {
    const procedure = await loadProcedure(procedureId);
    const graph = parseStoredGraph(procedure);
    const manualNode = graph.nodes.find(
      (n) => n.kind === "trigger" && n.typeId === MANUAL_TRIGGER_ID,
    );
    if (!manualNode) {
      throw new HTTPResult(400, {
        error: `procedure "${procedureId}" has no manual trigger node`,
      });
    }
    const run = await executeProcedure(
      procedure,
      graph,
      { triggerNodeId: manualNode.id, payload: payload },
      templates,
      { kind: "run", startedBy: runningStep() },
    );
    return run._id;
  },
  /**
   * Run the saved graph from any of its triggers (the manual one first, then
   * the first trigger) with a caller-given payload: "Run now" from the
   * builder, whatever starts the procedure. Called by a step (an action
   * calling `RunProcedure`), the run is caused by the step's run.
   */
  async runNow(
    procedureId: string,
    payload: DataValue,
    triggerNodeId?: string,
  ): Promise<ProcedureRun> {
    const procedure = await loadProcedure(procedureId);
    const graph = parseStoredGraph(procedure);
    const trigger = findTriggerNode(graph, triggerNodeId);
    if (!trigger) {
      throw noTriggerToRun(triggerNodeId, `procedure "${procedureId}"`);
    }
    return await executeProcedure(
      procedure,
      graph,
      { triggerNodeId: trigger.id, payload: payload },
      templates,
      { kind: "run", startedBy: runningStep() },
    );
  },
  /**
   * Run the procedure's saved graph again from the trigger and with the
   * payload of a stored run.
   */
  async rerun(
    procedureId: string,
    run: { _id: string; triggerNodeId: string; triggerPayload: DataValue },
  ): Promise<ProcedureRun> {
    const procedure = await loadProcedure(procedureId);
    const graph = parseStoredGraph(procedure);
    if (!findTriggerNode(graph, run.triggerNodeId)) {
      throw new HTTPResult(409, {
        error: "the trigger of this run is no longer in the procedure",
      });
    }
    return await executeProcedure(
      procedure,
      graph,
      { triggerNodeId: run.triggerNodeId, payload: run.triggerPayload },
      templates,
      { kind: "rerun", rerunOf: run._id },
    );
  },
  /**
   * Run a draft graph that is not saved. The run is stored as a `test` run so
   * it has a trace, and never counts in the health figures.
   */
  async testRun(
    procedureId: string,
    graph: ProcedureGraph,
    payload: DataValue,
    triggerNodeId?: string,
  ): Promise<ProcedureRun> {
    const procedure = await loadProcedure(procedureId);
    const trigger = findTriggerNode(graph, triggerNodeId);
    if (!trigger) throw noTriggerToRun(triggerNodeId, "the draft");
    return await executeProcedure(
      procedure,
      graph,
      { triggerNodeId: trigger.id, payload: payload },
      templates,
      { kind: "test" },
    );
  },
  /**
   * The steps a test run of this graph executes for real (see
   * `realEffectStepsOf`): what the user confirms before a test.
   */
  realEffectsOf(graph: ProcedureGraph): RealEffectStep[] {
    return realEffectStepsOf(graph, templates);
  },
  /**
   * Whether this instance holds a trigger of this procedure: a paused one
   * keeps its own when the reconcile after the pause failed.
   */
  isArmed(procedureId: string): boolean {
    return [...handles.values()].some((h) => h.procedureId === procedureId);
  },
  /**
   * Why a trigger of this procedure failed to arm on this instance (an invalid
   * cron, a webhook path already taken…), in English, or undefined when every
   * trigger it should run here is armed. Retried on every reconcile.
   * Prefer `armErrorOf(procedure)` (runtime/armErrors.ts): stored on the
   * procedure, translatable, and the same on every instance of a cluster.
   */
  activationErrorOf(procedureId: string): string | undefined {
    const prefix = key(procedureId, "");
    for (const [k, error] of activationErrors) {
      if (k.startsWith(prefix)) return error.message;
    }
    return undefined;
  },
  /**
   * @internal exposed for the `ModulesStopping` event and stop() in
   * src/index.ts. No trigger type change requests a reconcile until the next
   * hydrate(): the modules stopping with this one unregister their types
   * after their database may be gone, and a reconcile queued then fails on
   * the closed client or holds up the teardown of destroy(). The event fires
   * before the first module's stop(), which can run before ours.
   */
  stopReconciling(): void {
    hydrated = false;
  },
  /**
   * @internal exposed for destroy() in src/index.ts. Tears every handle down
   * at once, then again after every pending reconcile, so one that read
   * leadership before the stop cannot leave a handle armed. The second wait is
   * capped, so a reconcile that hangs cannot hang shutdown.
   *
   * @returns whether the second teardown finished within its cap
   */
  async _deactivateAll(): Promise<boolean> {
    hydrated = false;
    await tearDownAll();
    return withTimeout(
      reconciles.run(tearDownAll),
      PENDING_RECONCILES_WAIT_MS,
      "teardown after the pending reconciles",
    ).then(
      () => true,
      (err: unknown) => {
        Logging.Error("[dms-automation] shutdown:", err);
        return false;
      },
    );
  },
};

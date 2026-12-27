import type { ConfigProblem } from "./validate";
import { AsyncResource } from "node:async_hooks";
import { Logging } from "@antelopejs/interface-core/logging";
import { GetModel } from "@antelopejs/interface-database-decorators";
import type {
  JsonValue,
  ProcedureOrigin,
  TriggerType,
  JsonObject,
} from "@antelopejs/interface-dms-automation";
import { ProcedureModel } from "../db/models/procedure.model";
import type { Procedure } from "../db/tables/procedure.table";
import { DATABASE_NAME } from "../types/constants";
import { isDataRecord, parseJsonText } from "../types/dataValue";
import { parseGraph, type ProcedureGraph } from "../types/graph";
import {
  type ArmedWebhook,
  namedRouteConflict,
  webhookTrigger,
} from "./builtins/triggers/webhook";
import {
  type EnabledProcedure,
  TriggerArmError,
  storeArmErrors,
} from "./armErrors";
import { diff } from "./reconcileDiff";
import { registry } from "./registry";
import { schemaDefaults } from "./resolveInputs";
import { causingRunOf, type CausingRun, LoopStopped } from "./runCause";
import { executeProcedure } from "./runProcedure";
import { templates } from "./templateCacheState";
import {
  type Armed,
  configHashOf,
  handles,
  key,
  liveMeta,
  release,
  TRIGGER_OP_TIMEOUT_MS,
  teardown,
} from "./triggerHandles";
import { isTriggerTypeDisabled, refreshTypeSwitches } from "./typeSwitches";
import { withTimeout } from "./withTimeout";

/**
 * Why a desired trigger failed to arm on this instance, by key. Kept until the
 * trigger arms or is no longer desired, and written on the procedure after
 * each reconcile (storeArmErrors), so the procedures list can tell an enabled
 * procedure that will never start from a healthy one.
 */
export const activationErrors = new Map<string, ConfigProblem>();

/**
 * Leadership gate, read LIVE so there is a single source of truth. start()
 * sets it (via useLeadershipSource) on every boot: memory/standalone injects
 * `() => true`, so the sole instance activates every trigger; redis mode
 * injects the leader module's `isLeader`, so this reflects the actual lock
 * holder with no second copy to drift.
 */
let amLeader: () => boolean = () => true;

export function useLeadershipSource(check: () => boolean): void {
  amLeader = check;
}

/**
 * Whether a trigger type arms and fires on the leader only. Fails closed: a
 * type not explicitly "replicated" is singleton, so a mislabeled type can't
 * fan out to every instance.
 */
function leaderOnly(triggerType: TriggerType): boolean {
  return triggerType.cluster !== "replicated";
}

interface DesiredTrigger {
  typeId: string;
  configHash: string;
}

interface DesiredMeta {
  procedure: Procedure;
  graph: ProcedureGraph;
  nodeId: string;
  config: JsonObject;
  typeId: string;
}

interface DesiredTriggerSet {
  /** The enabled procedures whose graph could be read. */
  readable: EnabledProcedure[];
  desired: Map<string, DesiredTrigger>;
  desiredMeta: Map<string, DesiredMeta>;
}

/**
 * Build the desired trigger map (and the procedure/node metadata activation
 * needs) from the enabled procedures. Singleton triggers run only on the leader.
 * Followers omit them from the desired map, so the diff deactivates any they were
 * holding and never activates new ones. Replicated triggers are always desired.
 * Unregistered types fall through and are skipped at activation.
 */
function computeDesiredTriggers(
  enabled: Procedure[],
  leader: boolean,
): DesiredTriggerSet {
  const desired = new Map<string, DesiredTrigger>();
  const desiredMeta = new Map<string, DesiredMeta>();
  const readable: EnabledProcedure[] = [];
  for (const procedure of enabled) {
    const procedureId = procedure._id;
    let graph: ProcedureGraph;
    try {
      graph = parseGraph(procedure.graph);
    } catch (err) {
      Logging.Error(
        `[dms-automation] reconcile: skipping procedure "${procedureId}" — graph JSON parse failed:`,
        err,
      );
      continue;
    }
    readable.push({ procedure, graph });
    for (const node of graph.nodes) {
      if (node.kind !== "trigger") continue;
      const typeId = node.typeId;
      if (!typeId || isTriggerTypeDisabled(typeId)) continue;
      const triggerType = registry.getTrigger(typeId);
      if (triggerType && leaderOnly(triggerType) && !leader) continue;
      const k = key(procedureId, node.id);
      const config = {
        ...schemaDefaults(triggerType?.configSchema),
        ...node.config,
      };
      desired.set(k, { typeId, configHash: configHashOf(config) });
      desiredMeta.set(k, {
        procedure,
        graph,
        nodeId: node.id,
        config,
        typeId,
      });
    }
  }
  return { readable, desired, desiredMeta };
}

/**
 * Tear down stale handles first. Returns the keys whose teardown failed so the
 * activate pass skips re-arming them (a config change puts the same key in BOTH
 * lists — re-activating over a failed teardown would overwrite the kept handle
 * and orphan the still-armed old trigger).
 *
 * A handle whose teardown fails stays tracked so the NEXT reconcile retries
 * it rather than orphaning a possibly-still-armed trigger (a dropped-but-live
 * cron would double-fire alongside a new leader's, uncleaned by any
 * reconcile). It starts no run until a reconcile finds its trigger wanted
 * again as it was armed.
 */
async function deactivateStaleHandles(
  toDeactivate: Iterable<string>,
): Promise<Set<string>> {
  const failedDeactivate = new Set<string>();
  for (const k of toDeactivate) {
    const entry = handles.get(k);
    if (!entry) continue;
    if (!(await teardown(k, entry))) {
      entry.live.armed = false;
      failedDeactivate.add(k);
      continue;
    }
    release(k, entry);
  }
  return failedDeactivate;
}

/** The settings a handle was armed with: `configHash` is the JSON `configHashOf` wrote. */
function configOf(configHash: string): JsonObject {
  const config = parseJsonText(configHash);
  return isDataRecord(config) ? config : {};
}

/** The webhooks armed here, with the procedure each belongs to. */
function armedWebhooks(): ArmedWebhook[] {
  return [...handles]
    .filter(([, entry]) => entry.typeId === webhookTrigger.id)
    .map(([k, entry]) => ({
      config: configOf(entry.configHash),
      procedure: liveMeta.get(k)?.procedure.name ?? entry.procedureId,
    }));
}

/**
 * Don't re-arm a key whose old handle we just failed to tear down — that
 * would overwrite the kept handle. The next reconcile retries teardown first.
 */
async function activateNewHandles(
  toActivate: Iterable<string>,
  desiredMeta: Map<string, DesiredMeta>,
  failedDeactivate: Set<string>,
): Promise<void> {
  for (const k of toActivate) {
    if (failedDeactivate.has(k)) {
      const error = "its previous settings could not be released";
      activationErrors.set(k, {
        code: "armFailed",
        params: { error },
        message: error,
      });
      continue;
    }
    const meta = desiredMeta.get(k);
    if (!meta) continue;
    const triggerType = registry.getTrigger(meta.typeId);
    if (!triggerType) {
      Logging.Warn(
        `[dms-automation] trigger type "${meta.typeId}" not registered; skipping ${k}`,
      );
      activationErrors.set(k, {
        code: "unknownType",
        params: { type: meta.typeId },
        message: `trigger type "${meta.typeId}" is not available`,
      });
      continue;
    }
    const live: Armed = { armed: true };
    try {
      const disarm = await activateTrigger(triggerType, meta.config, k, live);
      handles.set(k, {
        disarm,
        typeId: meta.typeId,
        configHash: configHashOf(meta.config),
        procedureId: meta.procedure._id,
        nodeId: meta.nodeId,
        live,
      });
      activationErrors.delete(k);
    } catch (err) {
      live.armed = false;
      Logging.Error(
        `[dms-automation] failed to activate ${meta.typeId} for ${k}:`,
        err,
      );
      let armError: ConfigProblem;
      if (err instanceof TriggerArmError) {
        armError = err.problem;
      } else {
        const error = err instanceof Error ? err.message : String(err);
        armError = { code: "armFailed", params: { error }, message: error };
      }
      activationErrors.set(
        k,
        namedRouteConflict(armError, meta.config, armedWebhooks()),
      );
    }
  }
}

/**
 * Refresh the live procedure/graph for every desired subscription — including
 * those whose handle was reused. This is what makes graph edits take effect on
 * the next trigger fire without re-activating. Runs before anything is armed: a
 * webhook answers calls as soon as it is, while other triggers still arm.
 */
function refreshLiveMeta(desiredMeta: Map<string, DesiredMeta>): void {
  for (const [k, meta] of desiredMeta) {
    liveMeta.set(k, {
      procedure: meta.procedure,
      graph: meta.graph,
      nodeId: meta.nodeId,
    });
  }
}

/**
 * Snapshot leadership ONCE for the whole pass. Reading it per-node would let a
 * leadership flip mid-loop arm some singletons and skip others (a partial,
 * inconsistent set); a queued follow-up reconcile reconciles the new state.
 */
export async function reconcile(): Promise<void> {
  await refreshTypeSwitches();
  const procedureModel = GetModel(ProcedureModel, DATABASE_NAME);
  const enabled = await procedureModel.listEnabled();
  const leader = amLeader();

  const { readable, desired, desiredMeta } = computeDesiredTriggers(
    enabled,
    leader,
  );

  const current = new Map(
    [...handles].map(([k, v]) => [
      k,
      { typeId: v.typeId, configHash: v.configHash },
    ]),
  );
  const { toActivate, toDeactivate } = diff(current, desired);

  const stale = new Set(toDeactivate);
  for (const [k, entry] of handles) {
    if (stale.has(k)) continue;
    entry.live.armed = true;
    activationErrors.delete(k);
  }
  const failedDeactivate = await deactivateStaleHandles(toDeactivate);
  refreshLiveMeta(desiredMeta);
  await activateNewHandles(toActivate, desiredMeta, failedDeactivate);
  for (const k of activationErrors.keys()) {
    if (!desired.has(k)) activationErrors.delete(k);
  }
  await storeArmErrors(readable, desired, activationErrors);
}

/**
 * Activate a trigger with its `emit` bound to this module's context, where the
 * reconcile runs: the trigger's module calls `emit` from its own code, and a
 * run started in ITS context fails every interface call it makes (storing the
 * run included) as soon as that module unloads, a hot reload for one.
 *
 * Activate is bounded like deactivate: one that never settles would wedge the
 * whole serialized reconcile chain, a pending leadership-loss teardown
 * included. A timed-out activate counts as failed and is retried next pass
 * (trigger authors keep activate fast; see README), and the handle it still
 * resolves with is torn down.
 *
 * A singleton's `emit` drops a fire unless this instance leads at that
 * moment: between losing the lock and the reconcile that tears it down, or
 * while a stalled leader's lease has run out, a peer may already fire it.
 *
 * An `emit` called by a step of a run, in its async chain (an action whose
 * write fires an event of its module), starts a run caused by that one, unless
 * the chain of runs already ran the procedure too often: a loop between
 * procedures, through any module, stops there. The step is read before the
 * bound function switches to this module's context. An `emit` called outside
 * that chain (a change feed, a timer) hands back the origin its module kept
 * from the write, and the run is caused by that origin's run instead.
 *
 * Resolves with the trigger's teardown: its own type's `deactivate`, given
 * the handle its `activate` resolved with.
 */
async function activateTrigger(
  triggerType: TriggerType,
  config: JsonObject,
  liveKey: string,
  live: Armed,
): Promise<() => Promise<void>> {
  const singleton = leaderOnly(triggerType);
  const start = AsyncResource.bind((payload: JsonValue, cause?: CausingRun) => {
    if (!live.armed) return;
    if (singleton && !amLeader()) {
      Logging.Warn(
        `[dms-automation] singleton trigger ${liveKey} fired on an instance that does not lead; dropped`,
      );
      return;
    }
    const meta = liveMeta.get(liveKey);
    if (!meta) {
      Logging.Warn(
        `[dms-automation] trigger fired but no live meta for ${liveKey}; dropped`,
      );
      return;
    }
    void executeProcedure(
      meta.procedure,
      meta.graph,
      { triggerNodeId: meta.nodeId, payload },
      templates,
      { kind: "run", startedBy: cause },
    ).catch((err: unknown) => {
      if (err instanceof LoopStopped) return;
      Logging.Error("[dms-automation] procedure execution failed:", err);
    });
  });
  const emit = (payload: JsonValue, origin?: ProcedureOrigin) =>
    start(payload, causingRunOf(origin));
  const label = `activate ${triggerType.id} for ${liveKey}`;
  const activation = triggerType.activate(config, emit);
  try {
    const handle = await withTimeout(activation, TRIGGER_OP_TIMEOUT_MS, label);
    return () => triggerType.deactivate(handle);
  } catch (err) {
    activation
      .then((handle) => triggerType.deactivate(handle))
      .catch((lateErr: unknown) => {
        if (lateErr === err) return;
        Logging.Error(`[dms-automation] ${label} failed late:`, lateErr);
      });
    throw err;
  }
}

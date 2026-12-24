import { AsyncLocalStorage } from "node:async_hooks";
import {
  InterfaceFunction,
  RegisteringProxy,
} from "@antelopejs/interface-core";

/** A JSON scalar. */
export type JsonPrimitive = string | number | boolean | null;

/** A JSON value: what a node reads, returns, emits or logs. */
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;

/**
 * A JSON object. A key may hold `undefined` for a field left unset:
 * `JSON.stringify` leaves that key out, so the object still writes as JSON.
 * An array item is never `undefined`. Convert a `Date` to an ISO string and a
 * class instance to a plain object first. Declare your own object types with
 * `type`: an `interface` has no index signature, so TypeScript refuses it here.
 */
export type JsonObject = { [key: string]: JsonValue | undefined };

/**
 * A JSON Schema, as a node type declares its settings, inputs and outputs.
 * The keywords the builder and the runtime read are typed; any other keyword
 * (`additionalProperties`, `format`, an `x-` extension…) holds a JSON value.
 *
 * Keep it flat: the builder maps each property to a field and a port. The
 * runtime applies each property's `default` under the node's configured values.
 * The builder also checks a top-level `oneOf` or `anyOf` whose branches are
 * `required` lists: exactly one branch must be met with `oneOf`, at least one
 * with `anyOf`. A field counts as given when it has a value or a wire.
 */
export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: { [name: string]: JsonSchema };
  items?: JsonSchema;
  required?: string[];
  enum?: JsonValue[];
  default?: JsonValue;
  minimum?: number;
  maximum?: number;
  [keyword: string]: JsonValue | undefined;
}

/** The severity of an entry of a run's log. */
export type LogLevel = "info" | "warn" | "error";

/**
 * The run and the step an action executes in. It holds no tenant and no user:
 * procedures belong to the platform, and a schedule or a webhook has no
 * tenant. An action on tenant data takes a `tenantId` input, and validates and
 * authorizes the operation itself.
 */
export interface ExecutionCtx {
  procedureId: string;
  /**
   * The name of the procedure, as its author sees it in the builder. It is
   * the name the procedure has when the run starts. Older implementations
   * leave it out: fall back to {@link ExecutionCtx.procedureId}.
   */
  procedureName?: string;
  runId: string;
  nodeId: string;
  /**
   * True when the step runs in a test run (the builder's **Test run**, or a
   * re-run of one): a draft is being tried. An action that declares
   * `dryRun` is then simulated instead of executed, and any action (or the
   * code it calls) can tell a test from a real run. Older implementations
   * leave it out: read it as false.
   */
  dryRun?: boolean;
  /**
   * Emit a structured log entry into the current run record. The executor
   * binds this per-node so the entry is auto-tagged with the calling
   * nodeId / nodeKind. The run stores it, so never log a secret.
   */
  log(level: LogLevel, message: string, value?: JsonValue): void;
}

/**
 * The run whose step caused something: a write, an event, a queued job. A
 * plain JSON object, so a module can keep it with a pending change, a queued
 * job or a timer, persist it, and hand it back later (see
 * {@link TriggerType.activate}). Hand it back as you got it: the automation
 * module stops a loop with `chain`.
 */
export interface ProcedureOrigin {
  /** The procedure the run executes. */
  procedureId: string;
  /**
   * The name of that procedure, as in {@link ExecutionCtx.procedureName}: the
   * name it had when the run started. An origin a module persisted before this
   * field existed lacks it when read back as JSON: fall back to `procedureId`.
   */
  procedureName: string;
  /** The run, as its steps see it in {@link ExecutionCtx.runId}. */
  runId: string;
  /**
   * The procedures of the runs that caused this one, first cause first; empty
   * when nothing caused it. It leaves out the run's own procedure.
   */
  chain: readonly string[];
}

const origins = new AsyncLocalStorage<ProcedureOrigin>();

/**
 * The run whose step executes in the caller's async chain: an action's
 * `execute` and whatever it calls, in any module, a write's hooks included.
 * `undefined` outside any step, and in a project without the automation
 * module.
 *
 * Synchronous on purpose: it answers `undefined` where no automation module
 * is installed, instead of waiting for one to attach.
 */
export function GetProcedureOrigin(): ProcedureOrigin | undefined {
  return origins.getStore();
}

/**
 * A trigger: `activate` arms it and resolves with a handle, `deactivate`
 * receives that handle back. `THandle` types it for the implementer; the
 * automation module treats it as opaque. `emit` hands the graph a payload,
 * which the run stores and shows: a JSON value.
 */
export interface TriggerType<
  TConfig = unknown,
  TOutput extends JsonValue = JsonValue,
  THandle = unknown,
> {
  /** `<module>.<node>`. Another registration with this id replaces the first. */
  id: string;
  name: string;
  description: string;
  /** An Iconify name, such as `i-lucide-bell`. */
  icon: string;
  configSchema: JsonSchema;
  /** The payload `emit` hands over, one port per property. */
  outputSchema: JsonSchema;
  /**
   * Cluster firing semantics. Required — no default, so every trigger type
   * makes a deliberate choice (mirrors trigger-out port classification).
   *   "singleton"  — must fire exactly once cluster-wide; only the elected
   *                  leader activates it (cron; future table-watch / interval).
   *   "replicated" — every instance activates it; the load balancer already
   *                  routes each event to exactly one instance (webhook).
   * In memory / single-instance mode the distinction is inert.
   */
  cluster: "singleton" | "replicated";
  /**
   * Arms the trigger. `emit` hands the graph a payload and starts a run. It
   * returns nothing, so a trigger cannot wait for the run.
   *
   * It has 10 seconds. A failed or late activation shows the procedure as
   * Failing, and the next reconcile tries it again. After the automation module
   * lets the handle go, `emit` starts no run.
   *
   * An `emit` called in the async chain of a step (an action's write that
   * fires an event of your module) starts a run caused by that step's run on
   * its own. Called later outside that chain (a change feed, a timer, a
   * queue), pass the origin {@link GetProcedureOrigin} answered when the write
   * ran, so the run is still caused by it and a loop between procedures still
   * stops. An origin that is not a {@link ProcedureOrigin} is logged and ignored.
   */
  activate(
    config: TConfig,
    emit: (payload: TOutput, origin?: ProcedureOrigin) => void,
  ): Promise<THandle>;
  /**
   * Releases the timers, listeners and routes the handle holds. It has 10
   * seconds, and is tried again after a failure. The definition that armed a
   * handle releases it, even when a reload registered another one since.
   */
  deactivate(handle: THandle): Promise<void>;
}

/**
 * An action. It resolves with the values its output ports carry, a JSON
 * object, or with nothing: the step then has no output. A run fails the step
 * whose action resolves with anything else.
 */
export interface ActionType<
  TInput = unknown,
  TOutput extends JsonObject | void = JsonObject | void,
> {
  /** `<module>.<node>`. Another registration with this id replaces the first. */
  id: string;
  name: string;
  description: string;
  icon: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  /**
   * Whether `execute` changes anything outside the run: sends a message,
   * writes a record, calls a service. Defaults to `true`. Declare `false`
   * for an action that only reads or computes, so a test run that uses it
   * asks no confirmation.
   */
  sideEffects?: boolean;
  /**
   * Simulates the action in a test run: called instead of `execute`, with
   * the same input and `ctx.dryRun` set, it must have no effect and resolve
   * to a plausible output (the shape of `outputSchema`) for the steps that
   * read it. Without it, a test run executes the action for real, once the
   * user has confirmed it. Not called when `sideEffects` is `false`.
   */
  dryRun?(input: TInput, ctx: ExecutionCtx): Promise<TOutput>;
  /**
   * Does the work of the step, I/O included. A throw fails the step. A trigger
   * can fire twice around a change of leader, so an effect outside the run must
   * tolerate a retry.
   */
  execute(input: TInput, ctx: ExecutionCtx): Promise<TOutput>;
}

/**
 * A data node. It evaluates to the values its output ports carry, a JSON
 * object; a run fails the step that reads a data node evaluating to anything
 * else.
 */
export interface DataNodeType<
  TInput = unknown,
  TOutput extends JsonObject = JsonObject,
> {
  /** `<module>.<node>`. Another registration with this id replaces the first. */
  id: string;
  /**
   * The group the node is listed under. A category of the builder's own
   * ("math", "string"…) is translated by it. For any other, the builder takes
   * the first label it finds: the category itself when it is a `$`-prefixed
   * i18n key (`$my_module.automation.dataCategories.media`), else the message
   * `<module namespace>.automation.dataCategories.<category>` (the module id
   * with `-` written `_`), else the category as a capitalised word.
   */
  category: string;
  name: string;
  description: string;
  icon: string;
  /** The input ports of the node, and its fields without a `configSchema`. */
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  /**
   * Optional editor-only config form. When set, the inspector renders THIS
   * schema (instead of `inputSchema`) as the node's editable fields, while
   * data-in ports still derive from `inputSchema`. Used by constant nodes,
   * whose value is typed in-place (config) rather than wired (a port). The
   * config value is merged into the evaluate input by `resolveInputs`.
   */
  configSchema?: JsonSchema;
  /**
   * Computes the outputs, synchronously and with no side effect. A throw fails
   * the step that reads the node.
   */
  evaluate(input: TInput): TOutput;
}

/**
 * Not a consumer entry point: call the functions of the package root.
 *
 * @internal
 */
export namespace internal {
  export const RegisterTriggerType = new RegisteringProxy<
    (id: string, type: TriggerType) => void
  >();
  export const RegisterActionType = new RegisteringProxy<
    (id: string, type: ActionType) => void
  >();
  export const RegisterDataNodeType = new RegisteringProxy<
    (id: string, type: DataNodeType) => void
  >();

  /**
   * Runs `execute` as a step of the run `origin` names: what it calls reads
   * that origin through {@link GetProcedureOrigin}. The automation module runs
   * each step with it.
   */
  export function RunAsProcedureOrigin<T>(
    origin: ProcedureOrigin,
    execute: () => T,
  ): T {
    return origins.run(origin, execute);
  }
}

/**
 * Declares a trigger type. Call it in your module's `start()`, and
 * {@link UnregisterTriggerType} in `stop()`.
 *
 * The registration belongs to the calling module, and the core takes it back
 * when that module stops. It waits for an implementation without throwing, and
 * is replayed when one attaches or reloads. The enabled procedures that use the
 * type are armed when it registers.
 */
export function RegisterTriggerType(type: TriggerType): void {
  internal.RegisterTriggerType.register(type.id, type);
}

/**
 * Removes a trigger type. The automation module calls `deactivate` on its active
 * handles before this returns, and does not wait for it to finish.
 */
export function UnregisterTriggerType(id: string): void {
  internal.RegisterTriggerType.unregister(id);
}

/** Declares an action type, with the lifecycle of {@link RegisterTriggerType}. */
export function RegisterActionType(type: ActionType): void {
  internal.RegisterActionType.register(type.id, type);
}

/** Removes an action type. A run in progress fails at its next step of that type. */
export function UnregisterActionType(id: string): void {
  internal.RegisterActionType.unregister(id);
}

/** Declares a data node type, with the lifecycle of {@link RegisterTriggerType}. */
export function RegisterDataNodeType(type: DataNodeType): void {
  internal.RegisterDataNodeType.register(type.id, type);
}

/** Removes a data node type. A run in progress fails at its next step that reads one. */
export function UnregisterDataNodeType(id: string): void {
  internal.RegisterDataNodeType.unregister(id);
}

/**
 * One node of a procedure graph, as the builder saves it and "Export JSON"
 * writes it. `kind` is "trigger", "action", "data", "group" or a flow kind
 * ("if", "switch", "foreach"…); trigger, action and data nodes name their
 * registered type in `typeId`. Group nodes carry `ports` with either a
 * `templateId` or an inline `subgraph`.
 */
export interface ProcedureGraphNode {
  id: string;
  kind: string;
  typeId?: string;
  /** The name the builder gave the step, when it gave one. */
  label?: string;
  config: JsonObject;
  position: { x: number; y: number };
  templateId?: string;
  ports?: ProcedureGroupPort[];
  subgraph?: ProcedureGraph;
}

export interface ProcedureGroupPort {
  name: string;
  kind: "data" | "trigger";
  direction: "in" | "out";
  /** Present on data ports. */
  schema?: JsonSchema;
}

/** Runs `to` after `from`; `branch` names a port of a node that has several. */
export interface ProcedureTriggerEdge {
  id: string;
  from: { node: string; branch?: string };
  to: { node: string; branch?: string };
}

/** Feeds the output `port` of one node into the input `field` of another. */
export interface ProcedureDataEdge {
  id: string;
  from: { node: string; port: string };
  to: { node: string; field: string };
}

/** A procedure graph, in the shape "Export JSON" writes under `graph`. */
export interface ProcedureGraph {
  nodes: ProcedureGraphNode[];
  triggerEdges: ProcedureTriggerEdge[];
  dataEdges: ProcedureDataEdge[];
}

/** A procedure a module ships as code. */
export interface ProcedureDeclaration {
  /**
   * Stable key chosen by the caller, namespaced `<module>.<procedure>`
   * (letters, digits, `.`, `_`, `-`, starting with a letter or a digit, at most
   * 120 characters): it becomes the procedure's id, so `InvokeProcedure`,
   * `RunProcedure` and the builder's URL
   * (`/modules/automation/builder?selected=<id>`) take it as is.
   */
  id: string;
  /**
   * 1 to 200 characters once trimmed. A name another procedure already has adds
   * a warning to {@link DeclaredProcedure.issues}.
   */
  name: string;
  /** At most 2,000 characters. */
  description?: string;
  graph: ProcedureGraph;
  /**
   * Whether the triggers arm once the procedure is stored. One that fails to
   * activate shows the procedure as Failing.
   */
  enabled: boolean;
}

/**
 * What `DeclareProcedure` did. A declared procedure is written once and
 * belongs to its users from then on:
 *   "created" — no procedure had this id: it was stored.
 *   "kept"    — a procedure already has this id: it is left as it is.
 */
export type DeclaredProcedureStatus = "created" | "kept";

/** A problem on a graph, as the builder lists it. */
export interface ProcedureIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  nodeId?: string;
  /** The values the message names (a field, a bound, a type id), for its translations. */
  params?: { [name: string]: string | number };
}

export interface DeclaredProcedure {
  id: string;
  status: DeclaredProcedureStatus;
  /** Whether the stored procedure is enabled (a kept one may differ). */
  enabled: boolean;
  /**
   * The problems of the declared graph that did not block it: warnings, node
   * types not registered yet, and any problem of a disabled declaration.
   */
  issues: ProcedureIssue[];
}

/** How a run ended. */
export type ProcedureRunStatus = "ok" | "failed";

export interface RunProcedureOptions {
  /**
   * What the trigger hands the graph. Left out, the payload of the newest run
   * of that trigger that kept one, test runs excluded, among the procedure's
   * last 50 runs, else `{}`: Run now's default.
   */
  payload?: JsonValue;
  /** The trigger node to start from: the manual one, else the first, by default. */
  triggerNodeId?: string;
}

/** A run `RunProcedure` started, once it has ended. */
export interface ProcedureRunOutcome {
  runId: string;
  status: ProcedureRunStatus;
  /** Why the run failed. */
  errorMessage?: string;
}

/**
 * The trigger types registered now.
 *
 * As every function below, it rejects in a project that loads no implementation,
 * and waits for a loaded one to attach. By default each function holds at most
 * 1,000 waiting calls: the next one rejects with `ProviderQueueFullError`.
 * A waiting call rejects with `ModuleContextInvalidatedError` when its calling
 * module has stopped by the time an implementation attaches.
 */
export const ListTriggerTypes = InterfaceFunction<() => TriggerType[]>();
/** The action types registered now. See {@link ListTriggerTypes}. */
export const ListActionTypes = InterfaceFunction<() => ActionType[]>();
/** The data node types registered now. See {@link ListTriggerTypes}. */
export const ListDataNodeTypes = InterfaceFunction<() => DataNodeType[]>();
/**
 * Runs a saved procedure from its first manual trigger, and resolves to the
 * run's id once the run has ended. A failed run resolves too, so the id does not
 * prove success: {@link RunProcedure} answers the status.
 *
 * Rejects with 404 for an unknown procedure, and with 400 for a graph that
 * cannot be read or has no manual trigger. It has no idempotency key. Called by
 * a step, it follows the loop limit of {@link RunProcedure}.
 *
 * A trusted, platform-level call: it checks no user and no tenant.
 */
export const InvokeProcedure =
  InterfaceFunction<(id: string, payload?: JsonValue) => Promise<string>>();
/**
 * Run a saved procedure now, from any of its triggers (a schedule, a
 * webhook, a manual one…), as "Run now" in the builder does: a graph with
 * blocking issues is refused, and the payload defaults to the trigger's last
 * one. Resolves once the run has ended; the run history lists it a few
 * seconds later. Waits until the automation module has started. As Run now, it
 * runs a paused procedure too.
 *
 * Rejects with 404 for an unknown procedure or trigger node, and with 400 for a
 * graph that cannot be read or has blocking issues, which the rejection lists.
 * Called by a step, it rejects when the procedure already ran 3 times in the
 * chain of runs that cause each other.
 *
 * A trusted, platform-level call: it checks no user and no tenant.
 */
export const RunProcedure =
  InterfaceFunction<
    (id: string, options?: RunProcedureOptions) => Promise<ProcedureRunOutcome>
  >();
/**
 * Create a procedure shipped as code, keyed by `declaration.id`, when no
 * procedure has that id yet. An existing one is never touched: a later
 * declaration answers "kept", whatever it declares. A deleted one is created
 * again by the next call.
 *
 * The declaration is validated as "Import JSON" validates a file, and an enabled
 * one as enabling it in the builder does. A refusal stores nothing and rejects
 * with an `Error` that lists each problem. A node type that is not registered
 * yet never blocks: its trigger arms when the type registers.
 *
 * Waits until the automation module has started. Call it from `start()` or a
 * `Hook.DATABASE_INITIALIZED` handler, and never `await` it in `construct()`,
 * which runs before any module starts.
 */
export const DeclareProcedure =
  InterfaceFunction<
    (declaration: ProcedureDeclaration) => Promise<DeclaredProcedure>
  >();

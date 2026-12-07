---
name: dms-automation-interface
description: Provides the AntelopeJS DMS automation interface for declaring trigger, action and data node types from any module, shipping procedures as code, listing node types and invoking procedures. Use when importing "@antelopejs/interface-dms-automation", when adding automation nodes or offering a new trigger type to the DMS procedure editor (including whether it runs singleton or replicated in a cluster), when a module or project must create procedures at startup (demo content, templates), or when working with RegisterTriggerType, RegisterActionType, RegisterDataNodeType, DeclareProcedure, ListTriggerTypes, ListActionTypes, ListDataNodeTypes, InvokeProcedure, RunProcedure, GetProcedureOrigin, ProcedureOrigin, TriggerType, ActionType, DataNodeType, ProcedureGraph or ExecutionCtx.
icon: i-lucide-workflow
category: antelopejs-interface
tags: [antelopejs, dms, automation, workflow, interface]
---

# DMS Automation Interface

Lets any AntelopeJS module declare automation node types — triggers, actions and data
nodes — that appear in the DMS automation procedure editor, without depending on the
automation module implementation. Registration functions are consumer-side helpers
backed by a `RegisteringProxy`: they are always safe to call, are queued until an
implementation attaches, and are inert no-ops when none ever does. The list, invoke
and declare functions are real proxy crossings: they queue their call until an
implementation attaches, and with none loaded the returned promise stays pending.

## Imports

```ts
import {
  RegisterTriggerType,
  UnregisterTriggerType,
  RegisterActionType,
  UnregisterActionType,
  RegisterDataNodeType,
  UnregisterDataNodeType,
  ListTriggerTypes,
  ListActionTypes,
  ListDataNodeTypes,
  InvokeProcedure,
  RunProcedure,
  DeclareProcedure,
  GetProcedureOrigin,
  type ProcedureOrigin,
  type ProcedureDeclaration,
  type DeclaredProcedure,
  type ProcedureRunOutcome,
  type RunProcedureOptions,
  type ProcedureGraph,
  type TriggerType,
  type ActionType,
  type DataNodeType,
  type ExecutionCtx,
  type JsonSchema,
  type JsonObject,
  type JsonValue,
  type LogLevel,
} from "@antelopejs/interface-dms-automation";
```

Single entry point only — there are no subpath exports.

## Declaring an action node (typical consumption)

```ts
export function start(): void {
  RegisterActionType({
    id: "bakery.restock-order",
    name: "Place restock order",
    description: "Order an ingredient restock from a supplier",
    icon: "i-lucide-shopping-cart",
    inputSchema: {
      type: "object",
      properties: { ingredient: { type: "string" }, supplier: { type: "string" } },
      required: ["ingredient", "supplier"],
    },
    outputSchema: { type: "object", properties: { ordered: { type: "boolean" } } },
    async execute(input: { ingredient: string; supplier: string }, ctx) {
      ctx.log("info", "placing restock order", input);
      return { ordered: true };
    },
  });
}

export function stop(): void {
  UnregisterActionType("bakery.restock-order");
}
```

Triggers and data nodes follow the same pattern with `RegisterTriggerType` /
`RegisterDataNodeType` — but triggers take `configSchema` (there is no
`inputSchema` on triggers) plus `cluster`/`activate`/`deactivate`, and data nodes
additionally require a `category` string (editor palette grouping). Querying and
invoking:

```ts
const actions = await ListActionTypes();
const runId = await InvokeProcedure(procedureId, { some: "payload" });
// Any procedure, whatever its triggers (a schedule, a webhook…), as "Run now":
const { runId: id, status } = await RunProcedure(procedureId, { payload });
```

`InvokeProcedure` needs a manual trigger node and resolves to the run id.
`RunProcedure(id, { payload?, triggerNodeId? })` runs from the trigger named,
else the manual one, else the first; without `payload` it replays that
trigger's last stored payload (or `{}`); it refuses a graph with blocking
issues and resolves to `{ runId, status: "ok" | "failed",
errorMessage? }`. It also runs a paused procedure, as the builder's Run now
does, and waits for the automation module to start.

## Shipping procedures as code

`DeclareProcedure` creates a procedure from a module's backend, keyed by a stable
id you choose (it becomes the procedure's id). Call it from `start()` or a
`Hook.DATABASE_INITIALIZED` handler: it waits for the automation module to
start, and never in `construct()` with `await` (deadlock: modules start after
every construct).

```ts
const declared = await DeclareProcedure({
  id: "sales.quote-follow-up", // "<module>.<procedure>", [A-Za-z0-9._-]
  name: "Follow up open quotes",
  description: "Every weekday morning",
  graph, // ProcedureGraph: what the builder's "Export JSON" writes under `graph`
  enabled: true, // required; enabled = triggers armed immediately
});
// declared.status: "created" | "kept"
```

- Rule: written once. When a procedure already has the id, the call answers
  `"kept"` and changes nothing, even if the declaration changed: the procedure
  belongs to its users. Deleting it brings it back on the next call — pause it instead.
- Validated as "Import JSON", and as enabling in the builder when `enabled`:
  missing settings, no trigger, unknown template, a webhook route another enabled
  procedure answers on → rejects with an `Error` listing the problems, nothing
  stored. A node type not registered yet is only a warning (start order): the
  trigger arms when its type registers.
- Never write the module's tables directly: a row inserted behind its back is not
  armed and couples you to its schema.

## Gotchas

- Dependency placement: put the interface in `dependencies` only if your module
  requires the automation module to be present; use `optionalDependencies` if it
  merely offers nodes as a bonus (registrations become no-ops when unimplemented).
- `ListTriggerTypes` / `ListActionTypes` / `ListDataNodeTypes` / `InvokeProcedure` /
  `RunProcedure` / `DeclareProcedure` queue their call until an implementation attaches.
  With none loaded, the returned promise stays pending, so a `try/catch` never sees the
  module missing. Each function queues at most 1,000 calls, and the next one
  rejects with `ProviderQueueFullError`. A queued call whose calling module stopped
  rejects with `ModuleContextInvalidatedError` when an implementation attaches. Never
  `await` one where nothing guarantees the automation module loads.
  (`GetInterfaceInstances` from `@antelopejs/interface-core` only reports
  connections for interfaces declared in `dependencies` or wired via
  `importOverrides`; with the recommended `optionalDependencies` setup it returns
  `[]` even when the automation module is loaded.)
- `TriggerType.cluster` is required, no default: `"singleton"` (fires once
  cluster-wide, leader-only, e.g. cron) or `"replicated"` (every instance activates,
  e.g. webhook). `activate` returns a handle passed back to `deactivate`; type it with the third
  parameter, `TriggerType<TConfig, TOutput, THandle>` (default `unknown`).
- Node values are JSON (`JsonValue`): a trigger's `emit` payload, an action's
  output (a `JsonObject`, or nothing), a data node's output (a `JsonObject`), a
  `ctx.log` value and an `InvokeProcedure`/`RunProcedure` payload. Convert a
  `Date` to an ISO string and a class instance to a plain object first, and
  declare object payloads with a `type` alias: an `interface` is not accepted as
  a `JsonObject` (it declares no index signature).
- `ExecutionCtx` has no tenant: procedures are platform-wide and a schedule or
  webhook has no tenant. A tenant-scoped action takes `tenantId` as an input
  (wired from the `tenantId` output of a DMS event trigger), defaulting to
  `DEFAULT_TENANT_ID` from `@antelopejs/interface-dms`, as the DMS's own actions do.
- A trigger type registered after the automation module armed its procedures
  (modules start in parallel, hot reloads) arms them on registration.
- When a module stops or hot-reloads, its triggers are deactivated as the core
  unregisters its types, while its context is still valid; a run on one of its
  steps fails, like any other error.
  Runs started by `emit` run in the automation module's context.
- `GetProcedureOrigin()` is a synchronous getter, not an interface call: it answers
  the `ProcedureOrigin` (`procedureId`, `procedureName`, `runId`, `chain`, plain JSON) of the run whose
  step executes in the caller's async chain, and `undefined` outside any step or without
  the automation module. An `emit` in that chain starts a run caused by it on its own.
  A trigger that emits later, outside the chain (a change feed, a timer, a queue), keeps
  the origin read when the write ran and passes it as `emit(payload, origin)`, handed
  back as received: the automation module stops loops between procedures with `chain`.
- `DataNodeType.evaluate` is synchronous and must be a pure transformation;
  `ActionType.execute` is async and receives an `ExecutionCtx` with a per-node
  `log(level, message, value?)`.
- Test runs (the builder's **Test run**): declare `sideEffects: false` on an action
  that only reads or computes (runs as is, no confirmation), or `dryRun(input, ctx)`
  on one that sends, writes or calls a service — called instead of `execute` in a
  test, it must do nothing and return a plausible `outputSchema`-shaped output. An
  action with neither (default `sideEffects: true`) runs for real in a test, after
  the builder listed it and the user confirmed. `ctx.dryRun` is `true` during a test
  run (absent from older implementations: read it as false). Run now, triggers and
  `RunProcedure` always call `execute`.
- `DataNodeType.configSchema` is editor-only: when set, the inspector renders it as
  editable fields instead of `inputSchema`, while data-in ports still derive from
  `inputSchema`; the config value is merged into the evaluate input.
- Namespace node ids as `"<module>.<node>"`; `icon` is an Iconify name
  (e.g. `i-lucide-bell`); schemas are plain JSON Schema objects, kept flat — one
  property per port.
- Providing this interface is not a normal consumer task: the implementation is the
  `@antelopejs/dms-automation` module.

## Deeper reference

See this package's README.md (installation, per-node-kind examples, conventions) and
`dist/index.d.ts` for the exact typed surface. The module side (procedures, config,
pages) is the `dms-automation` skill; the user guide's Extending page is
https://dms.antelopejs.com/docs/modules/automation/extending.

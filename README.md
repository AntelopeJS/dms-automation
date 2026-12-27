<a href="https://github.com/AntelopeJS/dms"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="DMS AUTOMATION: part of AntelopeJS DMS, the open-source back office. A glowing button reads Star AntelopeJS DMS."></a>

<div align="center">

# `@antelopejs/dms-automation`

<a href="https://www.npmjs.com/package/@antelopejs/dms-automation"><img alt="npm" src="https://img.shields.io/npm/v/@antelopejs/dms-automation?style=for-the-badge&labelColor=000000&color=000000" data-illustration></a>
<a href="./LICENSE"><img alt="License" src="https://img.shields.io/npm/l/@antelopejs/dms-automation?style=for-the-badge&labelColor=000000&color=000000" data-illustration></a>
<a href="https://discord.gg/g4pFt6eXqu"><img alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000" data-illustration></a>
<a href="https://dms.antelopejs.com/docs/modules/automation"><img alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000" data-illustration></a>
<a href="https://github.com/AntelopeJS/dms"><img data-illustration alt="Star AntelopeJS DMS" src="https://img.shields.io/github/stars/AntelopeJS/dms?label=Star%20AntelopeJS%20DMS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**Build automations as node graphs, start them from schedules, webhooks or DMS events, and trace every run.**

[Try it in the live demo](https://dms-demo.antelopejs.com/modules/automation) · [Documentation](https://dms.antelopejs.com/docs/modules/automation) · [All modules](https://github.com/AntelopeJS/dms#modules)

</div>

![The Automation builder: a ticket trigger, two actions, an If node and a notification action on the canvas](./packages/dms-automation/docs/images/captures/automation-builder.webp)

## What it does

- Builds procedures as node graphs. Triggers start a run, actions do the work, and flow and data nodes branch, loop and shape values.
- Starts procedures from schedules, webhooks, manual runs or DMS events such as a user registering or a record being created.
- Keeps every run with its trace, shows where and why it failed, and re-runs it with its own payload.
- Shows the health of every procedure, with KPIs over the last 24 hours, 7 days or 30 days.
- Lets any module add its own nodes, and ship its own procedures as code, through [`@antelopejs/interface-dms-automation`](./packages/interface-dms-automation).

## Install

Run the AntelopeJS CLI from the root of a project that already loads `@antelopejs/dms`:

```bash
ajs project modules add @antelopejs/dms-automation
```

## Quick start

The module works without configuration. Restart the backend, then the frontend, and open **Automation** in the **Modules** group. While no procedure exists, the Overview offers three recipes to start from: **Forward a webhook**, **Send a scheduled digest** and **Run it on demand**.

To add a node from your own module, depend on the interface and register the node in `start()`:

```ts
import { RegisterActionType } from "@antelopejs/interface-dms-automation";

RegisterActionType({
  id: "bakery.restock-order",
  name: "Place restock order",
  description: "Order an ingredient restock from a supplier",
  icon: "i-lucide-shopping-cart",
  inputSchema: { type: "object", properties: { ingredient: { type: "string" } } },
  outputSchema: { type: "object", properties: { ordered: { type: "boolean" } } },
  async execute(input: { ingredient?: string }, ctx) {
    ctx.log("info", "placing restock order", input);
    return { ordered: true };
  },
});
```

## Compatibility

The [module README compatibility block](packages/dms-automation/README.md#compatibility) lists the ranges the module supports, including the `@antelopejs/interface-dms-automation` range it implements and the `@antelopejs/interface-dms` range a DMS backend has to implement. The module also needs these:

- The `@antelopejs/dms-frontend` renderer in the range that `engines["@antelopejs/dms-frontend"]` of `packages/dms-automation/frontend-vue/package.json` declares. The `ajs dms` CLI refuses to build the module with a renderer outside that range.
- An API provider, `@antelopejs/api`, for webhooks.
- An `@antelopejs/interface-database` implementation.
- An `@antelopejs/interface-event-store` implementation, such as `@antelopejs/event-store-database`, where the runs are kept. See [Event store](https://dms.antelopejs.com/docs/modules/automation/configuration#event-store).
- `@antelopejs/interface-redis`, only to run several instances. See [Clustering](https://dms.antelopejs.com/docs/modules/automation/configuration#clustering).

## Packages

| Package | Directory | Role |
| --- | --- | --- |
| [`@antelopejs/dms-automation`](https://www.npmjs.com/package/@antelopejs/dms-automation) | [`packages/dms-automation`](./packages/dms-automation) | The module: procedure editor, runtime, triggers, actions and data nodes. |
| [`@antelopejs/interface-dms-automation`](https://www.npmjs.com/package/@antelopejs/interface-dms-automation) | [`packages/interface-dms-automation`](./packages/interface-dms-automation) | The contract modules depend on to declare their own nodes. |

## Documentation

- [Introduction and install](https://dms.antelopejs.com/docs/modules/automation/introduction)
- [Configuration](https://dms.antelopejs.com/docs/modules/automation/configuration)
- [Procedures and library](https://dms.antelopejs.com/docs/modules/automation/procedures)
- [Builder](https://dms.antelopejs.com/docs/modules/automation/builder)
- [Runs](https://dms.antelopejs.com/docs/modules/automation/runs)
- [Extending](https://dms.antelopejs.com/docs/modules/automation/extending)
- [Troubleshooting](https://dms.antelopejs.com/docs/modules/automation/faq)

The sources of the guide are in [`packages/dms-automation/docs`](./packages/dms-automation/docs). The module ships the `dms-automation` Claude Code skill in [`packages/dms-automation/skills`](./packages/dms-automation/skills), declared under `antelopeJs.skills`.

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you open a pull request. One root install covers the shared tooling and the development dependencies of the backend, the interface and the Vue frontend. Each project keeps its own lockfile. The playground is outside the workspace and needs its own install. The root `build` script covers only the backend and the interface. The root `typecheck` script also covers the TypeScript files of the frontend, and its `.vue` files need the generated Inertia workspace that the repository notes below describe.

```bash
pnpm install
pnpm --dir packages/dms-automation/playground install --ignore-workspace
pnpm build                                        # interface first, then the module
pnpm --dir packages/dms-automation dev            # playground backend
pnpm --dir packages/dms-automation frontend:dev   # dashboard, in a second terminal
pnpm run checks                                   # typecheck, lint, format, knip, tests, size, suppressions, sync
```

<details>
<summary>Repository notes</summary>

- A module that only declares nodes depends on the interface package alone, never on the implementation. The module implements the interface, so it depends on the interface through `workspace:~`, which `pnpm pack` writes as `~<interface version>` and pnpm resolves to the workspace sibling during development.
- One `release.yml` holds a release job per package. A push publishes nothing: a maintainer dispatches it with `preview: true` from `main` or a `work/*` branch to publish a preview of each package under the npm dist-tag `next`, and the release train dispatches each stable release with its package directory. Release the interface before the module: the packed dependency range is floored at the interface version in the tree.
- The module registers `frontend-vue` through `AddFrontendModule` with the `vue` renderer. `dms.frontend.ts` declares the `DmsAutomation` component prefix and registers the Automation components. It also registers a universal plugin that adds the `automation:last-runs` and `automation:procedure-link` cell displays of the procedures table. `dms.frontend.build.ts` auto-imports `app/composables` and `app/utils`.
- To build or typecheck the frontend module directly, set `DMS_FRONTEND_WORKSPACE` to the absolute path of a generated Inertia workspace. Then run `pnpm --dir packages/dms-automation/frontend-vue build` or `typecheck`. `pnpm --dir packages/dms-automation test:frontend-registration` checks the backend registration and configuration without starting database services or triggers.

</details>

## Part of AntelopeJS DMS

This module installs into [AntelopeJS DMS](https://github.com/AntelopeJS/dms), the open-source back office. Every module adds its pages to the same dashboard, behind the same sign-in and roles.

<!-- antelopejs-dms-modules:start -->

| Module                                                                   | What it adds                                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [`dms-assistant`](https://github.com/AntelopeJS/dms-assistant)           | An assistant chat in the dashboard and its onboarding, on your own coding agent (Claude Code, Codex, Gemini CLI, Copilot CLI or OpenCode) |
| [`dms-database`](https://github.com/AntelopeJS/dms-database)             | Schemas, relation diagrams, a data browser and a query console                                                                            |
| [`dms-api`](https://github.com/AntelopeJS/dms-api)                       | API health, request logs, per-route statistics and a request tester                                                                       |
| [`dms-automation`](https://github.com/AntelopeJS/dms-automation)         | Node-graph automations on schedules, webhooks and DMS events, with a trace for every run                                                  |
| [`dms-mailing`](https://github.com/AntelopeJS/dms-mailing)               | E-mail templates in a block editor, versions, a send log and delivery metrics                                                             |
| [`dms-lang`](https://github.com/AntelopeJS/dms-lang)                     | Translation coverage, a translation matrix and a translation queue                                                                        |
| [`dms-media`](https://github.com/AntelopeJS/dms-media)                   | A media library with folders, per-folder permissions, image sizes and light editing                                                       |
| [`dms-saas`](https://github.com/AntelopeJS/dms-saas)                     | Self-service sign-up, plans that gate features, and Stripe billing                                                                        |
| [`dms-marketing`](https://github.com/AntelopeJS/dms-marketing)           | Traffic, conversion funnels with A/B splits and click heatmaps, without cookies                                                           |
| [`dms-antelope-cloud`](https://github.com/AntelopeJS/dms-antelope-cloud) | Publishes a project to Antelope Cloud                                                                                                     |
| [`dms-frontend`](https://github.com/AntelopeJS/dms-frontend)             | The `ajs dms` CLI, the Vue renderer and the SDK every frontend module builds on                                                           |

<!-- antelopejs-dms-modules:end -->

## License

[Apache-2.0](./LICENSE)

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->

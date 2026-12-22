# dms-automation

## Layout

A pnpm workspace with two published packages. The root holds the tool configs and the CI workflows.

| Path                                      | What it is                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| `packages/interface-dms-automation`       | `@antelopejs/interface-dms-automation`, the contract other modules use to declare their nodes |
| `packages/dms-automation`                 | `@antelopejs/dms-automation`, the module that implements it                                 |
| `packages/dms-automation/frontend-vue`    | The Vue layer. oxlint lints it like the rest; ESLint (`antelopeNuxtConfig`) adds the Vue rules and the type-aware rules on `.vue` script blocks, through the types its `types` script writes to `frontend-vue/.dms-types`, which `lint` runs first. oxfmt gates everything but `.vue`; its own `format` runs Prettier over all of it, so run the root `pnpm run format` after it |
| `packages/dms-automation/playground`      | A standalone project with its own lockfile, outside the workspace install                  |
| `e2e`                                     | The journeys as a Playwright suite, on the adapter of `@antelopejs/dms/e2e`                  |

Run a package script from its own directory: `pnpm --dir packages/dms-automation <script>`.

Type-aware lint resolves the interface through its built `dist` and the Vue layer through `frontend-vue/.dms-types`. After `pnpm install`, run `pnpm --dir packages/interface-dms-automation build` and `pnpm --dir packages/dms-automation/frontend-vue types`: without them the commit hook's oxlint reports false `no-unsafe-*` and `require-tsconfig-include` errors. `pnpm -s typecheck` in `frontend-vue/.dms-types` runs vue-tsc over the layer without a full Inertia workspace.

## E2E shards

The e2e kit cuts CI's shards by the seconds per test in `e2e/test-weights.json`. To refresh it, download the `e2e-durations-*` artifacts of a CI run and run `node node_modules/@antelopejs/dms/e2e/weights.mjs e2e/test-weights.json <durations.json>...`.

## Versioning

- The module implements the interface, so it depends on it through `workspace:~`, which `pnpm pack` writes as `~<interface version>`. Any other module depends on the interface alone, with a wide range.

## What `pnpm run checks` does not run

- The frontend build and typecheck need a generated Inertia workspace: set `DMS_FRONTEND_WORKSPACE` to its absolute path, then run `pnpm --dir packages/dms-automation/frontend-vue build` or `typecheck`.
- The integration suite, `pnpm --dir packages/dms-automation test:integration`, boots the module with a published DMS and an in-memory MongoDB (`antelope.test.ts`) and runs `tests/integration/`. CI's `integration` job runs it.
- The playground needs MongoDB, then `pnpm --dir packages/dms-automation/playground install --ignore-workspace`, a root `pnpm run build`, and in `packages/dms-automation/playground`: `pnpm run build` and `pnpm exec ajs project modules install`.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-changes`](.agents/skills/verify-changes/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->

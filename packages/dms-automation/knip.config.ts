import { antelopeKnipConfig } from "@antelopejs/tooling-configs/knip";

/**
 * Packages the node tests load by relative path from `frontend-vue/node_modules`.
 * The Vue layer installs them; this package does not list them.
 */
const FRONTEND_PACKAGES = [
  "vue",
  "vite",
  "eslint",
  "vue-eslint-parser",
  "typescript-eslint",
];

/**
 * Packages the e2e runs load: the `@antelopejs/dms` e2e kit reaches the
 * MongoDB driver through `mongodb-memory-server-core`.
 */
const VERIFICATION_PACKAGES = ["mongodb-memory-server-core"];

/**
 * Route files whose controller class nothing imports: its decorators register
 * it when `src/routes/index.ts` imports the file, and the export keeps tsc's
 * `noUnusedLocals` from rejecting the class.
 */
const DECORATOR_REGISTERED_CONTROLLERS = [
  "src/routes/action-types.ts",
  "src/routes/data-node-types.ts",
  "src/routes/library.ts",
  "src/routes/node-kinds.ts",
  "src/routes/stats.ts",
  "src/routes/trigger-types.ts",
];

export default {
  ...antelopeKnipConfig({
    ignoreDependencies: [...FRONTEND_PACKAGES, ...VERIFICATION_PACKAGES],
  }),
  ignoreIssues: Object.fromEntries(
    DECORATOR_REGISTERED_CONTROLLERS.map((file) => [file, ["exports"]]),
  ),
};

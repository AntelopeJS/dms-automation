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
  "ofetch",
];

/**
 * Packages the Vue layer uses without a source import: `vue-tsc` runs under
 * `ajs dms prepare-types`, Prettier loads its Tailwind plugin by name, and the
 * lint rules name `estree` in JSDoc types only.
 */
const FRONTEND_TOOLING = ["vue-tsc", "prettier-plugin-tailwindcss", "estree"];

/**
 * Packages the e2e runs load: the `@antelopejs/dms` e2e kit reaches the
 * MongoDB driver through `mongodb-memory-server-core`.
 */
const VERIFICATION_PACKAGES = ["mongodb-memory-server-core"];

export default antelopeKnipConfig({
  ignore: ["frontend-vue/.dms-types{,.next,.previous}/**"],
  ignoreDependencies: [
    ...FRONTEND_PACKAGES,
    ...FRONTEND_TOOLING,
    ...VERIFICATION_PACKAGES,
  ],
});

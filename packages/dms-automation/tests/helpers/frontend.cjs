const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { load } = require("./module-load.cjs");

const FRONTEND = path.resolve(__dirname, "../../frontend-vue");
const {
  compileScript,
  parse,
} = require("../../frontend-vue/node_modules/vue/compiler-sfc");
const ts = require("../../frontend-vue/node_modules/typescript");

/**
 * @param {NodeJS.Module} module
 * @param {string} filename
 * @param {string} source
 */
function compileTypeScript(module, filename, source) {
  const server = source.replaceAll("import.meta.env", "({ SSR: true })");
  const { outputText } = ts.transpileModule(server, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: false,
    },
  });
  module._compile(outputText, filename);
}
require.extensions[".ts"] = (module, filename) =>
  compileTypeScript(module, filename, fs.readFileSync(filename, "utf8"));
require.extensions[".vue"] = (module, filename) => {
  const { descriptor } = parse(fs.readFileSync(filename, "utf8"), { filename });
  const { content } = compileScript(descriptor, {
    id: path.relative(FRONTEND, filename),
    inlineTemplate: true,
  });
  compileTypeScript(module, filename, content);
};

/**
 * A component of `app/components`.
 * @param {string} file
 * @returns {unknown}
 */
const component = (file) =>
  require(path.join(FRONTEND, "app/components", file)).default;

/**
 * Replace `@vue-flow/core` with a bare Handle carrying `data-handleid` and
 * Position constants so node components can SSR without a Vue Flow host.
 */
function stubVueFlow() {
  const vue = require("../../frontend-vue/node_modules/vue");
  const Handle = vue.defineComponent({
    props: { id: String },
    setup: (props) => () => vue.h("i", { "data-handleid": props.id }),
  });
  /**
   * @param {string} request
   * @param {...unknown} rest
   * @returns {unknown}
   */
  Module._load = function (request, ...rest) {
    if (request === "@vue-flow/core")
      return { Handle, Position: { Left: "left", Right: "right" } };
    /** @type {unknown} */
    const loaded = load.call(this, request, ...rest);
    return loaded;
  };
}

/**
 * SSR-render `Editor/nodes/GenericNode.vue` with `data`.
 * @param {unknown} data
 */
async function renderGenericNode(data) {
  const vue = require("../../frontend-vue/node_modules/vue");
  const {
    renderToString,
  } = require("../../frontend-vue/node_modules/vue/server-renderer");
  const app = vue.createSSRApp({
    render: () =>
      vue.h(component("Editor/nodes/GenericNode.vue"), { id: "n1", data }),
  });
  app.config.warnHandler = () => {};
  app.component("UIcon", vue.defineComponent({ setup: () => () => null }));
  return renderToString(app);
}

module.exports = { FRONTEND, component, renderGenericNode, stubVueFlow };

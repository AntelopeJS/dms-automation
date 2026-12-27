const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { isPropertyBag } = require("../dist/types/guards.js");
const { component } = require("./server-render.cjs");
const { fire, mount, wait } = require("./helpers/browser.cjs");

const API = "/api/automation";
/** @type {(url: string, options: { method?: string, body?: Record<string, unknown> }) => unknown} */
let answer = () => ({});
/** @type {Array<Record<string, unknown>>} */
let templates = [];

/**
 * @param {string} _id
 * @param {string} name
 */
const template = (_id, name) => ({
  _id,
  name,
  description: "",
  icon: "i-ph-bell",
  ports: [],
  subgraph: { nodes: [], triggerEdges: [], dataEdges: [] },
  usageCount: 0,
});

beforeEach(() => {
  templates = [template("t1", "Notify team"), template("t2", "Other")];
  answer = (url, { method, body }) => {
    if (method === "PUT")
      return { ...templates[0], ...body, name: String(body?.name).trim() };
    if (url.endsWith("/templates"))
      return structuredClone({ results: templates, total: templates.length });
    if (url.endsWith("/usages")) return { procedures: [], templates: [] };
    return [];
  };
  globalThis.useAuthFetch = () => ({
    /**
     * @param {string} url
     * @param {{ method?: string, body?: Record<string, unknown> }} [options]
     */
    $authFetch: async (url, options = {}) => answer(url, options),
  });
});

void describe("templates", () => {
  const open = async () => {
    const page = mount(component("LibraryTemplates.vue"), {
      apiUrl: API,
      builderUrl: "/b",
    });
    await wait(30);
    return page;
  };
  /** @param {ReturnType<typeof mount>} page */
  const nameField = (page) => page.find("DmsInputText");

  void test("keeps the text typed in the form when the list is read again", async () => {
    const page = await open();
    fire(nameField(page), "onUpdate:modelValue", "Notify the on-call team");
    templates[1] = template("t2", "Other, renamed elsewhere");
    await page.refreshPage();
    await wait(30);
    assert.equal(nameField(page)?.props.modelValue, "Notify the on-call team");
    page.unmount();
  });

  void test("shows the template as saved elsewhere while the form is untouched", async () => {
    const page = await open();
    templates[0] = template("t1", "Notify the team, renamed elsewhere");
    await page.refreshPage();
    await wait(30);
    assert.equal(
      nameField(page)?.props.modelValue,
      "Notify the team, renamed elsewhere",
    );
    page.unmount();
  });

  void test("shows the name as saved, its form clean, after a save", async () => {
    const page = await open();
    fire(nameField(page), "onUpdate:modelValue", "Notify the on-call team ");
    await wait(5);
    const save = page.find(
      "UButton",
      (n) => n.props.icon === "i-ph-floppy-disk",
    );
    await fire(save, "onClick");
    await wait(30);
    assert.equal(nameField(page)?.props.modelValue, "Notify the on-call team");
    assert.equal(save?.props.disabled, true);
    page.unmount();
  });

  void test("says where the template is used could not be read, and reads it again on retry", async () => {
    const usages = answer;
    answer = (url, options) => {
      if (url.endsWith("/usages")) throw new Error("HTTP 500");
      return usages(url, options);
    };
    const page = await open();
    const card = page.find(
      "DmsCardPanel",
      (n) => n.props.title === "dms_automation.templates.usedIn",
    );
    assert.doesNotMatch(page.text(card), /templates\.unused/);
    const failure = page.find(
      "DmsEmptyState",
      (n) => n.props.variant === "error",
    );
    assert.equal(failure?.props.title, "dms_automation.library.usageLoadError");
    answer = (url, options) =>
      url.endsWith("/usages")
        ? {
            procedures: [{ procedureId: "p1", nodeId: "n1", groupPath: [] }],
            templates: [],
          }
        : usages(url, options);
    const actions = failure?.props.actions;
    assert.ok(Array.isArray(actions) && isPropertyBag(actions[0]));
    fire({ props: actions[0] }, "onClick");
    await wait(30);
    assert.match(page.text(card), /dms_automation\.library\.open/);
    page.unmount();
  });
});

void describe("catalog", () => {
  void test("lists the catalog when where its entries are used could not be read, and says so in the detail", async () => {
    answer = (url) => {
      if (url.includes("/library/usage/")) throw new Error("HTTP 500");
      return [{ id: "acme.push", name: "Push to ERP", category: "acme" }];
    };
    const page = mount(component("LibraryCatalog.vue"), {
      kind: "actions",
      apiUrl: API,
      builderUrl: "/b",
    });
    await wait(30);
    assert.equal(
      page.all((n) => n.props["data-stub"] === "DmsRowButton").length,
      1,
    );
    const failure = page.find(
      "DmsEmptyState",
      (n) => n.props.variant === "error",
    );
    assert.equal(failure?.props.title, "dms_automation.library.usageLoadError");
    assert.doesNotMatch(page.text(), /dms_automation\.library\.unused/);
    page.unmount();
  });
});

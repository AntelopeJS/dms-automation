import { computed, ref } from "vue";
import type { EditorContext } from "./useEditorContext";
import type { GraphNode } from "../../../composables/useGraphConnect";
import { cloneGraph } from "../../utils/editor/graphShape";
import type { AutomationTemplateApi } from "./useEditorLoad";
import type { SubgraphNavigation } from "./useSubgraphNavigation";
import { configName } from "./valueGuards";

/** The instance as a local group: the template's subgraph cloned in, the instance's own ports kept when it carries any. */
function forkedGroup(
  node: GraphNode,
  template: AutomationTemplateApi,
): GraphNode {
  const updated: GraphNode = {
    ...node,
    subgraph: cloneGraph(template.subgraph),
    ports:
      Array.isArray(node.ports) && node.ports.length > 0
        ? node.ports.map((p) => ({ ...p }))
        : template.ports.map((p) => ({ ...p })),
  };
  delete updated.templateId;
  return updated;
}

/** Turning a template instance back into a local group. */
export function useForkToLocal(ctx: EditorContext, nav: SubgraphNavigation) {
  const errorPresenter = useApiErrorPresenter();
  const {
    $authFetch,
    currentGraph,
    isCurrentGraphReadOnly,
    selected,
    selectedNode,
    selectedNodeId,
    subgraphFrames,
    subgraphPath,
    t,
    toast,
  } = ctx;
  const { onUpdateNode } = nav;

  const forkTarget = computed<GraphNode | null>(() => {
    if (!selected.value) return null;
    if (isCurrentGraphReadOnly.value && subgraphFrames.value.length >= 2) {
      const parent = subgraphFrames.value.at(-1)?.groupNode;
      if (parent && parent.kind === "group" && parent.templateId) return parent;
    }
    const sel = selectedNode.value;
    if (sel && currentGraph.value && sel.kind === "group" && sel.templateId)
      return sel;
    return null;
  });

  const canForkToLocal = computed<boolean>(() => forkTarget.value !== null);

  const forkOpen = ref<boolean>(false);
  const forkSubmitting = ref<boolean>(false);
  const forkError = ref<ReturnType<typeof errorPresenter.resolveError>>(null);

  function openFork() {
    if (!canForkToLocal.value) return;
    forkError.value = null;
    forkSubmitting.value = false;
    forkOpen.value = true;
  }

  function convertTemplateInstanceToLocal(
    node: GraphNode,
    template: AutomationTemplateApi,
  ): void {
    const updated = forkedGroup(node, template);

    if (isCurrentGraphReadOnly.value && subgraphPath.value.length > 1) {
      subgraphPath.value = subgraphPath.value.slice(0, -1);
      selectedNodeId.value = updated.id;
    }

    onUpdateNode(updated);
  }

  async function submitFork() {
    const target = forkTarget.value;
    const templateId = target?.templateId;
    if (!target || !templateId) return;
    forkSubmitting.value = true;
    forkError.value = null;
    try {
      const tpl = await $authFetch<AutomationTemplateApi>(
        `/api/automation/templates/${templateId}`,
      );
      convertTemplateInstanceToLocal(target, tpl);
      forkOpen.value = false;
      toast.add({
        title: t("dms_automation.editor.forked", {
          name: target.label || configName(target) || tpl.name,
        }),
        color: "success",
        icon: "i-ph-check-circle",
      });
    } catch (e) {
      forkError.value = errorPresenter.resolveError(e, {
        fallbackKey: "dms_automation.editor.forkModal.error",
      });
    } finally {
      forkSubmitting.value = false;
    }
  }

  return {
    canForkToLocal,
    forkOpen,
    forkSubmitting,
    forkError,
    openFork,
    submitFork,
  };
}

export type ForkToLocal = ReturnType<typeof useForkToLocal>;

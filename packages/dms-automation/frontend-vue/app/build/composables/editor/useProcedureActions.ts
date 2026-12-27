import type { EditorContext } from "./useEditorContext";
import type { DraftProblems } from "./useDraftProblems";
import type { UnsavedGuards } from "./useUnsavedGuards";

/** Creating, deleting and exporting a procedure. */
export function useProcedureActions(
  ctx: EditorContext,
  problems: DraftProblems,
  guards: UnsavedGuards,
) {
  const errorPresenter = useApiErrorPresenter();
  const {
    $authFetch,
    confirmFrom,
    newProcedureOpen,
    props,
    selected,
    t,
    toast,
  } = ctx;
  const { savedName, summariesRead } = problems;
  const { confirmDiscard, openProcedure } = guards;

  async function onCreated(id: string) {
    await summariesRead.refresh();
    await openProcedure(id);
  }

  async function onCreate() {
    if (!(await confirmDiscard())) return;
    newProcedureOpen.value = true;
  }

  async function onDelete() {
    const current = selected.value;
    if (!current) return;
    const name = savedName.value;
    await confirmFrom(`${props.apiUrl}/procedures/{{row.id}}/delete-confirm`, {
      params: { id: current._id },
      onConfirm: async () => {
        await $authFetch(`${props.apiUrl}/procedures/${current._id}`, {
          method: "DELETE",
        });
        selected.value = null;
        void openProcedure(null);
        toast.add({
          title: t("dms_automation.editor.deleted", { name }),
          color: "success",
          icon: "i-ph-check-circle",
        });
        void summariesRead.refresh();
      },
    });
  }

  async function onExport() {
    const current = selected.value;
    if (!current) return;
    let data: unknown;
    try {
      data = await $authFetch<unknown>(
        `${props.apiUrl}/procedures/${current._id}/export`,
      );
    } catch (error) {
      errorPresenter.presentError(error, {
        fallbackKey: "dms_automation.editor.exportError",
      });
      return;
    }
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${current.name.replace(/[^\w-]+/g, "-").toLowerCase() || "procedure"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return {
    onCreated,
    onCreate,
    onDelete,
    onExport,
  };
}

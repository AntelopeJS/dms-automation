import { onBeforeUnmount } from "vue";
import { editableRecord, type EditorContext } from "./useEditorContext";
import type {
  GroupPort,
  ProcedureGraph,
} from "../../../composables/useGraphConnect";
import type { ProcedureRecord } from "../../types/editor";

interface AutomationTemplateApi {
  _id: string;
  name: string;
  description?: string;
  icon?: string;
  ports: GroupPort[];
  subgraph: ProcedureGraph;
  updated_at: string;
}

/** What the API answers for a procedure that is gone, and for one whose stored graph cannot be read. */
const MISSING_STATUSES = new Set<number | undefined>([404, 400]);

/** A template as the record the editor works on; `enabled` is pinned to true so the disabled banner never shows for it. */
function templateAsProcedure(tpl: AutomationTemplateApi): ProcedureRecord {
  return editableRecord({
    _id: tpl._id,
    name: tpl.name,
    description: tpl.description ?? "",
    enabled: true,
    graph: tpl.subgraph,
    updated_at: tpl.updated_at,
  });
}

/** The procedure `id` names, or the last updated one without an id. None when there is no such procedure to open. */
export async function readProcedure(
  { $authFetch, props }: EditorContext,
  id: string | null,
  signal?: AbortSignal,
): Promise<ProcedureRecord | null> {
  const url = `${props.apiUrl}/procedures`;
  if (id === null) {
    const { results } = await $authFetch<{ results: ProcedureRecord[] }>(
      `${url}?limit=1`,
      { signal },
    );
    return results[0] ?? null;
  }
  try {
    const record = await $authFetch<ProcedureRecord>(
      `${url}/${encodeURIComponent(id)}`,
      { signal },
    );
    return record._id === id ? record : null;
  } catch (error) {
    if (MISSING_STATUSES.has(apiErrorStatus(error))) return null;
    throw error;
  }
}

/** Reads what the builder opens, the procedure `?selected=` names or the template `?template=` names, and opens it. */
export function useEditorLoad(ctx: EditorContext) {
  const {
    editorMode,
    editorTemplateId,
    loadError,
    missingProcedureId,
    queryValue,
    selected,
    t,
    templateIcon,
    templateNotFound,
    templatePorts,
  } = ctx;

  const requestedId = queryValue("selected");
  const procedureRead = useApiData<ProcedureRecord | null>(
    editorMode.value === "procedure"
      ? `dms-automation-builder-procedure:${requestedId ?? ""}`
      : null,
    ({ signal }) => readProcedure(ctx, requestedId, signal),
  );
  onBeforeUnmount(() => procedureRead.clear());

  const templateRead = useApiData<AutomationTemplateApi>(
    () =>
      editorTemplateId.value
        ? `/api/automation/templates/${editorTemplateId.value}`
        : null,
    { refreshOnPageRefresh: false },
  );
  onBeforeUnmount(() => templateRead.clear());

  function openRequested() {
    const error = procedureRead.error.value;
    if (error) {
      loadError.value = describeApiError(error);
      return;
    }
    const record = procedureRead.data.value;
    if (record) selected.value = editableRecord(record);
    else missingProcedureId.value = requestedId;
  }

  function openTemplate() {
    const id = editorTemplateId.value;
    if (!id) {
      templateNotFound.value = true;
      loadError.value = t("dms_automation.editor.templateNotFound");
      return;
    }
    const error = templateRead.error.value;
    const tpl = templateRead.data.value;
    if (error || !tpl) {
      templateNotFound.value = apiErrorStatus(error) === 404;
      loadError.value = templateNotFound.value
        ? t("dms_automation.editor.templateNotFound")
        : describeApiError(error);
      selected.value = null;
      templatePorts.value = [];
      return;
    }
    templateNotFound.value = false;
    loadError.value = null;
    selected.value = templateAsProcedure(tpl);
    templateIcon.value = tpl.icon || "i-ph-package";
    templatePorts.value = Array.isArray(tpl.ports)
      ? tpl.ports.map((p) => ({ ...p }))
      : [];
  }

  return {
    procedureRead,
    templateRead,
    openRequested,
    openTemplate,
  };
}

export type EditorLoad = ReturnType<typeof useEditorLoad>;

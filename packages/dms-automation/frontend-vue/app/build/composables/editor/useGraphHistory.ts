import { computed, ref, shallowRef } from "vue";
import type { EditorContext } from "./useEditorContext";
import type {
  GroupPort,
  ProcedureGraph,
} from "../../../composables/useGraphConnect";
import { cloneGraph, repeatableChangeKey } from "../../utils/editor/graphShape";
import type { ProcedureRecord, ProcedureSnapshot } from "../../types/editor";

/** A step of the history: the graph, and in template mode the template's ports. */
interface HistoryEntry {
  graph: ProcedureGraph;
  ports: GroupPort[];
}

interface ChangeBurst {
  key: string | null;
  at: number;
}

/** The draft's undo history, and the snapshot a save is compared against. */
export function useGraphHistory(ctx: EditorContext) {
  const { editorMode, savedSnapshot, selected, templatePorts } = ctx;

  const graphHistory = shallowRef<HistoryEntry[]>([]);
  const graphHistoryIndex = ref<number>(-1);

  const HISTORY_LIMIT = 100;

  function takeSnapshot(p: ProcedureRecord): ProcedureSnapshot {
    const snapshot: ProcedureSnapshot = {
      name: p.name,
      enabled: p.enabled,
      graph: cloneGraph(p.graph),
    };
    if (editorMode.value === "template") {
      snapshot.ports = templatePorts.value.map((port) => ({ ...port }));
    }
    return snapshot;
  }

  const HISTORY_MERGE_MS = 1000;
  let lastChange: ChangeBurst = { key: null, at: 0 };

  function entryOf(graph: ProcedureGraph): HistoryEntry {
    return {
      graph: cloneGraph(graph),
      ports: templatePorts.value.map((port) => ({ ...port })),
    };
  }

  function restore(entry: HistoryEntry | undefined) {
    if (!entry || !selected.value) return;
    selected.value.graph = cloneGraph(entry.graph);
    if (editorMode.value === "template")
      templatePorts.value = entry.ports.map((port) => ({ ...port }));
  }

  function pushHistory(g: ProcedureGraph, merge = false) {
    const current = graphHistory.value[graphHistoryIndex.value];
    const entry = entryOf(g);
    if (current && JSON.stringify(current) === JSON.stringify(entry)) return;
    const key = merge && current ? repeatableChangeKey(current.graph, g) : null;
    const now = Date.now();
    const sameBurst =
      key !== null &&
      key === lastChange.key &&
      now - lastChange.at < HISTORY_MERGE_MS;
    lastChange = { key, at: now };
    const kept = graphHistory.value.slice(
      0,
      graphHistoryIndex.value + (sameBurst ? 0 : 1),
    );
    graphHistory.value = [...kept, entry].slice(-HISTORY_LIMIT);
    graphHistoryIndex.value = graphHistory.value.length - 1;
  }

  function initHistoryAndSaved() {
    lastChange = { key: null, at: 0 };
    if (selected.value) {
      graphHistory.value = [entryOf(selected.value.graph)];
      graphHistoryIndex.value = 0;
      savedSnapshot.value = takeSnapshot(selected.value);
    } else {
      graphHistory.value = [];
      graphHistoryIndex.value = -1;
      savedSnapshot.value = null;
    }
  }

  const canUndo = computed<boolean>(() => graphHistoryIndex.value > 0);
  const canRedo = computed<boolean>(
    () => graphHistoryIndex.value < graphHistory.value.length - 1,
  );
  const isDirty = computed<boolean>(() => {
    if (!selected.value || !savedSnapshot.value) return false;
    return (
      JSON.stringify(takeSnapshot(selected.value)) !==
      JSON.stringify(savedSnapshot.value)
    );
  });

  function onUndo() {
    if (!canUndo.value || !selected.value) return;
    lastChange = { key: null, at: 0 };
    graphHistoryIndex.value--;
    restore(graphHistory.value[graphHistoryIndex.value]);
  }

  function onRedo() {
    if (!canRedo.value || !selected.value) return;
    lastChange = { key: null, at: 0 };
    graphHistoryIndex.value++;
    restore(graphHistory.value[graphHistoryIndex.value]);
  }

  return {
    takeSnapshot,
    pushHistory,
    initHistoryAndSaved,
    canUndo,
    canRedo,
    isDirty,
    onUndo,
    onRedo,
  };
}

export type GraphHistory = ReturnType<typeof useGraphHistory>;

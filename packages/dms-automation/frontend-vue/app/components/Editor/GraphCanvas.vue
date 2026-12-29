<script setup lang="ts">
import { h, markRaw, ref } from 'vue'
import GenericNode from './nodes/GenericNode.vue'
import GroupNode from './nodes/GroupNode.vue'
import GroupSentinel from './nodes/GroupSentinel.vue'
import { useCanvasEdges } from '../../build/composables/graphCanvas/edges'
import { connectionCheck, useConnections } from '../../build/composables/graphCanvas/connect'
import { useEdgeEvents } from '../../build/composables/graphCanvas/edgeEvents'
import { useLinkMenu } from '../../build/composables/graphCanvas/linkMenu'
import { useOffScreenNodes } from '../../build/composables/graphCanvas/offScreen'
import { useCanvasNodes } from '../../build/composables/graphCanvas/nodeData'
import { useNodePlacement } from '../../build/composables/graphCanvas/placement'
import { useCanvasSelection } from '../../build/composables/graphCanvas/selection'
import { MAX_ZOOM, MIN_ZOOM } from '../../build/composables/graphCanvas/types'
import type {
	CanvasEmits,
	CanvasProps,
	DraggedNodes,
	FlowController,
	Reveal,
} from '../../build/composables/graphCanvas/types'
import { useCanvasView } from '../../build/composables/graphCanvas/view'
import type { GroupPort, ProcedureGraph } from '../../composables/useGraphConnect'

const props = defineProps<CanvasProps>()

const emit = defineEmits<CanvasEmits>()

const toast = useToast()
const { processI18n } = useTranslation()
const { processText } = useComposedText()
const i18n = useI18n()
const { t } = i18n
const te = (key: string) => i18n.te(key)

function sentinelNode(side: 'in' | 'out') {
	return ({ id, data, selected }: { id: string; data: { ports?: GroupPort[] }; selected?: boolean }) =>
		h(GroupSentinel, { id, data, selected, side })
}

const nodeTypes = markRaw({
	genericNode: GenericNode,
	group: GroupNode,
	groupInput: sentinelNode('in'),
	groupOutput: sentinelNode('out'),
})

function emitGraph(g: ProcedureGraph) {
	emit('update:graph', g)
}

const reveal: Reveal = { pending: null }
const dragged: DraggedNodes = new Map()

const flowRef = ref<FlowController | null>(null)
const wrapRef = ref<HTMLElement | null>(null)

const canvasSelection = ref<string[]>([])

const { nodeKindUiByKind, handlesOf, vfNodes, menuName } = useCanvasNodes(props, { t, te, processI18n, processText }, dragged)
const vfEdges = useCanvasEdges(props, menuName)
const check = connectionCheck(props)

const { addNode, addTemplateInstance, onDragOver, onDrop } = useNodePlacement({
	props,
	flowRef,
	canvasSelection,
	nodeKindUiByKind,
	emitGraph,
	reveal,
	check,
	handlesOf,
})

defineExpose({ addNode, addTemplateInstance })

const { fitView, onNodesInitialized } = useCanvasView({
	props,
	flowRef,
	wrapRef,
	reveal,
})

const { watchNodes } = useOffScreenNodes(flowRef)

function onNodesMeasured() {
	onNodesInitialized()
	watchNodes()
}

const { onConnect, refusal, refusalShown, isValidConnection, onConnectEnd } = useConnections({
	props,
	t,
	toast,
	emitGraph,
	menuName,
	check,
	flowRef,
})

const { linkGroups, onLinkMenuOpen, canLink, linkChoice, onLink } = useLinkMenu({
	props,
	t,
	canvasSelection,
	check,
	handlesOf,
	menuName,
	onConnect,
})

const { onNodesChange, onDeleteNodes } = useCanvasSelection({
	props,
	emit,
	canvasSelection,
	dragged,
	emitGraph,
})

const {
	onEdgesChange,
	onKeydown,
	onEdgeUpdateStart,
	onEdgeUpdate,
	onNodeDoubleClick,
	onEdgeUpdateEnd,
} = useEdgeEvents({ props, emit, flowRef, emitGraph })
</script>

<template>
	<div
		ref="wrapRef"
		class="graph-canvas-wrap @container relative w-full h-full border-thin border-default rounded-lg overflow-hidden"
		@keydown="onKeydown"
		@dragover="onDragOver"
		@drop="onDrop"
	>
		<DmsFlowCanvas
			ref="flowRef"
			:nodes="vfNodes"
			:edges="vfEdges"
			:node-types="nodeTypes"
			:can-undo="readOnly ? undefined : !!canUndo"
			:can-redo="readOnly ? undefined : !!canRedo"
			:fit="fitView"
			:is-valid-connection="isValidConnection"
			:nodes-draggable="!readOnly"
			:nodes-connectable="!readOnly"
			:elements-selectable="true"
			:edges-updatable="!readOnly"
			:deletable-nodes="!readOnly"
			:fit-view-on-init="false"
			:min-zoom="MIN_ZOOM"
			:max-zoom="MAX_ZOOM"
			@nodes-initialized="onNodesMeasured"
			@connect="onConnect"
			@connect-end="onConnectEnd"
			@nodes-change="onNodesChange"
			@delete-nodes="onDeleteNodes"
			@undo="emit('undo')"
			@redo="emit('redo')"
			@edges-change="onEdgesChange"
			@edge-update-start="onEdgeUpdateStart"
			@edge-update="onEdgeUpdate"
			@edge-update-end="onEdgeUpdateEnd"
			@node-double-click="onNodeDoubleClick"
		>
			<!-- One row along the top edge: the breadcrumb (shrinks, truncated by
			     its owner) and the toolbar (Undo / Redo, the link menu and the
			     selection's group actions; saving lives in the editor's bar). A
			     read-only template-instance view keeps only the group actions
			     (Fork). The row lets pointer events through between the two.
			     Provided unconditionally: DmsFlowCanvas reads its panel slots
			     once, so a slot added later would never render. -->
			<template #top-left>
				<div class="pointer-events-none flex w-[calc(100cqw-1.5rem)] items-start justify-between gap-2">
					<!-- The breadcrumb takes what the toolbar leaves (6rem at least),
					     the toolbar wraps only past that. -->
					<div class="min-w-24 flex-1 basis-0">
						<div class="pointer-events-auto w-fit max-w-full">
							<slot name="breadcrumb" />
						</div>
					</div>
					<div
						v-if="canLink || $slots.groupActions"
						class="pointer-events-auto flex min-w-0 flex-wrap items-center justify-end gap-1 rounded-lg border-thin border-default bg-elevated p-1 shadow-md"
					>
						<template v-if="canLink">
							<!-- Links the selected step can make, for keyboard users: an
							     icon, so the row stays on one line. -->
							<UTooltip :text="$t('dms_automation.editor.canvas.link.label')">
								<USelectMenu
									:model-value="linkChoice"
									:items="linkGroups"
									virtualize
									size="sm"
									variant="ghost"
									icon="i-ph-flow-arrow"
									:aria-label="$t('dms_automation.editor.canvas.link.label')"
									:search-input="{ placeholder: $t('dms_automation.editor.canvas.link.search') }"
									:content="{ align: 'end' }"
									:ui="{ content: 'min-w-72', base: 'ps-1.5 pe-1.5', leading: 'static p-0', placeholder: 'hidden', trailing: 'hidden' }"
									@update:open="onLinkMenuOpen"
									@update:model-value="onLink"
								>
									<template #empty>
										{{ $t('dms_automation.editor.canvas.link.empty') }}
									</template>
								</USelectMenu>
							</UTooltip>
							<div v-if="$slots.groupActions" class="mx-1 h-5 w-px bg-default" />
						</template>
						<slot name="groupActions" />
					</div>
				</div>
			</template>
		</DmsFlowCanvas>
		<!-- Above the shared toolbar, which owns the bottom centre. -->
		<p
			v-if="refusalShown"
			role="status"
			class="pointer-events-none absolute inset-x-0 bottom-20 z-10 mx-auto flex w-fit max-w-sm items-center gap-1.5 rounded-md border-thin border-warning/40 bg-elevated px-2 py-1 text-xs text-warning shadow-md"
		>
			<UIcon name="i-ph-prohibit" class="size-3.5 shrink-0" />
			{{ refusal }}
		</p>
	</div>
</template>

<style>
/* The top row spans the canvas: between the breadcrumb and the toolbar, the
   pane under it stays draggable. Vue Flow sets the panel's pointer-events
   inline, hence the !important. */
.graph-canvas-wrap .vue-flow__panel.top.left {
	pointer-events: none !important;
}

/* With the inspector open the canvas is too narrow for the minimap and the
   centred toolbar side by side: the minimap would cover the toolbar's right
   end, its Fit button included. */
@container (max-width: 48rem) {
	.graph-canvas-wrap .vue-flow__minimap {
		display: none;
	}
}

.graph-canvas-wrap .vue-flow__node {
	contain-intrinsic-size: auto 14rem auto 7rem;
}

.graph-canvas-wrap .vue-flow__node[data-off-screen] {
	content-visibility: auto;
}

/* Ports keep their small dot but take a 24px target (WCAG 2.5.8). */
.dms-automation-node .vue-flow__handle::before {
	content: '';
	position: absolute;
	inset: calc(var(--spacing) * -2);
}

/* Trigger edges (control flow) take the info role, data edges the success
   role, dashed; theme tokens only (AU-15). The `.edge-*` class out-specifies
   DmsFlowCanvas's generic `.vue-flow__edge-path` rule. */
.vue-flow__edge.edge-trigger .vue-flow__edge-path {
	stroke: var(--ui-info);
	stroke-width: 2;
}

.vue-flow__edge.edge-data .vue-flow__edge-path {
	stroke: var(--ui-success);
	stroke-width: 2;
	stroke-dasharray: 4 4;
}

.vue-flow__edge.edge-trigger.edge-taken .vue-flow__edge-path {
	stroke: var(--ui-success);
	stroke-width: 2.5;
}

.vue-flow__edge.edge-trigger.edge-failed .vue-flow__edge-path {
	stroke: var(--ui-error);
	stroke-width: 2.5;
}

.vue-flow__edge.edge-trigger.edge-idle .vue-flow__edge-path {
	opacity: 0.35;
}

/* Selected / focused edge highlight. The doubled `.edge-*` class lifts
   specificity above DmsFlowCanvas's own selected rule, which would repaint the
   edge in the accent and erase the trigger-vs-data distinction. */
.vue-flow__edge.edge-trigger.selected .vue-flow__edge-path,
.vue-flow__edge.edge-data.selected .vue-flow__edge-path,
.vue-flow__edge.edge-trigger:focus .vue-flow__edge-path,
.vue-flow__edge.edge-data:focus .vue-flow__edge-path,
.vue-flow__edge.edge-trigger:focus-visible .vue-flow__edge-path,
.vue-flow__edge.edge-data:focus-visible .vue-flow__edge-path {
	stroke: var(--ui-warning);
	stroke-width: 3;
}
</style>

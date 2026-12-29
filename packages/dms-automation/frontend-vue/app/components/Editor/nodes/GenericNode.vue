<script setup lang="ts">
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import { dataStyle, triggerStyle } from './styles'
import { portLabel, type NodeRole } from '../../../utils/describe'
import { dataCategoryLabel } from '../../../utils/dataCategory'
import type { PortRef } from '../../../composables/useAutomationNodeKinds'
import type { TraceStep } from '../../../composables/useAutomationRuns'
import NodeFrame from '../../../build/components/editor/NodeFrame.vue'

/** The last run's outcome of the node, drawn over the canvas. */
export interface NodeRunState {
	status: TraceStep['status'] | 'skipped'
	durationMs?: number | null
}

interface NodeData {
	label?: string
	typeName?: string
	icon?: string
	role?: NodeRole
	/** Module that registered the node's type, when not this one. */
	module?: string
	summary?: string
	run?: NodeRunState | null
	issue?: { severity: 'error' | 'warning'; message: string } | null
	/** Small uppercase badge in the top-right of the header (data nodes). */
	category?: string
	hasTriggerIn?: boolean
	hasMainTriggerOut?: boolean
	triggerOuts?: string[]
	dataIns?: PortRef[]
	dataOuts?: PortRef[]
}

const props = defineProps<{
	id: string
	data: NodeData
	selected?: boolean
}>()

const hasTriggerIn = computed(() => props.data?.hasTriggerIn !== false)
const hasMainTriggerOut = computed(() => props.data?.hasMainTriggerOut !== false)
const triggerOuts = computed<string[]>(() => props.data?.triggerOuts ?? [])
const dataIns = computed<PortRef[]>(() => props.data?.dataIns ?? [])
const dataOuts = computed<PortRef[]>(() => props.data?.dataOuts ?? [])

const ROLE_TEXT: Record<NodeRole, string> = {
	trigger: 'text-info',
	flow: 'text-warning',
	data: 'text-success',
	action: 'text-primary',
	helper: 'text-secondary',
	group: 'text-muted',
}

const roleClass = computed(() => ROLE_TEXT[props.data?.role ?? 'flow'])

const { processI18n } = useTranslation()
const i18n = useI18n()
const { t } = i18n
const te = (key: string) => i18n.te(key)

const categoryLabel = computed(() => {
	const category = props.data?.category
	if (!category) return undefined
	return dataCategoryLabel(category, { t, te }, props.data?.module)
})

const portText = (port: PortRef) => portLabel(port, processI18n)
const portHint = (port: PortRef) => (portText(port) === port.name ? undefined : port.name)

const eyebrow = computed(() => {
	const d = props.data
	if (d?.label && d.label !== d.typeName) return d.typeName
	return processI18n(`$dms_automation.nodes.role.${d?.role ?? 'flow'}`)
})

interface BodyRow {
	leftDataIn?: PortRef
	rightTriggerOut?: string
	rightDataOut?: PortRef
}

const rows = computed<BodyRow[]>(() => {
	const r: BodyRow[] = []
	const ti = [...triggerOuts.value]
	const di = [...dataIns.value]
	const dout = [...dataOuts.value]
	while (ti.length > 0) r.push({ leftDataIn: di.shift(), rightTriggerOut: ti.shift() })
	const remaining = Math.max(di.length, dout.length)
	for (let i = 0; i < remaining; i++) r.push({ leftDataIn: di[i], rightDataOut: dout[i] })
	return r
})
</script>

<template>
	<NodeFrame
		class="generic-node w-57.5"
		header-class="items-start"
		run-pill-class="mt-0.5"
		:selected="selected"
		:run="data.run"
		:issue="data.issue"
	>
		<template #header>
			<Handle v-if="hasTriggerIn" id="trigger-in" type="target" :position="Position.Left" :style="triggerStyle" />
			<UIcon :name="data.icon || 'i-ph-circle'" class="mt-3 size-4 shrink-0" :class="roleClass" />
			<div class="flex min-w-0 flex-1 flex-col">
				<span class="truncate font-label text-3xs tracking-wider uppercase" :class="roleClass">
					{{ eyebrow }}<template v-if="data.module"> · {{ data.module }}</template>
				</span>
				<span class="truncate text-sm font-medium text-highlighted">{{ data.label || data.typeName || 'Node' }}</span>
				<span v-if="data.summary" class="truncate font-label text-2xs text-muted">{{ data.summary }}</span>
			</div>
		</template>
		<template #header-trailing>
			<span v-if="categoryLabel" class="ml-auto shrink-0 text-3xs text-dimmed uppercase">{{ categoryLabel }}</span>
		</template>
		<template #header-end>
			<Handle v-if="hasMainTriggerOut" id="trigger-out-main" type="source" :position="Position.Right" :style="triggerStyle" />
		</template>

		<div v-if="rows.length > 0" class="py-2 text-xs text-dimmed">
			<div v-for="(row, i) in rows" :key="i" class="relative flex items-stretch py-1">
				<div class="flex flex-1 items-center gap-1 pl-3">
					<template v-if="row.leftDataIn">
						<Handle :id="`data-in-${row.leftDataIn.name}`" type="target" :position="Position.Left" :style="dataStyle" />
						<span :title="portHint(row.leftDataIn)">{{ portText(row.leftDataIn) }}</span>
					</template>
				</div>
				<div class="flex flex-1 items-center justify-end gap-1 pr-3">
					<template v-if="row.rightTriggerOut">
						<span>{{ row.rightTriggerOut }}</span>
						<Handle :id="`trigger-out-${row.rightTriggerOut}`" type="source" :position="Position.Right" :style="triggerStyle" />
					</template>
					<template v-else-if="row.rightDataOut">
						<span :title="portHint(row.rightDataOut)">{{ portText(row.rightDataOut) }}</span>
						<Handle :id="`data-out-${row.rightDataOut.name}`" type="source" :position="Position.Right" :style="dataStyle" />
					</template>
				</div>
			</div>
		</div>
	</NodeFrame>
</template>

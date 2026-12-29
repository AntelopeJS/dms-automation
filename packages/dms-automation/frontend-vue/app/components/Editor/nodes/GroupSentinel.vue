<script setup lang="ts">
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import type { GroupPort } from '../../../composables/useGraphConnect'
import { dataHandleStyle, triggerStyle } from './styles'

interface NodeData {
	ports?: GroupPort[]
}

const props = defineProps<{
	id: string
	data: NodeData
	selected?: boolean
	side: 'in' | 'out'
}>()

const isInput = computed(() => props.side === 'in')
const handleDirection = computed(() => (isInput.value ? 'source' : 'target'))
const handlePosition = computed(() =>
	isInput.value ? Position.Right : Position.Left,
)
const handlePrefix = computed(() => (isInput.value ? 'groupInput' : 'groupOutput'))
const handleVerb = computed(() => (isInput.value ? 'out' : 'in'))
const headerIcon = computed(() => (isInput.value ? 'i-ph-sign-in' : 'i-ph-sign-out'))
const { t } = useI18n()
const headerLabel = computed(() =>
	t(isInput.value ? 'dms_automation.nodes.groupInput' : 'dms_automation.nodes.groupOutput'),
)
const emptyText = computed(() =>
	t(isInput.value ? 'dms_automation.nodes.noInputPorts' : 'dms_automation.nodes.noOutputPorts'),
)

const ports = computed<GroupPort[]>(() =>
	Array.isArray(props.data?.ports) ? props.data.ports : [],
)

const dataPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'data' && p.direction === props.side),
)
const triggerPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'trigger' && p.direction === props.side),
)

const mainTrigger = computed(
	() => triggerPorts.value.find((p) => p.name === 'main') ?? null,
)
const extraTrigger = computed(() =>
	triggerPorts.value.filter((p) => p.name !== 'main'),
)

interface BodyRow {
	kind: 'trigger' | 'data'
	port: GroupPort
}
const bodyRows = computed<BodyRow[]>(() => [
	...extraTrigger.value.map((p) => ({ kind: 'trigger' as const, port: p })),
	...dataPorts.value.map((p) => ({ kind: 'data' as const, port: p })),
])

function handleId(row: BodyRow): string {
	return `${handlePrefix.value}-${row.kind}-${handleVerb.value}-${row.port.name}`
}
</script>

<template>
	<div
		class="dms-automation-node relative min-w-45 rounded-lg border-thin border-dashed bg-elevated/40 opacity-90"
		:class="selected ? 'border-primary ring-1 ring-primary' : 'border-default'"
	>
		<!-- Header: main trigger handle on the appropriate edge mirrors
		     GroupNode title-bar layout. -->
		<div
			class="relative flex items-center gap-2 px-3 py-1.5 border-b-thin border-dashed border-default rounded-t-md"
		>
			<Handle
				v-if="mainTrigger"
				:id="`${handlePrefix}-trigger-${handleVerb}-${mainTrigger.name}`"
				:type="handleDirection"
				:position="handlePosition"
				:style="triggerStyle"
			/>
			<UIcon :name="headerIcon" class="text-dimmed" />
			<div class="text-dimmed text-xs font-medium uppercase tracking-wide">
				{{ headerLabel }}
			</div>
		</div>

		<!-- Body: trigger extras + data ports, one per row. Layout mirrors
		     GroupNode.vue: row is `relative` so each Handle (absolute)
		     anchors to its row's vertical center; an inner flex-1 column
		     reserves a track for the label so the absolute handle doesn't
		     crowd it on narrow nodes. -->
		<div v-if="bodyRows.length > 0" class="py-2 text-xs text-dimmed">
			<div
				v-for="(row, idx) in bodyRows"
				:key="`${row.kind}-${idx}`"
				class="relative flex items-stretch py-1"
			>
				<div
					class="flex-1 flex items-center gap-1"
					:class="isInput ? 'justify-end pr-3' : 'pl-3'"
				>
					<span>{{ row.port.name }}</span>
					<Handle
						:id="handleId(row)"
						:type="handleDirection"
						:position="handlePosition"
						:style="row.kind === 'trigger' ? triggerStyle : dataHandleStyle(row.port)"
					/>
				</div>
			</div>
		</div>
		<div
			v-else-if="!mainTrigger"
			class="py-2 px-3 text-xs text-dimmed italic"
		>
			{{ emptyText }}
		</div>
	</div>
</template>

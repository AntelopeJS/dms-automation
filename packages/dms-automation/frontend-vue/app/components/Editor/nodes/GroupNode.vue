<script setup lang="ts">
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import type { GroupPort } from '../../../composables/useGraphConnect'
import type { NodeRunState } from './GenericNode.vue'
import NodeFrame from '../../../build/components/editor/NodeFrame.vue'
import { dataHandleStyle, triggerStyle } from './styles'

interface NodeData {
	label?: string
	templateId?: string
	ports?: GroupPort[]
	run?: NodeRunState | null
	issue?: { severity: 'error' | 'warning'; message: string } | null
}

const props = defineProps<{
	id: string
	data: NodeData
	selected?: boolean
}>()

const ports = computed<GroupPort[]>(() =>
	Array.isArray(props.data?.ports) ? props.data.ports : [],
)

const triggerInPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'trigger' && p.direction === 'in'),
)
const triggerOutPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'trigger' && p.direction === 'out'),
)
const dataInPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'data' && p.direction === 'in'),
)
const dataOutPorts = computed(() =>
	ports.value.filter((p) => p.kind === 'data' && p.direction === 'out'),
)

const isTemplateInstance = computed(() => Boolean(props.data?.templateId))

const headerIcon = computed(() =>
	isTemplateInstance.value ? 'i-ph-link' : 'i-ph-package',
)

const mainTriggerIn = computed(
	() => triggerInPorts.value.find((p) => p.name === 'main') ?? null,
)
const mainTriggerOut = computed(
	() => triggerOutPorts.value.find((p) => p.name === 'main') ?? null,
)
const extraTriggerIn = computed(() =>
	triggerInPorts.value.filter((p) => p.name !== 'main'),
)
const extraTriggerOut = computed(() =>
	triggerOutPorts.value.filter((p) => p.name !== 'main'),
)

interface BodyRow {
	kind: 'trigger' | 'data'
	port: GroupPort
}
const leftRows = computed<BodyRow[]>(() => [
	...extraTriggerIn.value.map((p) => ({ kind: 'trigger' as const, port: p })),
	...dataInPorts.value.map((p) => ({ kind: 'data' as const, port: p })),
])
const rightRows = computed<BodyRow[]>(() => [
	...extraTriggerOut.value.map((p) => ({ kind: 'trigger' as const, port: p })),
	...dataOutPorts.value.map((p) => ({ kind: 'data' as const, port: p })),
])
const bodyRowCount = computed(() =>
	Math.max(leftRows.value.length, rightRows.value.length),
)
const hasAnyPorts = computed(
	() =>
		mainTriggerIn.value !== null ||
		mainTriggerOut.value !== null ||
		bodyRowCount.value > 0,
)
</script>

<template>
	<NodeFrame
		class="min-w-55"
		header-class="items-center"
		run-pill-class="ml-auto"
		:selected="selected"
		:run="data.run"
		:issue="data.issue"
	>
		<!-- Header — main trigger-in (left) / main trigger-out (right), mirroring
		     the GenericNode convention. -->
		<template #header>
			<Handle
				v-if="mainTriggerIn"
				:id="`group-trigger-in-${mainTriggerIn.name}`"
				type="target"
				:position="Position.Left"
				:style="triggerStyle"
			/>
			<div class="relative">
				<UIcon :name="headerIcon" class="size-4 text-primary" />
			</div>
			<div class="truncate text-sm font-medium text-highlighted">
				{{ data.label }}
			</div>
			<span
				v-if="isTemplateInstance"
				class="ml-auto inline-flex items-center gap-1 rounded-sm bg-primary/10 px-1.5 py-0.5 text-3xs uppercase tracking-wide text-primary"
				:title="$t('dms_automation.nodes.linkedHint')"
			>
				<UIcon name="i-ph-link" class="w-3 h-3" />
				{{ $t('dms_automation.nodes.linked') }}
			</span>
		</template>
		<template #header-end>
			<Handle
				v-if="mainTriggerOut"
				:id="`group-trigger-out-${mainTriggerOut.name}`"
				type="source"
				:position="Position.Right"
				:style="triggerStyle"
			/>
		</template>

		<!-- Body rows: trigger-in extras + data-in on the left, trigger-out
		     extras + data-out on the right. -->
		<div v-if="bodyRowCount > 0" class="py-2 text-xs text-dimmed">
			<div
				v-for="i in bodyRowCount"
				:key="`row-${i - 1}`"
				class="relative flex items-stretch py-1"
			>
				<div class="flex-1 flex items-center gap-1 pl-3">
					<template v-if="leftRows[i - 1]">
						<Handle
							:id="`group-${leftRows[i - 1]!.kind}-in-${leftRows[i - 1]!.port.name}`"
							type="target"
							:position="Position.Left"
							:style="leftRows[i - 1]!.kind === 'trigger' ? triggerStyle : dataHandleStyle(leftRows[i - 1]!.port)"
						/>
						<span>{{ leftRows[i - 1]!.port.name }}</span>
					</template>
				</div>
				<div class="flex-1 flex items-center justify-end gap-1 pr-3">
					<template v-if="rightRows[i - 1]">
						<span>{{ rightRows[i - 1]!.port.name }}</span>
						<Handle
							:id="`group-${rightRows[i - 1]!.kind}-out-${rightRows[i - 1]!.port.name}`"
							type="source"
							:position="Position.Right"
							:style="rightRows[i - 1]!.kind === 'trigger' ? triggerStyle : dataHandleStyle(rightRows[i - 1]!.port)"
						/>
					</template>
				</div>
			</div>
		</div>
		<div
			v-else-if="!hasAnyPorts"
			class="py-2 px-3 text-xs text-dimmed italic"
		>
			{{ $t('dms_automation.nodes.noPorts') }}
		</div>
	</NodeFrame>
</template>

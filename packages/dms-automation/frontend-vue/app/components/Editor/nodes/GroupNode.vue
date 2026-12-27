<script setup lang="ts">
import { computed } from 'vue'
import { Handle, Position } from '@vue-flow/core'
import type { GroupPort } from '../../../composables/useGraphConnect'
import { describeDuration } from '../../../utils/describe'
import type { NodeRunState } from './GenericNode.vue'

interface NodeData {
	label?: string
	icon?: string
	typeId?: string
	templateId?: string
	templateName?: string
	ports?: GroupPort[]
	config?: { name?: string }
	subgraph?: unknown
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

const borderClass = computed(() => {
	if (props.selected) return 'border-primary ring-1 ring-primary'
	if (props.data?.run?.status === 'failed' || props.data?.issue?.severity === 'error') return 'border-error'
	if (props.data?.issue?.severity === 'warning') return 'border-warning/70'
	if (props.data?.run?.status === 'ok') return 'border-success/60'
	return 'border-default'
})

const dimmed = computed(() => props.data?.run?.status === 'skipped')

const isTemplateInstance = computed(() => Boolean(props.data?.templateId))

const title = computed(() => props.data?.label ?? props.data?.config?.name)

const headerIcon = computed(() =>
	isTemplateInstance.value ? 'i-ph-link' : 'i-ph-package',
)

import { dataHandleStyle, triggerStyle } from './styles'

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

interface LeftRow {
	kind: 'trigger' | 'data'
	port: GroupPort
}
interface RightRow {
	kind: 'trigger' | 'data'
	port: GroupPort
}
const leftRows = computed<LeftRow[]>(() => [
	...extraTriggerIn.value.map((p) => ({ kind: 'trigger' as const, port: p })),
	...dataInPorts.value.map((p) => ({ kind: 'data' as const, port: p })),
])
const rightRows = computed<RightRow[]>(() => [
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
	<div
		class="dms-automation-node group-node relative min-w-55 rounded-lg border-thin bg-default shadow-sm transition-opacity"
		:class="[borderClass, dimmed ? 'opacity-50' : '']"
	>
		<!-- Header — main trigger-in (left) / main trigger-out (right), mirroring
		     the GenericNode convention. -->
		<div
			class="relative flex items-center gap-2 rounded-t-lg border-b-thin border-default bg-elevated px-3 py-2"
		>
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
				{{ title }}
			</div>
			<span
				v-if="isTemplateInstance"
				class="ml-auto inline-flex items-center gap-1 rounded-sm bg-primary/10 px-1.5 py-0.5 text-3xs uppercase tracking-wide text-primary"
				:title="$t('dms_automation.nodes.linkedHint')"
			>
				<UIcon name="i-ph-link" class="w-3 h-3" />
				{{ $t('dms_automation.nodes.linked') }}
			</span>
			<span
				v-if="data.run && data.run.status !== 'skipped'"
				class="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1 font-label text-3xs"
				:class="data.run.status === 'failed' ? 'bg-error/15 text-error' : 'bg-success/15 text-success'"
			>
				<UIcon :name="data.run.status === 'failed' ? 'i-ph-x' : 'i-ph-check'" class="size-3" />
				{{ describeDuration(data.run.durationMs) }}
			</span>
			<Handle
				v-if="mainTriggerOut"
				:id="`group-trigger-out-${mainTriggerOut.name}`"
				type="source"
				:position="Position.Right"
				:style="triggerStyle"
			/>
		</div>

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
							v-if="leftRows[i - 1]!.kind === 'trigger'"
							:id="`group-trigger-in-${leftRows[i - 1]!.port.name}`"
							type="target"
							:position="Position.Left"
							:style="triggerStyle"
						/>
						<Handle
							v-else
							:id="`group-data-in-${leftRows[i - 1]!.port.name}`"
							type="target"
							:position="Position.Left"
							:style="dataHandleStyle(leftRows[i - 1]!.port)"
						/>
						<span>{{ leftRows[i - 1]!.port.name }}</span>
					</template>
				</div>
				<div class="flex-1 flex items-center justify-end gap-1 pr-3">
					<template v-if="rightRows[i - 1]">
						<span>{{ rightRows[i - 1]!.port.name }}</span>
						<Handle
							v-if="rightRows[i - 1]!.kind === 'trigger'"
							:id="`group-trigger-out-${rightRows[i - 1]!.port.name}`"
							type="source"
							:position="Position.Right"
							:style="triggerStyle"
						/>
						<Handle
							v-else
							:id="`group-data-out-${rightRows[i - 1]!.port.name}`"
							type="source"
							:position="Position.Right"
							:style="dataHandleStyle(rightRows[i - 1]!.port)"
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
		<div
			v-if="data.issue"
			class="flex w-0 min-w-full items-start gap-1.5 rounded-b-lg border-t-thin px-3 py-1.5 text-2xs"
			:class="data.issue.severity === 'error' ? 'border-error/40 bg-error/10 text-error' : 'border-warning/40 bg-warning/10 text-warning'"
		>
			<UIcon name="i-ph-warning" class="mt-0.5 size-3 shrink-0" />
			<span class="line-clamp-2">{{ data.issue.message }}</span>
		</div>
	</div>
</template>

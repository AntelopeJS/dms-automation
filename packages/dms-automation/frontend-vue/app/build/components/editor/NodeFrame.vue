<script setup lang="ts">
import { computed } from 'vue'
import { describeDuration } from '../../../utils/describe'
import { STEP_LOOKS } from '../../../utils/stepLook'
import type { NodeRunState } from '../../../components/Editor/nodes/GenericNode.vue'

const props = defineProps<{
	selected?: boolean
	run?: NodeRunState | null
	issue?: { severity: 'error' | 'warning'; message: string } | null
	headerClass?: string
	runPillClass?: string
}>()

const borderClass = computed(() => {
	if (props.selected) return 'border-primary ring-1 ring-primary'
	if (props.run?.status === 'failed' || props.issue?.severity === 'error') return 'border-error'
	if (props.issue?.severity === 'warning') return 'border-warning/70'
	if (props.run?.status === 'ok') return 'border-success/60'
	return 'border-default'
})

const dimmed = computed(() => props.run?.status === 'skipped')
</script>

<template>
	<div
		class="dms-automation-node relative rounded-lg border-thin bg-default shadow-sm transition-opacity"
		:class="[borderClass, dimmed ? 'opacity-50' : '']"
	>
		<div
			class="relative flex gap-2 rounded-t-lg border-b-thin border-default bg-elevated px-3 py-2"
			:class="headerClass"
		>
			<slot name="header" />
			<span
				v-if="run && run.status !== 'skipped'"
				class="inline-flex shrink-0 items-center gap-1 rounded px-1 font-label text-3xs"
				:class="[runPillClass, STEP_LOOKS[run.status].badgeClass]"
			>
				<UIcon :name="STEP_LOOKS[run.status].mark" class="size-3" />
				{{ describeDuration(run.durationMs) }}
			</span>
			<slot v-else name="header-trailing" />
			<slot name="header-end" />
		</div>

		<slot />

		<div
			v-if="issue"
			class="flex w-0 min-w-full items-start gap-1.5 rounded-b-lg border-t-thin px-3 py-1.5 text-2xs"
			:class="issue.severity === 'error' ? 'border-error/40 bg-error/10 text-error' : 'border-warning/40 bg-warning/10 text-warning'"
		>
			<UIcon name="i-ph-warning" class="mt-0.5 size-3 shrink-0" />
			<span class="line-clamp-2">{{ issue.message }}</span>
		</div>
	</div>
</template>

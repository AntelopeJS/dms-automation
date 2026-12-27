<script setup lang="ts">
import { computed } from 'vue'
import type { RunDetail } from '../../composables/useAutomationRuns'
import { describeDateTime, describeDuration, stepTitle } from '../../utils/describe'

const props = defineProps<{ run: RunDetail; traceUrl: string }>()

const { processI18n } = useTranslation()
const { locale } = useI18n()
const { dateTimeFormat } = useRegionalFormat()

const NOTABLE_GAP = 0.2
const NOTABLE_GAP_MS = 5

interface Row {
	nodeId: string
	name: string
	before: number | null
	now: number | null
	/** This run never got to the step. */
	notReached: boolean
	tone: 'failed' | 'handled' | 'ok'
}

function reachedRows(before: ReadonlyMap<string, number | null>): Map<string, Row> {
	const rowsById = new Map<string, Row>()
	for (const step of props.run.trace.steps) {
		const row = rowsById.get(step.nodeId) ?? {
			nodeId: step.nodeId,
			name: stepTitle(step.name, processI18n),
			before: before.get(step.nodeId) ?? null,
			now: null,
			notReached: false,
			tone: 'ok',
		}
		if (step.durationMs !== null) row.now = (row.now ?? 0) + step.durationMs
		if (step.status === 'failed') row.tone = step.handled && row.tone !== 'failed' ? 'handled' : 'failed'
		rowsById.set(step.nodeId, row)
	}
	return rowsById
}

function addUnreachedRows(rowsById: Map<string, Row>, before: ReadonlyMap<string, number | null>) {
	const skippedNames = new Map(props.run.trace.skipped.map((s) => [s.nodeId, stepTitle(s.name, processI18n)]))
	const labels = new Map((props.run.graph?.nodes ?? []).flatMap((n) => (n.label ? [[n.id, n.label] as const] : [])))
	const reachedTopLevel = new Set([...rowsById.keys()].map((id) => id.split('__')[0]))
	const removed = (nodeId: string) => !!props.run.graph && !props.run.graph.nodes.some((n) => n.id === nodeId)
	for (const [flatId, ms] of before) {
		if (rowsById.has(flatId)) continue
		const nodeId = flatId.split('__')[0] ?? flatId
		if (nodeId !== flatId && reachedTopLevel.has(nodeId)) continue
		const row = rowsById.get(nodeId) ?? {
			nodeId,
			name:
				skippedNames.get(nodeId) ??
				labels.get(nodeId) ??
				(removed(nodeId) ? processI18n('$dms_automation.trace.compareRemoved') : nodeId),
			before: null,
			now: null,
			notReached: true,
			tone: 'ok',
		}
		if (row.notReached && ms !== null) row.before = (row.before ?? 0) + ms
		rowsById.set(nodeId, row)
	}
}

const rows = computed<Row[]>(() => {
	const before = new Map(Object.entries(props.run.lastSuccess?.stepDurations ?? {}))
	const rowsById = reachedRows(before)
	addUnreachedRows(rowsById, before)
	return [...rowsById.values()]
})

function gapOf(before: number | null, now: number | null): number | null {
	return before === null || now === null ? null : now - before
}

function gapClass(before: number | null, now: number | null): string {
	const gap = gapOf(before, now)
	if (gap === null || before === null || Math.abs(gap) <= Math.max(before * NOTABLE_GAP, NOTABLE_GAP_MS)) return 'text-muted'
	return gap > 0 ? 'text-warning' : 'text-success'
}

function describeGap(gap: number | null): string {
	if (gap === null || Math.round(gap) === 0) return ''
	return `${gap >= 0 ? '+' : '−'}${describeDuration(Math.abs(gap), locale.value)}`
}

const NOW_CLASS = { failed: 'text-error', handled: 'text-warning', ok: 'text-toned' } as const

const GRID = 'grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-x-3'
</script>

<template>
	<div v-if="run.lastSuccess" class="flex flex-col">
		<div :class="GRID" class="items-end border-b-thin border-default pb-1.5 font-label text-2xs text-dimmed uppercase">
			<span>{{ $t('dms_automation.trace.step') }}</span>
			<DmsLink :to="`${traceUrl}?run=${encodeURIComponent(run.lastSuccess.runId)}`" class="flex flex-col text-right hover:text-highlighted">
				<span>{{ $t('dms_automation.trace.compareLastSuccess') }}</span>
				<span class="whitespace-nowrap normal-case">{{ describeDateTime(run.lastSuccess.startedAt, dateTimeFormat) }}</span>
			</DmsLink>
			<span class="text-right">{{ $t('dms_automation.trace.now') }}</span>
			<span class="text-right">{{ $t('dms_automation.trace.compareGap') }}</span>
		</div>
		<div v-for="row in rows" :key="row.nodeId" :class="GRID" class="border-b-thin border-default py-1.5 text-xs">
			<span class="truncate" :class="row.notReached ? 'text-muted' : 'text-toned'">{{ row.name }}</span>
			<span class="text-right font-label text-muted tabular-nums">{{ describeDuration(row.before, locale) }}</span>
			<span v-if="row.notReached" class="text-right text-muted">{{ $t('dms_automation.trace.compareNotReached') }}</span>
			<span v-else class="text-right font-label tabular-nums" :class="NOW_CLASS[row.tone]">{{ describeDuration(row.now, locale) }}</span>
			<span class="text-right font-label tabular-nums" :class="gapClass(row.before, row.now)">{{ describeGap(gapOf(row.before, row.now)) }}</span>
		</div>
		<div :class="GRID" class="pt-1.5 text-xs font-medium">
			<span class="text-toned">{{ $t('dms_automation.trace.compareTotal') }}</span>
			<span class="text-right font-label text-muted tabular-nums">{{ describeDuration(run.lastSuccess.durationMs, locale) }}</span>
			<span class="text-right font-label text-toned tabular-nums">{{ describeDuration(run.durationMs, locale) }}</span>
			<span class="text-right font-label tabular-nums" :class="gapClass(run.lastSuccess.durationMs, run.durationMs)">
				{{ describeGap(gapOf(run.lastSuccess.durationMs, run.durationMs)) }}
			</span>
		</div>
	</div>
	<p v-else class="text-xs text-muted">{{ $t('dms_automation.trace.noSuccessYet') }}</p>
</template>

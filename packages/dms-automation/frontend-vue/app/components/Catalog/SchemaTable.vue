<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import { computed } from 'vue'
import { COMPACT_TABLE_UI } from '../../utils/compactTable'

interface JsonSchemaProperty {
	type?: string | string[]
	title?: string
	description?: string
	enum?: unknown[]
	default?: unknown
	format?: string
	items?: JsonSchemaProperty
	properties?: Record<string, JsonSchemaProperty>
	required?: string[]
	anyOf?: JsonSchemaProperty[]
	oneOf?: JsonSchemaProperty[]
}

const props = defineProps<{
	schema?: JsonSchemaProperty | null
}>()

const { processI18n } = useTranslation()
const { t } = useI18n()

const MAX_DEPTH = 3

function typeOf(p: JsonSchemaProperty): string {
	if (Array.isArray(p.type)) return p.type.join(' | ')
	if (p.type === 'array') return p.items ? `${typeOf(p.items)}[]` : 'array'
	if (p.type) return p.type
	const alternatives = p.anyOf ?? p.oneOf
	if (alternatives?.some((a) => a.type)) return alternatives.map(typeOf).join(' | ')
	return p.enum ? 'enum' : 'any'
}

interface Row {
	name: string
	depth: number
	type: string
	required: boolean
	description: string
	details: string
}

function rowsOf(schema: JsonSchemaProperty | null | undefined, prefix: string, depth: number): Row[] {
	const required = new Set(schema?.required ?? [])
	return Object.entries(schema?.properties ?? {}).flatMap(([key, p]) => {
		const details: string[] = []
		if (p.enum) details.push(p.enum.map(String).join(' · '))
		if (p.default !== undefined && p.default !== '') details.push(`default ${JSON.stringify(p.default)}`)
		const type = typeOf(p)
		const row: Row = {
			name: `${prefix}${key}`,
			depth,
			type: p.format ? `${type} (${p.format})` : type,
			required: required.has(key),
			description: [p.title, p.description].filter(Boolean).map((t) => processI18n(String(t))).join(' — '),
			details: details.join(', '),
		}
		const nested = p.type === 'array' ? p.items : p
		const children = depth < MAX_DEPTH ? rowsOf(nested, `${row.name}${p.type === 'array' ? '[].' : '.'}`, depth + 1) : []
		return [row, ...children]
	})
}

const rows = computed(() => rowsOf(props.schema, '', 0))
const hasDescriptions = computed(() => rows.value.some((r) => r.description || r.details))

const columns = computed<TableColumn<Row>[]>(() => [
	{
		accessorKey: 'name',
		header: t('dms_automation.library.schema.name'),
		meta: {
			class: { td: 'font-label text-highlighted' },
			style: { td: (cell) => ({ paddingInlineStart: `${0.75 + cell.row.original.depth}rem` }) },
		},
	},
	{ accessorKey: 'type', header: t('dms_automation.library.schema.type'), meta: { class: { td: 'font-label text-muted' } } },
	...(hasDescriptions.value
		? [{ accessorKey: 'description', header: t('dms_automation.library.schema.description'), meta: { class: { td: 'text-toned' } } }]
		: []),
])

const oneOf = computed(() =>
	(props.schema?.anyOf ?? props.schema?.oneOf ?? [])
		.map((a) => (a.required ?? []).join(' + '))
		.filter(Boolean)
		.join(', '),
)

/** Text with its `inline code` spans apart, to render them as code. */
function segments(text: string): { code: boolean; text: string }[] {
	return text
		.split(/`([^`]+)`/)
		.map((part, index) => ({ code: index % 2 === 1, text: part }))
		.filter((s) => s.text)
}
</script>

<template>
	<div v-if="rows.length" class="flex flex-col gap-2">
		<UTable :data="rows" :columns="columns" :ui="COMPACT_TABLE_UI">
			<template #type-cell="{ row }">
				{{ row.original.type }}
				<span v-if="row.original.required" class="text-warning">· {{ $t('dms_automation.library.schema.required') }}</span>
			</template>
			<template #description-cell="{ row }">
				<template v-for="(segment, index) in segments(row.original.description)" :key="index">
					<code v-if="segment.code" class="rounded bg-elevated px-1 font-mono text-2xs">{{ segment.text }}</code>
					<template v-else>{{ segment.text }}</template>
				</template>
				<span v-if="row.original.details" class="block font-label text-2xs text-dimmed">{{ row.original.details }}</span>
			</template>
		</UTable>
		<p v-if="oneOf" class="text-xs text-muted">{{ $t('dms_automation.library.schemaOneOf', { fields: oneOf }) }}</p>
	</div>
	<p v-else class="text-xs text-dimmed">{{ $t('dms_automation.library.schema.none') }}</p>
</template>

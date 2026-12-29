<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { GroupPort } from '../../composables/useGraphConnect'

type SchemaTypeChoice = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'any'

const SCHEMA_TYPE_CHOICES: SchemaTypeChoice[] = [
	'string',
	'number',
	'boolean',
	'object',
	'array',
	'any',
]

const props = defineProps<{
	ports: GroupPort[]
	/** Shows the ports without editing them (a template instance's ports). */
	readOnly?: boolean
}>()

const emit = defineEmits<{
	(e: 'ports:update', next: GroupPort[]): void
}>()

const activeTab = ref<'data' | 'trigger'>('data')

const { t } = useI18n()
const tabItems = computed(() => [
	{ label: t('dms_automation.editor.groupPorts.dataTab'), value: 'data', slot: 'data', icon: 'i-ph-plugs' },
	{ label: t('dms_automation.editor.groupPorts.triggerTab'), value: 'trigger', slot: 'trigger', icon: 'i-ph-lightning' },
])

const KINDS = ['data', 'trigger'] as const
type PortKind = (typeof KINDS)[number]

interface Section {
	kind: PortKind
	direction: 'in' | 'out'
}

function sectionsOf(kind: PortKind): Section[] {
	return [
		{ kind, direction: 'in' },
		{ kind, direction: 'out' },
	]
}

function portsFor(section: Section): Array<{ port: GroupPort; index: number }> {
	const out: Array<{ port: GroupPort; index: number }> = []
	props.ports.forEach((p, i) => {
		if (p.kind === section.kind && p.direction === section.direction) {
			out.push({ port: p, index: i })
		}
	})
	return out
}

const draftNames = ref<Record<number, string>>({})
watch(
	() => props.ports,
	() => (draftNames.value = {}),
)

function shownName(index: number): string {
	return draftNames.value[index] ?? props.ports[index]?.name ?? ''
}

function duplicateNameIn(section: Section): string | null {
	const seen = new Set<string>()
	for (const [index, p] of props.ports.entries()) {
		if (p.kind !== section.kind || p.direction !== section.direction) continue
		const trimmed = shownName(index).trim()
		if (trimmed === '') continue
		if (seen.has(trimmed)) return trimmed
		seen.add(trimmed)
	}
	return null
}

function nextDefaultName(section: Section): string {
	const taken = new Set(
		props.ports
			.filter((p) => p.kind === section.kind && p.direction === section.direction)
			.map((p) => p.name.trim()),
	)
	const prefix = section.direction === 'in' ? 'input' : 'output'
	let i = 1
	while (taken.has(`${prefix}${i}`)) i++
	return `${prefix}${i}`
}

function addPort(section: Section) {
	if (duplicateNameIn(section)) return
	const newPort: GroupPort = { ...section, name: nextDefaultName(section) }
	if (section.kind === 'data') newPort.schema = { type: 'any' }
	emit('ports:update', [...props.ports, newPort])
}

function removePort(index: number) {
	emit(
		'ports:update',
		props.ports.filter((_, i) => i !== index),
	)
}

function updateName(index: number, name: string, section: Section) {
	const taken = portsFor(section).some(
		(entry) => entry.index !== index && entry.port.name.trim() === name.trim(),
	)
	if (taken) {
		draftNames.value = { ...draftNames.value, [index]: name }
		return
	}
	const next = props.ports.map((p, i) => (i === index ? { ...p, name } : p))
	emit('ports:update', next)
}

function isSchemaTypeChoice(type: unknown): type is SchemaTypeChoice {
	const choices: ReadonlyArray<unknown> = SCHEMA_TYPE_CHOICES
	return choices.includes(type)
}

function schemaTypeOf(port: GroupPort): SchemaTypeChoice {
	const t = port.schema?.type
	return isSchemaTypeChoice(t) ? t : 'any'
}

function updateSchemaType(index: number, type: SchemaTypeChoice) {
	const next = props.ports.map((p, i) => {
		if (i !== index) return p
		if (p.kind !== 'data') return p
		if (type === 'any') {
			return { ...p, schema: { type: 'any' } }
		}
		return { ...p, schema: { ...p.schema, type } }
	})
	emit('ports:update', next)
}
</script>

<template>
	<UCard>
		<template #header>
			<div class="flex items-center gap-2">
				<UIcon name="i-ph-plugs-connected" class="size-4 text-primary" />
				<span class="text-sm font-semibold text-highlighted">
					{{ $t('dms_automation.editor.groupPorts.title') }}
				</span>
			</div>
		</template>

		<p v-if="readOnly" class="mb-2 text-xs text-muted">
			{{ $t('dms_automation.editor.groupPorts.fromTemplate') }}
		</p>
		<UTabs v-model="activeTab" :items="tabItems" size="sm" variant="link">
			<template v-for="kind in KINDS" :key="kind" #[kind]>
				<div class="flex flex-col gap-4 pt-2">
					<div v-if="kind === 'trigger' && !readOnly" class="text-dimmed text-xs">
						{{ $t('dms_automation.editor.groupPorts.mainHint') }}
					</div>
					<div
						v-for="section in sectionsOf(kind)"
						:key="`${section.kind}-${section.direction}`"
						class="flex flex-col gap-2"
					>
						<div class="text-default text-xs font-medium uppercase tracking-wide">
							{{ $t(section.direction === 'in' ? 'dms_automation.editor.groupPorts.inputs' : 'dms_automation.editor.groupPorts.outputs') }}
						</div>

						<div
							v-for="entry in portsFor(section)"
							:key="entry.index"
							class="flex items-center gap-2"
						>
							<UInput
								class="flex-1"
								:placeholder="$t('dms_automation.editor.groupPorts.portName')"
								:aria-label="$t('dms_automation.editor.groupPorts.portName')"
								:disabled="readOnly"
								:model-value="shownName(entry.index)"
								@update:model-value="(v: string | number) => updateName(entry.index, String(v), section)"
							/>
							<USelect
								v-if="kind === 'data'"
								class="w-28"
								:disabled="readOnly"
								:items="[...SCHEMA_TYPE_CHOICES]"
								:model-value="schemaTypeOf(entry.port)"
								@update:model-value="(v: string) => updateSchemaType(entry.index, v as SchemaTypeChoice)"
							/>
							<UButton
								v-if="!readOnly"
								size="xs"
								variant="ghost"
								color="error"
								icon="i-ph-trash"
								:aria-label="$t('dms_automation.editor.groupPorts.remove')"
								@click="removePort(entry.index)"
							/>
						</div>

						<div v-if="portsFor(section).length === 0" class="text-dimmed text-xs">
							{{ $t(section.direction === 'in' ? 'dms_automation.editor.groupPorts.noInputs' : 'dms_automation.editor.groupPorts.noOutputs') }}
						</div>

						<UAlert
							v-if="duplicateNameIn(section)"
							color="error"
							variant="subtle"
							icon="i-ph-warning"
							:title="$t('dms_automation.editor.groupPorts.duplicate', { name: duplicateNameIn(section) })"
							:description="$t('dms_automation.editor.groupPorts.duplicateHelp')"
						/>

						<div v-if="!readOnly">
							<UButton
								size="xs"
								variant="soft"
								color="primary"
								icon="i-ph-plus"
								:disabled="!!duplicateNameIn(section)"
								@click="addPort(section)"
							>
								{{ $t(section.direction === 'in' ? 'dms_automation.editor.groupPorts.addInput' : 'dms_automation.editor.groupPorts.addOutput') }}
							</UButton>
						</div>
					</div>
				</div>
			</template>
		</UTabs>
	</UCard>
</template>

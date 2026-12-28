<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { isIconName } from './IconPicker.vue'
import { isAbsentOr, isRecord, isString } from '../utils/json'
import { queryString } from '../utils/automation'
import { COMPACT_TABLE_UI } from '../utils/compactTable'
import {
	schemaTypeOf,
	usageRowsOf,
	type ProcedureSummary,
	type TemplatePort,
	type TemplateRow,
	type TemplateUsage,
	type TemplateUsages,
} from '../build/utils/templates'

const props = defineProps<{
	apiUrl: string
	builderUrl: string
}>()

const DEFAULT_ICON = 'i-ph-package'
const STATE_TONES = {
	failing: 'error',
	degraded: 'warning',
	healthy: 'success',
	paused: 'neutral',
	draft: 'info',
} as const
const NO_USAGES: TemplateUsages = { procedures: [], templates: [] }

const { $authFetch } = useAuthFetch()
const route = useDmsRoute()
const router = useDmsRouter()
const toast = useToast()
const errorPresenter = useApiErrorPresenter()
const presentError = (...args: Parameters<typeof errorPresenter.presentError>) =>
	errorPresenter.presentError(...args)
const { t } = useI18n()
const { confirm } = useConfirm()

const search = ref('')
const detail = useTemplateRef<HTMLElement>('detail')
const list = useTemplateRef<HTMLElement>('list')

const formName = ref('')
const formDescription = ref('')
const formIcon = ref(DEFAULT_ICON)
const saving = ref(false)

function queryTemplate(): string | null {
	return queryString(route.query.template)
}

const listRead = useApiData<{ results: TemplateRow[]; total: number }>(`${props.apiUrl}/templates`)
const summaryRead = useApiData<ProcedureSummary[]>(`${props.apiUrl}/procedures/summary?fields=name,description,status`)
const items = computed(() => listRead.data.value?.results ?? [])
/** How many templates exist, when the server sent fewer than that. */
const total = computed(() => listRead.data.value?.total ?? 0)
const loading = computed(() => listRead.pending.value)
const loadError = computed(() => (listRead.error.value ? describeApiError(listRead.error.value) : null))
const procedures = computed(() => new Map((summaryRead.data.value ?? []).map((p) => [p.procedureId, p])))

function loadList() {
	void listRead.refresh()
}

/** Shows a write at once: the list's data is replaced, never changed in place. */
function replaceListed(change: (rows: TemplateRow[]) => TemplateRow[]) {
	const listed = listRead.data.value
	if (!listed) return
	const results = change(listed.results)
	listRead.data.value = { results, total: Math.max(0, listed.total + results.length - listed.results.length) }
}

const sortedItems = computed(() => [...items.value].sort((a, b) => a.name.localeCompare(b.name)))
const picked = ref<string | null>(null)
/** The template shown: the one picked, else the first by name. */
const selectedId = computed<string | null>(() => {
	const wanted = picked.value ?? queryTemplate()
	return items.value.some((x) => x._id === wanted) ? wanted : (sortedItems.value[0]?._id ?? null)
})
const selected = computed(() => items.value.find((x) => x._id === selectedId.value) ?? null)

const portColumns = computed<TableColumn<TemplatePort>[]>(() => [
	{ accessorKey: 'kind', header: t('dms_automation.templates.ports.col.kind') },
	{ accessorKey: 'direction', header: t('dms_automation.templates.ports.col.direction'), meta: { class: { td: 'text-muted' } } },
	{ accessorKey: 'name', header: t('dms_automation.templates.ports.col.name'), meta: { class: { td: 'font-label text-highlighted' } } },
	{ id: 'type', header: t('dms_automation.templates.ports.col.type'), meta: { class: { td: 'font-label text-muted' } } },
])

const usagesRead = useApiData<TemplateUsages>(() => (selectedId.value ? `${props.apiUrl}/templates/${selectedId.value}/usages` : null))
const usages = computed(() => (usagesRead.placeholder.value || usagesRead.error.value ? NO_USAGES : (usagesRead.data.value ?? NO_USAGES)))
const usagesLoading = computed(() => usagesRead.pending.value && (usagesRead.placeholder.value || !usagesRead.data.value))
const usagesError = computed(() => (usagesRead.error.value ? describeApiError(usagesRead.error.value) : null))
const templateNames = computed(() => new Map(items.value.map((x) => [x._id, x.name])))

const filteredItems = computed(() => {
	const q = search.value.trim().toLowerCase()
	if (!q) return sortedItems.value
	return sortedItems.value.filter((x) => x.name.toLowerCase().includes(q) || (x.description ?? '').toLowerCase().includes(q))
})

const iconValid = computed(() => !formIcon.value || isIconName(formIcon.value))

function editedFrom(s: TemplateRow): boolean {
	return formName.value !== s.name || formDescription.value !== (s.description ?? '') || formIcon.value !== (s.icon || DEFAULT_ICON)
}

const dirty = computed(() => !!selected.value && editedFrom(selected.value))

const form = useTemplateRef<HTMLElement>('form')
const { confirmLeave } = useUnsavedChanges({ dirty, element: form })

function fillForm(s: TemplateRow | null) {
	formName.value = s?.name ?? ''
	formDescription.value = s?.description ?? ''
	formIcon.value = s?.icon || DEFAULT_ICON
}

await listRead
watch(
	selected,
	(s, before) => {
		if (!(s && before && s._id === before._id && editedFrom(before))) fillForm(s)
	},
	{ immediate: true },
)

watch(selectedId, (id) => {
	if (id && id !== queryTemplate()) void router.replace({ query: { ...route.query, template: id } })
})

async function select(id: string) {
	if (id === selectedId.value || !(await confirmLeave())) return
	picked.value = id
	await nextTick()
	if (detail.value && list.value && detail.value.offsetTop > list.value.offsetTop) {
		detail.value.scrollIntoView({ behavior: 'smooth', block: 'start' })
	}
}

function backToList() {
	list.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** One line per procedure or template placing it, with how many times. */
const usageRows = computed(() => usageRowsOf(usages.value))

const NAME_ID = 'template-name'
const NAME_MAX = 200
const DESCRIPTION_MAX = 2000
const fieldErrors = useFieldErrors({ fields: { name: NAME_ID } })
watch(formName, () => fieldErrors.clear('name'))

interface RefusalBody {
	code?: string
}

function isRefusalBody(value: unknown): value is RefusalBody {
	return isRecord(value) && isAbsentOr(value.code, isString)
}

function isRefusal(value: unknown): value is { data?: RefusalBody } {
	return isRecord(value) && 'data' in value && isAbsentOr(value.data, isRefusalBody)
}

/** The `code` a refused request answered with, if any. */
function errorCode(e: unknown): string | undefined {
	return isRefusal(e) ? e.data?.code : undefined
}

async function onSave() {
	const s = selected.value
	if (!s) return
	if (!formName.value.trim()) {
		await fieldErrors.setError('name', t('dms_automation.templates.form.nameRequired'))
		return
	}
	saving.value = true
	try {
		const updated = await $authFetch<TemplateRow>(`${props.apiUrl}/templates/${s._id}`, {
			method: 'PUT',
			body: {
				name: formName.value.trim(),
				description: formDescription.value,
				icon: formIcon.value || DEFAULT_ICON,
				ports: s.ports ?? [],
				subgraph: s.subgraph ?? { nodes: [], triggerEdges: [], dataEdges: [] },
				expectedUpdatedAt: s.updated_at,
			},
		})
		replaceListed((rows) => rows.map((x) => (x._id === s._id ? { ...s, ...updated, usageCount: s.usageCount } : x)))
		fillForm({ ...s, ...updated })
		toast.add({ title: t('dms_automation.templates.saved', { name: updated.name }), color: 'success', icon: 'i-ph-check-circle' })
	} catch (e) {
		if (errorCode(e) === 'name-taken') {
			await fieldErrors.setError('name', t('dms_automation.templates.nameTaken'))
			return
		}
		if (errorCode(e) === 'stale') loadList()
		presentError(e, { fallbackKey: 'dms_automation.templates.saveError' })
	} finally {
		saving.value = false
	}
}

function editGraph(id: string) {
	void router.push(`${props.builderUrl}?template=${id}`)
}

function openUsage(usage: TemplateUsage) {
	const path = usage.groupPath.length ? `&path=${usage.groupPath.map(encodeURIComponent).join(',')}` : ''
	void router.push(`${props.builderUrl}?selected=${usage.procedureId}&node=${encodeURIComponent(usage.nodeId)}${path}`)
}

async function onDelete() {
	const s = selected.value
	if (!s) return
	await usagesRead.refresh()
	const fresh = usagesRead.data.value
	if (usagesRead.error.value || !fresh) {
		presentError(usagesRead.error.value, { fallbackKey: 'dms_automation.templates.deleteError' })
		return
	}
	const count = fresh.procedures.length + fresh.templates.length
	const ok = await confirm({
		title: t('dms_automation.templates.deleteTitle', { name: s.name }),
		description: count > 0 ? t('dms_automation.templates.deleteForksIn', { owners: ownersOf(fresh), count }, count) : t('dms_automation.templates.unused'),
		color: 'error',
		icon: 'i-ph-trash',
		confirmLabel: t('dms_automation.templates.delete'),
	})
	if (!ok) return
	try {
		await $authFetch(`${props.apiUrl}/templates/${s._id}?force=1`, { method: 'DELETE' })
	} catch (e) {
		const kept = errorCode(e) === 'fork-incomplete'
		presentError(e, {
			fallbackKey: kept ? 'dms_automation.templates.forkIncompleteHint' : 'dms_automation.templates.deleteError',
		})
		await usagesRead.refresh()
		return
	}
	toast.add({ title: t('dms_automation.templates.deleted', { name: s.name }), color: 'success', icon: 'i-ph-check-circle' })
	replaceListed((rows) => rows.filter((x) => x._id !== s._id))
}

/** "1 procedure", "2 procedures and 1 template": who places the template. */
function ownersOf(found: TemplateUsages): string {
	const procedureCount = new Set(found.procedures.map((u) => u.procedureId)).size
	const templateCount = new Set(found.templates.map((u) => u.templateId)).size
	const parts = [
		procedureCount ? t('dms_automation.templates.ownerProcedures', { count: procedureCount }, procedureCount) : '',
		templateCount ? t('dms_automation.templates.ownerTemplates', { count: templateCount }, templateCount) : '',
	].filter(Boolean)
	const [first = '', second] = parts
	return second === undefined ? first : t('dms_automation.templates.ownersAnd', { first, second })
}
</script>

<template>
	<div class="@container">
		<div class="grid grid-cols-1 items-start gap-5 @5xl:grid-cols-[20rem_minmax(0,1fr)]">
			<div ref="list" class="dms-card flex flex-col gap-2 p-2">
				<DmsSearchInput v-model="search" size="sm" :placeholder="$t('dms_automation.templates.search')" class="w-full" />
				<div v-if="loading && items.length === 0" class="flex flex-col gap-2 p-1">
					<USkeleton v-for="i in 3" :key="i" class="h-12 w-full" />
				</div>
				<DmsEmptyState
					v-else-if="loadError"
					size="sm"
					variant="error"
					:title="$t('dms_automation.templates.loadError')"
					:description="loadError"
					:actions="[{ label: $t('dms_automation.common.retry'), onClick: loadList }]"
				/>
				<DmsEmptyState
					v-else-if="items.length === 0"
					size="sm"
					icon="i-ph-stack"
					:title="$t('dms_automation.templates.empty')"
					:description="$t('dms_automation.templates.emptyHint')"
				/>
				<template v-else>
					<DmsRowButton
						v-for="row in filteredItems"
						:key="row._id"
						class="rounded-md border-thin px-3 py-2.5"
						:class="row._id === selectedId ? 'border-primary bg-primary/10' : 'border-transparent'"
						:aria-current="row._id === selectedId ? 'true' : undefined"
						@click="select(row._id)"
					>
						<span class="flex min-w-0 flex-1 items-start gap-3">
							<UIcon :name="row.icon || DEFAULT_ICON" class="mt-0.5 size-4 shrink-0 text-muted" />
							<span class="flex min-w-0 flex-1 flex-col">
								<span class="truncate text-sm font-medium text-highlighted">{{ row.name }}</span>
								<span v-if="row.description" class="truncate text-xs text-muted">{{ row.description }}</span>
							</span>
							<span class="shrink-0 font-label text-2xs text-dimmed">{{ $t('dms_automation.library.uses', { count: row.usageCount ?? 0 }) }}</span>
						</span>
					</DmsRowButton>
					<p v-if="filteredItems.length === 0" class="p-3 text-center text-xs text-dimmed">{{ $t('dms_automation.library.noMatch') }}</p>
					<p v-if="total > items.length" class="p-3 text-center text-xs text-warning">
						{{ $t('dms_automation.templates.truncated', { shown: items.length, total }) }}
					</p>
				</template>
			</div>

			<div v-if="selected" ref="detail" class="flex scroll-mt-4 flex-col gap-4">
				<UButton class="self-start @5xl:hidden" size="sm" variant="ghost" color="neutral" icon="i-ph-arrow-up" @click="backToList">
					{{ $t('dms_automation.library.backToList') }}
				</UButton>
				<DmsCardPanel>
					<div class="flex flex-wrap items-start gap-4">
						<DmsIconWell :icon="formIcon || DEFAULT_ICON" tone="primary" size="xl" />
						<div class="flex min-w-0 flex-1 flex-col gap-1">
							<h2 class="text-lg font-semibold break-words text-highlighted">{{ selected.name }}</h2>
							<p class="font-label text-xs break-all text-dimmed">{{ selected._id }}</p>
						</div>
						<UButton color="neutral" variant="outline" icon="i-ph-tree-structure" @click="editGraph(selected._id)">
							{{ $t('dms_automation.templates.editGraph') }}
						</UButton>
					</div>
				</DmsCardPanel>

				<div ref="form">
					<DmsCardPanel :title="$t('dms_automation.templates.details')">
						<div>
							<DmsFieldRow layout="form" :label="$t('dms_automation.templates.form.name')" :label-for="NAME_ID" required>
								<div class="grid gap-1.5">
									<DmsInputText :id="NAME_ID" v-model="formName" class="w-full" :maxlength="NAME_MAX" v-bind="fieldErrors.aria('name')" />
									<DmsFieldError :id="fieldErrors.errorId('name')" :message="fieldErrors.errors.name" />
								</div>
							</DmsFieldRow>
							<DmsFieldRow layout="form" :label="$t('dms_automation.templates.form.description')" label-for="template-description">
								<DmsInputTextarea id="template-description" v-model="formDescription" class="w-full" :rows="2" :maxlength="DESCRIPTION_MAX" />
							</DmsFieldRow>
							<DmsFieldRow layout="form" :label="$t('dms_automation.templates.form.icon')">
								<DmsAutomationIconPicker v-model="formIcon" />
							</DmsFieldRow>
							<DmsFormRequiredLegend class="px-4.5 pt-3" />
						</div>
						<template #footer>
							<div class="flex w-full justify-end">
								<UButton color="primary" icon="i-ph-floppy-disk" :disabled="!dirty || !iconValid" :loading="saving" @click="onSave">
									{{ $t('dms_automation.common.save') }}
								</UButton>
							</div>
						</template>
					</DmsCardPanel>
				</div>

				<DmsCardPanel :title="$t('dms_automation.templates.ports.title')" :count="selected.ports?.length ?? 0">
					<p class="mb-3 text-xs text-muted">{{ $t('dms_automation.templates.ports.editHint') }}</p>
					<p v-if="(selected.ports ?? []).length === 0" class="text-xs text-dimmed">{{ $t('dms_automation.templates.ports.empty') }}</p>
					<UTable v-else :data="selected.ports" :columns="portColumns" :ui="COMPACT_TABLE_UI">
						<template #kind-cell="{ row }">
							<UBadge :color="row.original.kind === 'trigger' ? 'info' : 'success'" variant="subtle" size="sm">
								{{ $t(`dms_automation.templates.ports.kind.${row.original.kind}`) }}
							</UBadge>
						</template>
						<template #direction-cell="{ row }">{{ $t(`dms_automation.templates.ports.direction.${row.original.direction}`) }}</template>
						<template #type-cell="{ row }">{{ schemaTypeOf(row.original) }}</template>
					</UTable>
				</DmsCardPanel>

				<DmsCardPanel :title="$t('dms_automation.templates.usedIn')" :count="usagesError ? undefined : usageRows.length">
					<p v-if="usageRows.length" class="mb-3 text-xs text-muted">{{ $t('dms_automation.templates.usedInHint') }}</p>
					<div v-if="usagesLoading" class="flex flex-col gap-2">
						<USkeleton v-for="i in 2" :key="i" class="h-8 w-full" />
					</div>
					<DmsEmptyState
						v-else-if="usagesError"
						size="sm"
						variant="error"
						:title="$t('dms_automation.library.usageLoadError')"
						:description="usagesError"
						:actions="[{ label: $t('dms_automation.common.retry'), onClick: () => void usagesRead.refresh() }]"
					/>
					<p v-else-if="usageRows.length === 0" class="text-xs text-dimmed">{{ $t('dms_automation.templates.unused') }}</p>
					<ul v-else class="divide-y-thin divide-default">
						<li v-for="row in usageRows" :key="`${row.kind}-${row.id}`" class="flex items-center gap-3 py-2">
							<template v-if="row.kind === 'procedure'">
								<DmsStatusPill
									v-if="procedures.get(row.id)"
									:tone="STATE_TONES[procedures.get(row.id)!.status]"
									:label="$t(`dms_automation.procedures.status.${procedures.get(row.id)!.status}`)"
									size="sm"
								/>
								<span class="min-w-0 flex-1 truncate text-sm text-highlighted">
									{{ procedures.get(row.id)?.name ?? row.id }}
								</span>
							</template>
							<template v-else>
								<UBadge size="sm" color="neutral" variant="subtle" icon="i-ph-stack">{{ $t('dms_automation.templates.templateBadge') }}</UBadge>
								<span class="min-w-0 flex-1 truncate text-sm text-highlighted">{{ templateNames.get(row.id) ?? row.id }}</span>
							</template>
							<span v-if="row.count > 1" class="shrink-0 font-label text-2xs text-dimmed">
								{{ $t('dms_automation.templates.placements', { count: row.count }) }}
							</span>
							<UButton
								v-if="row.kind === 'procedure'"
								size="xs"
								variant="ghost"
								color="neutral"
								trailing-icon="i-ph-arrow-up-right"
								@click="openUsage(row.first as TemplateUsage)"
							>
								{{ $t('dms_automation.library.open') }}
							</UButton>
							<UButton v-else size="xs" variant="ghost" color="neutral" trailing-icon="i-ph-arrow-up-right" @click="editGraph(row.id)">
								{{ $t('dms_automation.templates.editGraph') }}
							</UButton>
						</li>
					</ul>
				</DmsCardPanel>

				<div class="flex flex-wrap items-center justify-between gap-3">
					<p class="text-xs text-muted">{{ $t('dms_automation.templates.deleteHint') }}</p>
					<UButton color="error" variant="soft" icon="i-ph-trash" @click="onDelete">
						{{ $t('dms_automation.templates.delete') }}
					</UButton>
				</div>
			</div>
		</div>
	</div>
</template>

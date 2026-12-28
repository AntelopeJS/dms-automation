<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WordedTrigger } from '../../utils/describe'
import { redactedHeadersOf } from '../../utils/redactedHeaders'

const props = defineProps<{
	apiUrl: string
	procedureId: string
	procedureName: string
	triggers: WordedTrigger[]
}>()

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ (e: 'started', runId: string): void }>()

const { $authFetch } = useAuthFetch()
const { processText } = useComposedText()
const { t } = useI18n()

const triggerNodeId = ref<string | undefined>(undefined)
const payload = ref('{}')
const source = ref<string | null>(null)
const submitting = ref(false)
const PAYLOAD_ID = 'run-now-payload'
const ROW = { layout: 'stack', spacing: 'list', inset: false } as const
const fieldErrors = useFieldErrors({ fields: { payload: PAYLOAD_ID } })

const redactedHeaders = computed(() => redactedHeadersOf(payload.value))

const triggerItems = computed(() =>
	props.triggers.map((trigger) => ({ label: processText(trigger.text), value: trigger.nodeId ?? '' })),
)

interface LastPayload {
	last: { runId: string; payload: unknown } | null
}

const lastPayloadRead = useApiData<LastPayload>(
	() => `dms-automation-run-now-payload:${props.procedureId}:${triggerNodeId.value ?? ''}`,
	({ $authFetch, signal }) =>
		$authFetch<LastPayload>(`${props.apiUrl}/procedures/${props.procedureId}/last-payload`, {
			query: triggerNodeId.value ? { triggerNodeId: triggerNodeId.value } : {},
			signal,
		}),
	{ immediate: false, refreshOnPageRefresh: false },
)
const loadingPayload = computed(() => lastPayloadRead.pending.value)
const payloadUnread = computed(() => lastPayloadRead.status.value === 'error')
const payloadOrigin = computed(() => {
	if (source.value) return t('dms_automation.editor.dock.payloadFrom', { run: source.value.slice(-6) })
	return payloadUnread.value ? undefined : t('dms_automation.editor.runNow.noPastPayload')
})

watch(
	() => lastPayloadRead.status.value,
	(status) => {
		if (status !== 'success' && status !== 'error') return
		const last = status === 'error' ? null : (lastPayloadRead.data.value?.last ?? null)
		payload.value = status === 'error' ? '' : JSON.stringify(last?.payload ?? {}, null, 2)
		source.value = last?.runId ?? null
	},
)

watch(open, (isOpen) => {
	if (!isOpen) return
	fieldErrors.clear()
	triggerNodeId.value = props.triggers.find((tr) => tr.typeId === 'manual')?.nodeId ?? props.triggers[0]?.nodeId
	void lastPayloadRead.execute()
})
watch(payload, () => fieldErrors.clear('payload'))

async function submit() {
	if (payloadUnread.value && !payload.value.trim()) {
		await fieldErrors.setError('payload', t('dms_automation.editor.runNow.payloadLoadError'))
		return
	}
	let body: unknown
	try {
		body = JSON.parse(payload.value || 'null')
	} catch (e) {
		await fieldErrors.setError('payload', t('dms_automation.editor.runNow.invalidJson', { error: e instanceof Error ? e.message : String(e) }))
		return
	}
	submitting.value = true
	try {
		const res = await $authFetch<{ runId: string }>(`${props.apiUrl}/procedures/${props.procedureId}/run-now`, {
			method: 'POST',
			body: { payload: body, triggerNodeId: triggerNodeId.value },
		})
		open.value = false
		emit('started', res.runId)
	} catch (e) {
		fieldErrors.toastError(e, { toastTitle: 'dms_automation.common.actionFailed' })
	} finally {
		submitting.value = false
	}
}
</script>

<template>
	<UModal
		v-model:open="open"
		:title="$t('dms_automation.editor.runNow.title', { name: procedureName })"
		:description="$t('dms_automation.editor.runNow.description')"
		:ui="{ content: 'max-w-xl' }"
	>
		<template #body>
			<div class="flex flex-col gap-4">
				<DmsFieldRow
					v-if="triggers.length > 1"
					v-bind="ROW"
					:label="$t('dms_automation.editor.runNow.trigger')"
					label-for="run-now-trigger"
				>
					<DmsInputSelect id="run-now-trigger" v-model="triggerNodeId" :items="triggerItems" class="w-full" />
				</DmsFieldRow>
				<DmsFieldRow
					v-bind="ROW"
					:label="$t('dms_automation.editor.runNow.payload')"
					:description="payloadOrigin"
					:label-for="PAYLOAD_ID"
				>
					<div class="grid gap-1.5">
						<DmsInputCode
							:id="PAYLOAD_ID"
							v-model="payload"
							language="json"
							:min-lines="8"
							:max-lines="16"
							:disabled="loadingPayload"
							v-bind="fieldErrors.aria('payload')"
						/>
						<DmsFieldError :id="fieldErrors.errorId('payload')" :message="fieldErrors.errors.payload" />
					</div>
				</DmsFieldRow>
				<DmsNoticeBanner v-if="payloadUnread" size="sm" tone="error" :title="$t('dms_automation.editor.runNow.payloadLoadError')">
					<template #actions>
						<UButton size="xs" variant="outline" color="neutral" @click="() => void lastPayloadRead.execute()">
							{{ $t('dms_automation.common.retry') }}
						</UButton>
					</template>
				</DmsNoticeBanner>
				<DmsNoticeBanner
					v-if="redactedHeaders.length"
					size="sm"
					tone="warning"
					icon="i-ph-key"
					:title="$t('dms_automation.editor.runNow.redactedHeaders', { headers: redactedHeaders.join(', ') })"
				/>
				<DmsNoticeBanner size="sm" tone="warning" icon="i-ph-warning" :title="$t('dms_automation.editor.runNow.sideEffects')" />
			</div>
		</template>
		<template #footer>
			<div class="flex w-full justify-end gap-2">
				<UButton variant="outline" color="neutral" @click="open = false">{{ $t('dms_automation.common.cancel') }}</UButton>
				<UButton color="primary" icon="i-ph-play" :disabled="loadingPayload" :loading="submitting" @click="submit">{{ $t('dms_automation.editor.runNow.submit') }}</UButton>
			</div>
		</template>
	</UModal>
</template>

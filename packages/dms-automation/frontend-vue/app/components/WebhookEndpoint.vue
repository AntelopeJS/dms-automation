<script setup lang="ts">
import { computed } from 'vue'

interface WebhookBase {
	url: string
	configured: boolean
}

const props = withDefaults(
	defineProps<{
		path: string
		method?: string
		apiUrl?: string
		compact?: boolean
		/** The webhook has a secret: the example call shows where it goes. */
		secured?: boolean
	}>(),
	{ method: 'POST', apiUrl: '/api/automation', compact: false, secured: false },
)

const baseRead = useApiData<WebhookBase>(`${props.apiUrl}/library/webhook-base`)
const base = computed(() => baseRead.data.value)
const status = computed<'loading' | 'ready' | 'error'>(() =>
	base.value ? 'ready' : baseRead.error.value && baseRead.status.value !== 'pending' ? 'error' : 'loading',
)

const route = computed(() => {
	const path = props.path.trim()
	return path.length > 1 ? path.replace(/\/+$/, '') : path
})
const url = computed(() => `${base.value?.url ?? ''}${route.value}`)
const method = computed(() => (props.method || 'POST').toUpperCase())

const curl = computed(() => {
	const lines = [method.value === 'GET' ? `curl '${url.value}'` : `curl -X ${method.value} '${url.value}'`]
	if (props.secured) lines.push(`  -H 'x-webhook-secret: YOUR_SECRET'`)
	if (method.value !== 'GET' && method.value !== 'DELETE') lines.push(`  -H 'content-type: application/json'`, `  -d '{}'`)
	return lines.join(' \\\n')
})
</script>

<template>
	<span v-if="compact" class="flex min-w-0 items-center gap-1">
		<span class="min-w-0 truncate font-label text-xs text-muted" :title="status === 'ready' ? url : undefined">
			{{ method }} {{ status === 'ready' ? url : route }}
		</span>
		<DmsCopyButton v-if="status === 'ready'" :value="url" />
		<UIcon v-else-if="status === 'loading'" name="i-ph-circle-notch" class="size-3.5 shrink-0 animate-spin text-dimmed" :aria-label="$t('dms_automation.library.webhookLoading')" />
		<UTooltip v-else :text="$t('dms_automation.library.webhookBaseError')">
			<UIcon name="i-ph-warning" class="size-3.5 shrink-0 text-warning" :aria-label="$t('dms_automation.library.webhookBaseError')" />
		</UTooltip>
	</span>
	<div v-else class="flex flex-col gap-2">
		<p class="text-xs text-muted">{{ $t('dms_automation.library.webhook.hint') }}</p>
		<template v-if="status === 'ready'">
			<div class="flex min-w-0 items-center gap-2 rounded-md border-thin border-default bg-elevated/40 py-1 ps-2.5 pe-1">
				<UBadge size="sm" color="neutral" variant="subtle" class="font-label">{{ method }}</UBadge>
				<span class="min-w-0 flex-1 truncate font-label text-xs text-highlighted" :title="url">{{ url }}</span>
				<DmsCopyButton :value="url" />
			</div>
			<DmsCodeSnippet :code="curl" language="shell" :title="$t('dms_automation.library.webhook.example')" wrap />
			<p v-if="!base?.configured" class="text-2xs text-dimmed">
				{{ $t('dms_automation.library.webhook.unconfigured') }}
			</p>
		</template>
		<USkeleton v-else-if="status === 'loading'" class="h-9 w-full" :aria-label="$t('dms_automation.library.webhookLoading')" />
		<p v-else class="text-xs text-warning">{{ $t('dms_automation.library.webhookBaseError') }}</p>
	</div>
</template>

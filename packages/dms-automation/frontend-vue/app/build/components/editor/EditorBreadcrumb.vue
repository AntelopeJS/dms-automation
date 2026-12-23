<script setup lang="ts">
import type { BreadcrumbItem } from '@nuxt/ui'

defineProps<{ items: BreadcrumbItem[] }>()

const emit = defineEmits<{ exit: [] }>()
</script>

<template>
	<div class="flex items-center gap-2 rounded-lg border-thin border-default bg-elevated/90 px-2 py-1 shadow-sm">
		<UBreadcrumb :items="items" />
		<UButton
			v-if="items.length > 1"
			size="xs"
			variant="ghost"
			color="neutral"
			icon="i-ph-arrow-up-left"
			@click="emit('exit')"
		>
			{{ $t('dms_automation.editor.exitSubgraph') }}
		</UButton>
	</div>
</template>

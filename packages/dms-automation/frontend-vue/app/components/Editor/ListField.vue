<script setup lang="ts">
import { ref, watch } from 'vue'
import { arrayToText, textToArray } from '../../build/utils/inspectorFields'
import type { JsonValue } from '../../utils/json'

const props = defineProps<{
	modelValue: JsonValue | undefined
}>()

const emit = defineEmits<{
	(e: 'update:model-value', v: string[]): void
}>()

/** What is typed, spaces and empty lines included: the list stored leaves them out. */
const text = ref(arrayToText(props.modelValue))

watch(
	() => props.modelValue,
	(v) => {
		if (JSON.stringify(textToArray(text.value)) === JSON.stringify(v ?? [])) return
		text.value = arrayToText(v)
	},
)

function onInput(typed: string) {
	text.value = typed
	emit('update:model-value', textToArray(typed))
}
</script>

<template>
	<DmsInputTextarea
		:rows="3"
		:placeholder="$t('dms_automation.editor.inspector.arrayPlaceholder')"
		:model-value="text"
		class="w-full"
		@update:model-value="(v: unknown) => onInput(String(v))"
	/>
</template>

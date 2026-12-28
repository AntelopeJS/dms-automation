<script setup lang="ts">
import { ref, watch } from 'vue'
import { isJsonValue, isString } from '../../utils/json'
import type { JsonValue } from '../../utils/json'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
	modelValue: JsonValue | undefined
}>()

const emit = defineEmits<{
	(e: 'update:model-value', v: JsonValue | undefined): void
}>()

function serialize(v: JsonValue | undefined): string {
	if (v === undefined) return ''
	if (isString(v) && parse(v) === v) return v
	try {
		return JSON.stringify(v, null, 2)
	} catch {
		return ''
	}
}

function parse(s: string): JsonValue | undefined {
	if (s.trim() === '') return undefined
	try {
		const parsed: unknown = JSON.parse(s)
		return isJsonValue(parsed) ? parsed : s
	} catch {
		return s
	}
}

const QUOTED = /"(?:[^"\\]|\\.)*"/g
const LONG_INTEGER = /(?<![\d.])-?\d{16,}(?![\d.e])/gi

/** Whether the JSON `s` writes a whole number too long for JavaScript to keep all its digits. */
function losesDigits(s: string): boolean {
	const integers = s.replace(QUOTED, '""').match(LONG_INTEGER) ?? []
	return integers.some((digits) => JSON.stringify(Number(digits)) !== digits)
}

const text = ref<string>(serialize(props.modelValue))
const isRounded = ref(false)

watch(
	() => props.modelValue,
	(v) => {
		const parsed = parse(text.value)
		if (JSON.stringify(parsed) === JSON.stringify(v)) return
		isRounded.value = false
		text.value = serialize(v)
	},
)

function onBlur() {
	if (text.value === serialize(props.modelValue)) return
	const value = parse(text.value)
	isRounded.value = !isString(value) && losesDigits(text.value)
	if (isRounded.value) text.value = serialize(value)
	emit('update:model-value', value)
}
</script>

<template>
	<DmsInputTextarea
		v-bind="$attrs"
		v-model="text"
		:rows="4"
		:placeholder="$t('dms_automation.editor.inspector.jsonPlaceholder')"
		class="w-full font-label"
		@blur="onBlur"
	/>
	<p v-if="isRounded" class="text-xs text-warning">{{ $t('dms_automation.editor.inspector.jsonRounded') }}</p>
</template>

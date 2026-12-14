<script setup lang="ts">
import { ref, watch } from 'vue'
import type { InputImage } from '../types'
import { getReferencePreview } from '../referenceUpload'
const props = defineProps<{ image: InputImage; contain?: boolean }>()
const thumbnail = ref('')
const failed = ref(false)
watch(() => props.image, (image, _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  thumbnail.value = ''
  failed.value = false
  void getReferencePreview(image).then(preview => {
    if (current) thumbnail.value = preview.thumbnail
  }).catch(() => { if (current) failed.value = true })
}, { immediate: true })
</script>
<template>
  <img v-if="thumbnail" :src="thumbnail" class="w-full h-full" :class="contain ? 'object-contain' : 'object-cover'" alt="" draggable="false" />
  <span v-else class="flex h-full w-full items-center justify-center bg-gray-200 dark:bg-gray-700 text-xs" :aria-label="failed ? 'Preview unavailable' : 'Preparing preview'">{{ failed ? '!' : '…' }}</span>
</template>

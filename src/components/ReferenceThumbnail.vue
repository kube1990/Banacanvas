<script setup lang="ts">
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import type { InputImage } from '../types'
import { getReferencePreview } from '../referenceUpload'
const props = defineProps<{ image: InputImage; contain?: boolean }>()
const thumbnail = ref('')
const failed = ref(false)
const root = ref<HTMLElement | null>(null)
const visible = ref(false)
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (!root.value || typeof IntersectionObserver === 'undefined') { visible.value = true; return }
  observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) {
      visible.value = true
      observer?.disconnect()
    }
  }, { rootMargin: '120px' })
  observer.observe(root.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => [props.image, visible.value] as const, ([image, ready], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  thumbnail.value = ''
  failed.value = false
  if (!ready) return
  void getReferencePreview(image).then(preview => {
    if (current) thumbnail.value = preview.thumbnail
  }).catch(() => { if (current) failed.value = true })
}, { immediate: true })
</script>
<template>
  <span ref="root" class="block h-full w-full">
    <img v-if="thumbnail" :src="thumbnail" class="w-full h-full" :class="contain ? 'object-contain' : 'object-cover'" alt="" draggable="false" decoding="async" />
    <span v-else class="flex h-full w-full items-center justify-center bg-gray-200 dark:bg-gray-700 text-xs" :aria-label="failed ? 'Preview unavailable' : 'Preparing preview'">{{ failed ? '!' : '…' }}</span>
  </span>
</template>

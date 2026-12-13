<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useHistoryStore } from '../../stores/history'
const props = defineProps<{ entryId: string; alt: string }>()
const historyStore = useHistoryStore()
const src = ref('')
let revision = 0
let currentUrl = ''
let disposed = false
function release() {
  if (currentUrl) URL.revokeObjectURL(currentUrl)
  currentUrl = ''
  src.value = ''
}
watch(() => props.entryId, async (id) => {
  const token = ++revision
  release()
  if (!id) return
  let bitmap: ImageBitmap | undefined
  let canvas: HTMLCanvasElement | undefined
  try {
    // The shared queue avoids decoding several full-resolution PNGs simultaneously.
    const blob = await thumbnailTask(async () => {
      if (disposed || token !== revision) return null
      const entry = await historyStore.getEntry(id)
      if (disposed || token !== revision) return null
      const binary = atob(entry.imageBase64)
      const bytes = new Uint8Array(binary.length)
      for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i)
      bitmap = await createImageBitmap(new Blob([bytes], {type:entry.imageMimeType}))
      if (disposed || token !== revision) return null
      const scale = Math.min(1, 360 / Math.max(bitmap.width, bitmap.height))
      canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width*scale))
      canvas.height = Math.max(1, Math.round(bitmap.height*scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      bitmap.close(); bitmap = undefined
      return await new Promise<Blob|null>(resolve=>canvas!.toBlob(resolve,'image/webp',0.82))
    })
    if (!blob || disposed || token !== revision) return
    currentUrl = URL.createObjectURL(blob)
    src.value = currentUrl
  } catch { /* A failed preview must not prevent opening the original record. */ }
  finally { bitmap?.close(); if(canvas) { canvas.width=0; canvas.height=0 } }
}, { immediate: true })
onBeforeUnmount(()=>{disposed=true; revision++; release()})
</script>
<script lang="ts">
let queue: Promise<unknown> = Promise.resolve()
function thumbnailTask<T>(task:()=>Promise<T>):Promise<T> {
  const result = queue.then(task,task)
  queue = result.catch(()=>undefined)
  return result
}
</script>
<template>
  <img v-if="src" :src="src" :alt="alt" decoding="async" loading="lazy" />
  <div v-else role="img" :aria-label="alt" class="min-h-12 bg-gray-100 dark:bg-gray-800" />
</template>

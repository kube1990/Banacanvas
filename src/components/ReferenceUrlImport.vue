<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import type { InputImage } from '../types'
import { importReferenceUrl } from '../referenceUrl'
const props = defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ (e:'add',image:InputImage):void; (e:'busy',value:boolean):void }>()
const url=ref('')
const busy=ref(false)
const error=ref('')
let controller: AbortController | undefined
onBeforeUnmount(()=>controller?.abort())
async function add() {
  if (busy.value || props.disabled || !url.value.trim()) return
  busy.value=true
  emit('busy',true)
  error.value=''
  const active = new AbortController()
  controller=active
  const timer=setTimeout(()=>active.abort(),25000)
  try {
    const image=await importReferenceUrl(url.value,active.signal)
    if (!active.signal.aborted && !props.disabled) { emit('busy',false); emit('add',image); url.value='' }
  } catch(e) { error.value=active.signal.aborted?'Image download timed out.':e instanceof Error?e.message:String(e) }
  finally { clearTimeout(timer); busy.value=false; controller=undefined; emit('busy',false) }
}
</script>
<template>
  <div class="mt-2 space-y-1">
    <label class="block text-xs font-medium">Add image from URL</label>
    <div class="flex gap-1">
      <input v-model="url" type="url" inputmode="url" placeholder="https://…/photo.jpg" aria-label="Direct image URL" class="min-w-0 flex-1 rounded border border-gray-400 bg-white px-2 py-2 text-xs text-gray-900 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100" :disabled="busy || disabled" @keydown.enter.prevent="add" />
      <button type="button" :disabled="busy || disabled || !url.trim()" class="rounded bg-violet-600 px-3 py-2 text-xs text-white disabled:opacity-40" @click="add">{{ busy ? 'Loading…' : 'Add' }}</button>
    </div>
    <p v-if="error" role="alert" class="text-xs text-red-500">{{ error }}</p>
  </div>
</template>

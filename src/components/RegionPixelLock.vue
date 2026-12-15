<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import { compositePixelLock } from '../pixelLock'
import { allowFeedbackPaint } from '../referenceUpload'
type LocalImage = {base64:string;mimeType:string}
const props=defineProps<{source:LocalImage;edited:LocalImage;mask:string}>()
const busy=ref(false), error=ref(''), url=ref(''), report=ref('')
let disposed=false
function release(){ if(url.value) URL.revokeObjectURL(url.value); url.value='' }
onBeforeUnmount(()=>{disposed=true;release()})
async function apply(){
  if(busy.value) return
  busy.value=true;error.value='';report.value='';release()
  try {
    await allowFeedbackPaint()
    if(disposed) return
    const r=await compositePixelLock(props.source,props.edited,{base64:props.mask,mimeType:'image/png'})
    if(disposed) return
    url.value=URL.createObjectURL(r.blob)
    report.value=r.width+' × '+r.height+' PNG · '+(100*r.protectedPixels/r.totalPixels).toFixed(2)+'% protected area · '+r.matching.toLocaleString()+' / '+r.protectedPixels.toLocaleString()+' protected pixels verified identical'
  } catch(e){if(!disposed) error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
</script>
<template>
  <section class="mt-3 rounded-lg border border-violet-500 p-3 space-y-2">
    <h3 class="font-semibold">Pixel Lock · local / free</h3>
    <p class="text-xs text-gray-500">Restore original pixels outside the painted edit region. No API calls. The AI result and history stay unchanged. Requires opaque images and matching framing; the preview may show seams if the AI moved the subject.</p>
    <button type="button" class="w-full rounded bg-violet-600 p-2 text-white disabled:opacity-40" :disabled="busy" @click="apply">{{busy?'Compositing locally…':'Create Pixel Lock preview'}}</button>
    <p v-if="error" role="alert" class="text-sm text-red-500">{{error}}</p>
    <template v-if="url">
      <img :src="url" alt="Pixel Lock composite" class="w-full rounded"/>
      <p class="text-xs">{{report}}</p>
      <a :href="url" download="banacanvas-pixel-lock.png" class="block rounded border border-violet-500 p-2 text-center">Download verified PNG</a>
    </template>
  </section>
</template>

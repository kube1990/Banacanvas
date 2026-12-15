<script setup lang="ts">
import { ref, shallowRef, onBeforeUnmount } from 'vue'
import { compositePixelLock } from '../pixelLock'
import { allowFeedbackPaint } from '../referenceUpload'
import type { Fidelity } from '../imageFidelity'
import RegionMaskRefine from './RegionMaskRefine.vue'
type LocalImage = {base64:string;mimeType:string}
const props=defineProps<{source:LocalImage;edited:LocalImage;mask:string;initialProtection?:string}>()
const currentMask=ref(props.mask), protection=ref(props.initialProtection??''), refining=ref(!props.mask)
function acceptMask(mask:string,protect:string){currentMask.value=mask;protection.value=protect;refining.value=false;release();report.value='';error.value=''}
function resetMask(){currentMask.value=props.mask;protection.value=props.initialProtection??'';release();report.value='';error.value='';refining.value=!props.mask}
const busy=ref(false), error=ref(''), url=ref(''), report=ref('')
const feather=ref(0), appliedFeather=ref(0)
const stats=shallowRef<Pick<Awaited<ReturnType<typeof compositePixelLock>>,'before'|'after'>|null>(null)
const heatBefore=ref(''),heatAfter=ref('')
const showHeat=ref(false)
let disposed=false
function release(){ if(url.value) URL.revokeObjectURL(url.value); url.value='';stats.value=null;heatBefore.value=heatAfter.value='' }
onBeforeUnmount(()=>{disposed=true;release()})
function heatUrl(map:{rgba:Uint8ClampedArray;width:number;height:number}) {
  const c=document.createElement('canvas');c.width=map.width;c.height=map.height
  try {
    const ctx=c.getContext('2d')
    if(!ctx) throw new Error('Heatmap canvas unavailable.')
    const img=ctx.createImageData(map.width,map.height);img.data.set(map.rgba);ctx.putImageData(img,0,0)
    return c.toDataURL('image/png')
  } finally {c.width=c.height=0}
}
function exact(s:Fidelity){return s.pixels?(100*s.exact/s.pixels).toFixed(2)+'%':'—'}
function mae(s:Fidelity){return s.mae===null?'—':s.mae.toFixed(3)}
function psnr(s:Fidelity){return !s.pixels?'—':s.psnr===null?'∞':s.psnr.toFixed(2)+' dB'}
function leakage(s:Fidelity){return s.pixels?(100*s.changedAbove10/s.pixels).toFixed(2)+'%':'—'}
async function apply(){
  if(busy.value||!currentMask.value||refining.value) return
  busy.value=true;error.value='';report.value='';release()
  const radius=feather.value
  try {
    await allowFeedbackPaint()
    if(disposed) return
    const r=await compositePixelLock(props.source,props.edited,{base64:currentMask.value,mimeType:'image/png'},radius)
    if(disposed) return
    const before=heatUrl(r.mapBefore),after=heatUrl(r.mapAfter)
    url.value=URL.createObjectURL(r.blob)
    heatBefore.value=before;heatAfter.value=after
    appliedFeather.value=r.feather;stats.value={before:r.before,after:r.after}
    report.value=r.width+' × '+r.height+' PNG · '+(100*r.protectedPixels/r.totalPixels).toFixed(2)+'% protected area · '+r.matching.toLocaleString()+' / '+r.protectedPixels.toLocaleString()+' protected pixels verified identical'
  } catch(e){if(!disposed) error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
</script>
<template>
  <section class="mt-3 rounded-lg border border-violet-500 p-3 space-y-3">
    <h3 class="font-semibold">Precision Edit V3 · local / free</h3>
    <p class="text-xs text-gray-500">Restore original pixels outside the painted edit region. No API calls. The AI result and history stay unchanged. Requires opaque images and matching framing; the preview may show seams if the AI moved the subject.</p>
    <div class="flex gap-2">
      <button type="button" :disabled="busy||refining" class="flex-1 rounded border border-violet-500 p-2 text-xs" @click="refining=true">Refine mask · free</button>
      <button v-if="props.mask" type="button" :disabled="busy||refining" class="flex-1 rounded border p-2 text-xs" @click="resetMask">Restore initial mask</button>
    </div>
    <RegionMaskRefine v-if="refining" :source="source" :edited="edited" :mask="currentMask" :protection="protection" @apply="acceptMask" @close="refining=false"/>
    <p v-if="!currentMask" class="text-xs">Paint and accept a mask before composing.</p>
    <label class="block text-sm">Inward feather: {{feather}} source pixels
      <input v-model.number="feather" type="range" min="0" max="64" step="1" :disabled="busy" class="block w-full accent-violet-600"/>
    </label>
    <p class="text-xs text-gray-500">0 = original mask. Higher values soften only inside the edit region and may weaken small edits. No expansion into protected pixels.</p>
    <button type="button" class="w-full rounded bg-violet-600 p-2 text-white disabled:opacity-40" :disabled="busy||refining||!currentMask" @click="apply">{{busy?'Compositing and measuring locally…':url?'Recompute preview · free':'Create Pixel Lock preview · free'}}</button>
    <p v-if="error" role="alert" class="text-sm text-red-500">{{error}}</p>
    <template v-if="url && stats">
      <img :src="url" alt="Pixel Lock composite" class="w-full rounded"/>
      <p class="text-xs">{{report}} · feather {{appliedFeather}} px</p>
      <p v-if="feather!==appliedFeather" class="text-xs text-amber-500">Slider changed. Recompute to update the preview and PNG.</p>
      <a :href="url" download="banacanvas-pixel-lock.png" class="block rounded border border-violet-500 p-2 text-center">Download verified PNG</a>
      <details open class="space-y-2">
        <summary class="cursor-pointer font-medium">Image fidelity analytics</summary>
        <p class="text-xs text-gray-500">AI output vs source and exported PNG vs source, on the source-sized RGB grid. If the AI output has a different resolution, it is resampled. Whole-image and editable-area differences include intended changes.</p>
        <div class="overflow-x-auto">
          <table class="w-full text-xs text-left">
            <thead><tr><th class="p-1">Metric</th><th class="p-1">Raw AI</th><th class="p-1">Locked PNG</th></tr></thead>
            <tbody>
              <tr><td class="p-1">Protected RGB MAE</td><td>{{mae(stats.before.protected)}}</td><td>{{mae(stats.after.protected)}}</td></tr>
              <tr><td class="p-1">Protected exact RGB</td><td>{{exact(stats.before.protected)}}</td><td>{{exact(stats.after.protected)}}</td></tr>
              <tr><td class="p-1">Protected leakage (&gt;10)</td><td>{{leakage(stats.before.protected)}}</td><td>{{leakage(stats.after.protected)}}</td></tr>
              <tr><td class="p-1">Protected PSNR</td><td>{{psnr(stats.before.protected)}}</td><td>{{psnr(stats.after.protected)}}</td></tr>
              <tr><td class="p-1">Whole-image RGB MAE</td><td>{{mae(stats.before.all)}}</td><td>{{mae(stats.after.all)}}</td></tr>
              <tr><td class="p-1">Editable RGB MAE</td><td>{{mae(stats.before.editable)}}</td><td>{{mae(stats.after.editable)}}</td></tr>
            </tbody>
          </table>
        </div>
        <button type="button" class="w-full rounded border border-violet-500 p-2 text-xs" @click="showHeat=!showHeat">{{showHeat?'Hide':'Show'}} difference heatmaps</button>
        <div v-if="showHeat" class="space-y-2">
          <div class="grid grid-cols-2 gap-2">
            <figure><img :src="heatBefore" alt="Raw AI differences" class="w-full rounded"/><figcaption class="text-xs">Raw AI</figcaption></figure>
            <figure><img :src="heatAfter" alt="Locked PNG differences" class="w-full rounded"/><figcaption class="text-xs">Locked PNG</figcaption></figure>
          </div>
          <p class="text-xs">Black = exact RGB, blue = small difference, red = larger difference, yellow = max channel difference ≥32/255. Each map cell shows its maximum error; same scale for both.</p>
        </div>
      </details>
    </template>
  </section>
</template>

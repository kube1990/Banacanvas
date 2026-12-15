<script setup lang="ts">
import {ref,shallowRef,onBeforeUnmount} from 'vue'
import RegionMaskRefine from './RegionMaskRefine.vue'
type Img={base64:string;mimeType:string}
const props=defineProps<{initial?:Img}>()
const emit=defineEmits<{(e:'close'):void}>()
const source=shallowRef<Img|null>(props.initial??null),name=ref(props.initial?'Current result':''),revision=ref(0),busy=ref(false),error=ref('')
let disposed=false
onBeforeUnmount(()=>{disposed=true})
async function open(e:Event){
 const input=e.target as HTMLInputElement,file=input.files?.[0];input.value=''
 if(!file||busy.value)return
 busy.value=true;error.value=''
 try{
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>32_000_000)throw new Error('Choose PNG, JPEG or WebP up to 32 MB.')
  const bitmap=await createImageBitmap(file)
  try{if(bitmap.width*bitmap.height>12_000_000)throw new Error('Local editor limit: 12 megapixels. Resize the image first.')}finally{bitmap.close()}
  const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=r.onabort=()=>reject(new Error('Read failed'));r.readAsDataURL(file)})
  if(disposed)return
  source.value={base64:data.slice(data.indexOf(',')+1),mimeType:file.type};name.value=file.name;revision.value++
 }catch(e){if(!disposed)error.value=e instanceof Error?e.message:String(e)}finally{busy.value=false}
}
</script>
<template>
 <Teleport to="body">
  <div class="fixed inset-0 z-[1200] overflow-y-auto bg-gray-950 p-3 text-white" role="dialog" aria-modal="true" aria-label="Mask Studio" @keydown.esc.stop="emit('close')">
   <div class="mx-auto max-w-2xl space-y-3">
    <header class="flex items-center justify-between"><h2 class="text-lg font-semibold">Mask Studio V3.1 · free</h2><button type="button" class="rounded border p-2" @click="emit('close')">Close</button></header>
    <p class="text-sm text-gray-400">Select visible pixels and export a mask or a full-canvas transparent cutout. All processing stays in this browser. No AI request.</p>
    <label class="block text-sm">Choose photo (replaces current selection)<input type="file" accept="image/png,image/jpeg,image/webp" :disabled="busy" @change="open" class="block w-full text-xs"/></label>
    <p class="text-xs">{{name}}</p><p v-if="busy" class="text-xs">Reading local file…</p><p v-if="error" role="alert" class="text-sm text-red-400">{{error}}</p>
    <RegionMaskRefine v-if="source" :key="revision" :source="source" :edited="source" mask="" protection="" standalone @close="emit('close')"/>
   </div>
  </div>
 </Teleport>
</template>

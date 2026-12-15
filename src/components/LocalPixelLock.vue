<script setup lang="ts">
import {ref,shallowRef} from 'vue'
import RegionPixelLock from './RegionPixelLock.vue'
type LocalImage={base64:string;mimeType:string;name:string}
const source=shallowRef<LocalImage|null>(null),edited=shallowRef<LocalImage|null>(null)
const mask=ref(''),maskName=ref(''),busy=ref(false),error=ref(''),revision=ref(0)
async function read(e:Event,kind:'source'|'edited'|'mask'){
  const input=e.target as HTMLInputElement,file=input.files?.[0];input.value=''
  if(!file||busy.value)return
  busy.value=true;error.value=''
  try{
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>32_000_000)throw new Error('Choose a PNG, JPEG or WebP up to 32 MB.')
    if(kind==='mask'&&file.type!=='image/png')throw new Error('Mask must be a transparent PNG.')
    const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=r.onabort=()=>reject(new Error('Read failed'));r.readAsDataURL(file)})
    const base64=data.split(',')[1];if(!base64)throw new Error('Empty image')
    const bitmap=await createImageBitmap(file)
    try{
      if(bitmap.width*bitmap.height>12_000_000)throw new Error('Local input exceeds 12 megapixels.')
      if(kind==='mask'){
        if(bitmap.width*bitmap.height>4_500_000)throw new Error('Mask exceeds 4.5 megapixels.')
        const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height
        try{const x=c.getContext('2d');if(!x)throw new Error('Canvas unavailable');x.drawImage(bitmap,0,0);const a=x.getImageData(0,0,c.width,c.height).data;let zero=false,nonzero=false;for(let i=3;i<a.length;i+=4){if(a[i]===0)zero=true;else nonzero=true;if(zero&&nonzero)break}if(!zero||!nonzero)throw new Error('Mask must contain transparent protected pixels and nontransparent editable pixels.')}
        finally{c.width=c.height=0}
        mask.value=base64;maskName.value=file.name
      }else{const v={base64,mimeType:file.type,name:file.name};if(kind==='source')source.value=v;else edited.value=v;mask.value='';maskName.value=''}
      revision.value++
    }finally{bitmap.close()}
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
function clearMask(){mask.value='';maskName.value='';revision.value++}
</script>
<template>
  <section class="mt-2 space-y-2 rounded border border-violet-500 p-3">
    <h3 class="font-semibold">Local Pixel Lock recovery · free</h3>
    <p class="text-xs text-gray-500">Load the exact original and the raw AI result from a previous session. Draw a new mask or import a saved transparent edit mask. No image upload to an AI provider and no paid generation.</p>
    <label class="block text-sm">1. Original photo<input type="file" accept="image/png,image/jpeg,image/webp" :disabled="busy" class="block w-full text-xs" @change="read($event,'source')"/><span class="block text-xs">{{source?.name}}</span></label>
    <label class="block text-sm">2. Raw AI result<input type="file" accept="image/png,image/jpeg,image/webp" :disabled="busy" class="block w-full text-xs" @change="read($event,'edited')"/><span class="block text-xs">{{edited?.name}}</span></label>
    <label v-if="source&&edited" class="block text-sm">3. Optional transparent edit mask<input type="file" accept="image/png" :disabled="busy" class="block w-full text-xs" @change="read($event,'mask')"/><span class="block text-xs">{{maskName}}</span></label>
    <button v-if="mask" type="button" :disabled="busy" class="rounded border p-2 text-xs" @click="clearMask">Discard imported mask</button>
    <p v-if="error" role="alert" class="text-xs text-red-500">{{error}}</p>
    <p v-if="busy" class="text-xs">Reading local image…</p>
    <RegionPixelLock v-if="source&&edited" :key="revision" :source="source" :edited="edited" :mask="mask"/>
  </section>
</template>

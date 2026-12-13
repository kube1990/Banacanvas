<script setup lang="ts">
import {computed,ref,shallowRef,onMounted,onBeforeUnmount} from 'vue'
import {pixelRegion,regionOutputSize,cropRegion,type PixelRegion} from '../localRegion'
import {downloadWorkspaceFile} from '../workspaceProject'
const props=defineProps<{source:{base64:string;mimeType:string};canAddReference:boolean}>()
const emit=defineEmits<{(e:'close'):void;(e:'reference',base64:string,mimeType:string):void}>()
const image=ref<HTMLImageElement|null>(null), stage=ref<HTMLDivElement|null>(null)
const loaded=ref(false),busy=ref(false),error=ref(''),status=ref('')
const dims=ref({w:1,h:1}),region=shallowRef<PixelRegion>({x:0,y:0,width:0,height:0})
const factor=ref(1)
const viewport=ref<{width:number;height:number;top:number;left:number}|null>(null)
function syncViewport(){const v=window.visualViewport;viewport.value=v?{width:v.width,height:v.height,top:v.offsetTop,left:v.offsetLeft}:null}
const style=computed(()=>{const v=viewport.value;return v?{top:v.top+'px',left:v.left+'px',width:v.width+'px',height:v.height+'px',right:'auto',bottom:'auto'}:{height:'100dvh'}})
const output=computed(()=>{try{return regionOutputSize(region.value,factor.value)}catch{return null}})
const selectionStyle=computed(()=>({left:region.value.x/dims.value.w*100+'%',top:region.value.y/dims.value.h*100+'%',width:region.value.width/dims.value.w*100+'%',height:region.value.height/dims.value.h*100+'%'}))
type Point={x:number;y:number}
let drag:{id:number;mode:'new'|'move'|'resize';start:Point;original:PixelRegion;anchor:Point}|null=null
let disposed=false
function onLoad(){
  const img=image.value
  if(!img)return
  dims.value={w:img.naturalWidth,h:img.naturalHeight}
  loaded.value=true
  region.value=pixelRegion({x:dims.value.w*.15,y:dims.value.h*.05},{x:dims.value.w*.85,y:dims.value.h*.45},dims.value.w,dims.value.h)
}
function point(e:PointerEvent):Point{
  const r=stage.value!.getBoundingClientRect()
  return {x:Math.max(0,Math.min(dims.value.w,(e.clientX-r.left)/r.width*dims.value.w)),y:Math.max(0,Math.min(dims.value.h,(e.clientY-r.top)/r.height*dims.value.h))}
}
function begin(e:PointerEvent,mode:'new'|'move'|'resize',corner='br'){
  if(!loaded.value||busy.value||drag||e.button!==0||!stage.value)return
  e.preventDefault()
  const p=point(e),r=region.value
  const anchor={x:corner.includes('l')?r.x+r.width:r.x,y:corner.includes('t')?r.y+r.height:r.y}
  stage.value.setPointerCapture(e.pointerId)
  drag={id:e.pointerId,mode,start:p,original:{...r},anchor}
  if(mode==='new')region.value=pixelRegion(p,p,dims.value.w,dims.value.h)
  error.value='';status.value=''
}
function move(e:PointerEvent){
  const d=drag
  if(!d||d.id!==e.pointerId)return
  const p=point(e),r=d.original
  if(d.mode==='move'){
    region.value={...r,x:Math.round(Math.max(0,Math.min(dims.value.w-r.width,r.x+p.x-d.start.x))),y:Math.round(Math.max(0,Math.min(dims.value.h-r.height,r.y+p.y-d.start.y)))}
  }else region.value=pixelRegion(d.mode==='new'?d.start:d.anchor,p,dims.value.w,dims.value.h)
}
function end(e:PointerEvent){if(drag?.id===e.pointerId)drag=null}
function full(){region.value={x:0,y:0,width:dims.value.w,height:dims.value.h};status.value=''}
async function save(asReference:boolean){
  if(!image.value||!output.value||busy.value||asReference&&!props.canAddReference)return
  busy.value=true;error.value='';status.value=''
  let c:HTMLCanvasElement|undefined
  try{
    c=cropRegion(image.value,region.value,factor.value)
    const blob=await new Promise<Blob>((resolve,reject)=>c!.toBlob(b=>b?resolve(b):reject(new Error('PNG export failed')),'image/png'))
    if(disposed)return
    if(asReference){
      const data=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob)})
      if(!disposed){emit('reference',data.slice(data.indexOf(',')+1),'image/png');emit('close')}
    }else{downloadWorkspaceFile(blob,'banacanvas-region-'+Date.now()+'.png');status.value='PNG prepared'}
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
  finally{if(c)c.width=c.height=0;busy.value=false}
}
onMounted(()=>{syncViewport();window.visualViewport?.addEventListener('resize',syncViewport);window.visualViewport?.addEventListener('scroll',syncViewport);window.addEventListener('resize',syncViewport)})
onBeforeUnmount(()=>{disposed=true;window.visualViewport?.removeEventListener('resize',syncViewport);window.visualViewport?.removeEventListener('scroll',syncViewport);window.removeEventListener('resize',syncViewport)})
</script>
<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[1200] flex min-h-0 flex-col overflow-hidden bg-gray-950 text-white" :style="style" role="dialog" aria-modal="true" aria-label="Extract Region" @keydown.esc.stop="emit('close')">
      <header class="flex shrink-0 items-center justify-between gap-2 border-b border-gray-700 p-2" style="padding-top:max(8px,env(safe-area-inset-top))">
        <div><h2 class="font-semibold">Extract Region</h2><p class="text-xs text-gray-400">Drag to select · move inside · resize corners</p></div>
        <button type="button" class="min-h-11 rounded border px-3 py-2" @click="emit('close')">Close ×</button>
      </header>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <div ref="stage" class="relative mx-auto select-none" :style="{width:'100%',maxWidth:loaded?'min(100%, '+(55*dims.w/dims.h)+'dvh)':'100%',touchAction:'none'}" @pointerdown="begin($event,'new')" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end">
          <img ref="image" :src="'data:'+source.mimeType+';base64,'+source.base64" alt="Source image" class="block w-full" draggable="false" @load="onLoad" @error="error='Cannot decode source image'"/>
          <div v-if="loaded && region.width && region.height" class="absolute border-2 border-violet-400" :style="{...selectionStyle,boxShadow:'0 0 0 9999px rgba(0,0,0,.45)'}" @pointerdown.stop="begin($event,'move')">
            <button v-for="corner in ['tl','tr','bl','br']" :key="corner" type="button" :aria-label="'Resize '+corner" class="absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 touch-none" :style="{left:corner.endsWith('l')?'0%':'100%',top:corner.startsWith('t')?'0%':'100%'}" @pointerdown.stop="begin($event,'resize',corner)"><span class="mx-auto block h-3 w-3 rounded-sm border border-violet-500 bg-white"/></button>
          </div>
        </div>
      </div>
      <footer class="shrink-0 space-y-2 border-t border-gray-700 bg-gray-950 p-2" style="padding-bottom:max(8px,env(safe-area-inset-bottom))">
        <div class="flex flex-wrap items-center gap-2 text-xs"><span>{{region.width}} × {{region.height}} px</span><button type="button" :disabled="busy||!loaded" class="rounded border px-2 py-1" @click="full">Full image</button><label class="ml-auto">Scale <select v-model.number="factor" :disabled="busy" class="rounded border bg-gray-900 p-1"><option v-for="f in [1,2,3,4]" :key="f" :value="f">×{{f}}</option></select></label></div>
        <p class="text-xs text-gray-400">{{output ? 'Output: '+output.width+' × '+output.height+' px' : 'Select a smaller region / scale (max 32 MP, 8192 px per side)'}} · Local only. Upscale adds no real detail.</p>
        <p v-if="error" class="text-sm text-red-400" role="alert">{{error}}</p><p v-if="status" role="status" class="text-xs text-green-400">{{status}}</p>
        <div class="flex gap-2"><button type="button" :disabled="!output||busy||!loaded" class="flex-1 rounded border px-2 py-3 text-sm disabled:opacity-40" @click="save(false)">Save PNG</button><button type="button" :disabled="!output||busy||!loaded||!canAddReference" class="flex-1 rounded bg-violet-600 px-2 py-3 text-sm disabled:opacity-40" @click="save(true)">Add to References</button></div>
      </footer>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import {computed,ref,shallowRef,onMounted,onBeforeUnmount} from 'vue'
import {pixelRegion,regionOutputSize,cropRegion,type PixelRegion} from '../localRegion'
import {downloadWorkspaceFile} from '../workspaceProject'
import {allowFeedbackPaint,prepareReferenceFile} from '../referenceUpload'
import type {InputImage} from '../types'
const props=defineProps<{source:{base64:string;mimeType:string};canAddReference:boolean;sourceLabel:string;nextReferenceNumber:number;replaceReferenceNumber?:number;smartCompression:boolean}>()
const emit=defineEmits<{(e:'close'):void;(e:'reference',image:InputImage,replace:boolean):void}>()
const sourceUrl=computed(()=> 'data:'+props.source.mimeType+';base64,'+props.source.base64)
const image=ref<HTMLImageElement|null>(null), stage=ref<HTMLDivElement|null>(null)
const loaded=ref(false),busy=ref(false),error=ref(''),status=ref('')
const dims=ref({w:1,h:1}),region=shallowRef<PixelRegion>({x:0,y:0,width:0,height:0})
const factor=ref(1)
const ratio=ref('free')
function ratioPair(){return ratio.value==='free'?null:ratio.value.split(':').map(Number)}
function fitRatio(){const pair=ratioPair();if(!pair||!loaded.value)return;const [a,b]=pair as [number,number];const r=region.value;const k=Math.floor(Math.min((r.width||dims.value.w)/a,(r.height||dims.value.h)/b));if(k<1){region.value={x:0,y:0,width:0,height:0};return}const width=k*a,height=k*b;region.value={x:Math.max(0,Math.min(dims.value.w-width,Math.round(r.x+(r.width-width)/2))),y:Math.max(0,Math.min(dims.value.h-height,Math.round(r.y+(r.height-height)/2))),width,height}}
function ratioRegion(a:Point,b:Point){const pair=ratioPair();if(!pair)return pixelRegion(a,b,dims.value.w,dims.value.h);const [rw,rh]=pair as [number,number];const sx=b.x<a.x?-1:1,sy=b.y<a.y?-1:1;const ax=Math.round(a.x),ay=Math.round(a.y);const roomX=sx<0?ax:dims.value.w-ax,roomY=sy<0?ay:dims.value.h-ay;const k=Math.max(0,Math.floor(Math.min(Math.max(Math.abs(b.x-a.x)/rw,Math.abs(b.y-a.y)/rh),roomX/rw,roomY/rh)));return pixelRegion({x:ax,y:ay},{x:ax+sx*k*rw,y:ay+sy*k*rh},dims.value.w,dims.value.h)}
const viewport=ref<{width:number;height:number;top:number;left:number}|null>(null)
function syncViewport(){const v=window.visualViewport;viewport.value=v?{width:v.width,height:v.height,top:v.offsetTop,left:v.offsetLeft}:null}
const style=computed(()=>{const v=viewport.value;return v?{top:v.top+'px',left:v.left+'px',width:v.width+'px',height:v.height+'px',right:'auto',bottom:'auto'}:{height:'100dvh'}})
const output=computed(()=>{try{return regionOutputSize(region.value,factor.value)}catch{return null}})
const selectionStyle=computed(()=>({left:region.value.x/dims.value.w*100+'%',top:region.value.y/dims.value.h*100+'%',width:region.value.width/dims.value.w*100+'%',height:region.value.height/dims.value.h*100+'%'}))
type Point={x:number;y:number}
let drag:{id:number;mode:'new'|'move'|'resize';start:Point;original:PixelRegion;anchor:Point}|null=null
let disposed=false
let frame=0
let pendingPoint:Point|null=null
function cancelMove(){if(frame)cancelAnimationFrame(frame);frame=0;pendingPoint=null}
function flushMove(){
  if(frame)cancelAnimationFrame(frame)
  frame=0
  const coords=pendingPoint;pendingPoint=null
  const d=drag
  if(!coords||!d||!stage.value)return
  const p=point(coords),r=d.original
  if(d.mode==='move'){
    region.value={...r,x:Math.round(Math.max(0,Math.min(dims.value.w-r.width,r.x+p.x-d.start.x))),y:Math.round(Math.max(0,Math.min(dims.value.h-r.height,r.y+p.y-d.start.y)))}
  }else region.value=ratioRegion(d.mode==='new'?d.start:d.anchor,p)
}
function onLoad(){
  const img=image.value
  if(!img)return
  dims.value={w:img.naturalWidth,h:img.naturalHeight}
  loaded.value=true
  region.value=pixelRegion({x:dims.value.w*.15,y:dims.value.h*.05},{x:dims.value.w*.85,y:dims.value.h*.45},dims.value.w,dims.value.h)
}
function point(p:Point):Point{
  const r=stage.value!.getBoundingClientRect()
  return {x:Math.max(0,Math.min(dims.value.w,(p.x-r.left)/r.width*dims.value.w)),y:Math.max(0,Math.min(dims.value.h,(p.y-r.top)/r.height*dims.value.h))}
}
function begin(e:PointerEvent,mode:'new'|'move'|'resize',corner='br'){
  if(!loaded.value||busy.value||drag||e.button!==0||!stage.value)return
  e.preventDefault()
  cancelMove()
  const p=point({x:e.clientX,y:e.clientY}),r=region.value
  const anchor={x:corner.includes('l')?r.x+r.width:r.x,y:corner.includes('t')?r.y+r.height:r.y}
  stage.value.setPointerCapture(e.pointerId)
  drag={id:e.pointerId,mode,start:p,original:{...r},anchor}
  if(mode==='new')region.value=pixelRegion(p,p,dims.value.w,dims.value.h)
  error.value='';status.value=''
}
function move(e:PointerEvent){
  const d=drag
  if(!d||d.id!==e.pointerId)return
  pendingPoint={x:e.clientX,y:e.clientY}
  if(!frame)frame=requestAnimationFrame(flushMove)
}
function end(e:PointerEvent){
  if(drag?.id!==e.pointerId)return
  if(e.type==='pointerup')pendingPoint={x:e.clientX,y:e.clientY}
  flushMove()
  drag=null
}
function full(){region.value={x:0,y:0,width:dims.value.w,height:dims.value.h};fitRatio();status.value=''}
async function save(destination:'download'|'add'|'replace'){
  if(!image.value||!output.value||busy.value||drag||destination==='add'&&!props.canAddReference||destination==='replace'&&!props.replaceReferenceNumber)return
  busy.value=true;error.value='';status.value='Preparing crop…'
  const selected={...region.value},scale=factor.value
  let c:HTMLCanvasElement|undefined
  try{
    await allowFeedbackPaint()
    if(disposed||!image.value)return
    c=cropRegion(image.value,selected,scale)
    const blob=await new Promise<Blob>((resolve,reject)=>c!.toBlob(b=>b?resolve(b):reject(new Error('PNG export failed')),'image/png'))
    c.width=c.height=0;c=undefined
    if(disposed)return
    if(destination==='download'){
      downloadWorkspaceFile(blob,'banacanvas-region-'+Date.now()+'.png');status.value='PNG saved to device. References unchanged.'
    }else{
      status.value='Preparing reference preview…'
      const file=new File([blob],'banacanvas-region-'+Date.now()+'.png',{type:'image/png'})
      const prepared=await prepareReferenceFile(file,props.smartCompression)
      if(!disposed){emit('reference',prepared,destination==='replace');emit('close')}
    }
  }catch(e){if(!disposed){error.value=e instanceof Error?e.message:String(e);status.value=''}}
  finally{if(c)c.width=c.height=0;busy.value=false}
}
onMounted(()=>{syncViewport();window.visualViewport?.addEventListener('resize',syncViewport);window.visualViewport?.addEventListener('scroll',syncViewport);window.addEventListener('resize',syncViewport)})
onBeforeUnmount(()=>{disposed=true;cancelMove();drag=null;window.visualViewport?.removeEventListener('resize',syncViewport);window.visualViewport?.removeEventListener('scroll',syncViewport);window.removeEventListener('resize',syncViewport)})
</script>
<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[1200] flex min-h-0 flex-col overflow-hidden bg-gray-950 text-white" :style="style" role="dialog" aria-modal="true" aria-label="Extract Region" @keydown.esc.stop="emit('close')">
      <header class="flex shrink-0 items-center justify-between gap-2 border-b border-gray-700 p-2" style="padding-top:max(8px,env(safe-area-inset-top))">
        <div><h2 class="font-semibold">Crop / Extract Region · free</h2><p class="text-xs text-gray-400">Source: {{ sourceLabel }} · {{ dims.w }} × {{ dims.h }} px</p></div>
        <button type="button" class="min-h-11 rounded border px-3 py-2" @click="emit('close')">Close ×</button>
      </header>
      <div class="min-h-0 flex-1 overflow-auto p-2">
        <div ref="stage" class="relative mx-auto select-none" :style="{width:'100%',maxWidth:loaded?'min(100%, '+(55*dims.w/dims.h)+'dvh)':'100%',touchAction:'none'}" @pointerdown="begin($event,'new')" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end">
          <img ref="image" :src="sourceUrl" alt="Source image" class="block w-full" draggable="false" @load="onLoad" @error="error='Cannot decode source image'"/>
          <div v-if="loaded && region.width && region.height" class="pointer-events-none absolute inset-0" aria-hidden="true">
            <div class="absolute inset-x-0 top-0 bg-black/45" :style="{height:selectionStyle.top}"/>
            <div class="absolute inset-x-0 bottom-0 bg-black/45" :style="{top:'calc('+selectionStyle.top+' + '+selectionStyle.height+')'}"/>
            <div class="absolute left-0 bg-black/45" :style="{top:selectionStyle.top,height:selectionStyle.height,width:selectionStyle.left}"/>
            <div class="absolute right-0 bg-black/45" :style="{top:selectionStyle.top,height:selectionStyle.height,left:'calc('+selectionStyle.left+' + '+selectionStyle.width+')'}"/>
          </div>
          <div v-if="loaded && region.width && region.height" class="absolute border-2 border-violet-400" :style="selectionStyle" @pointerdown.stop="begin($event,'move')">
            <button v-for="corner in ['tl','tr','bl','br']" :key="corner" type="button" :aria-label="'Resize '+corner" class="absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 touch-none" :style="{left:corner.endsWith('l')?'0%':'100%',top:corner.startsWith('t')?'0%':'100%'}" @pointerdown.stop="begin($event,'resize',corner)"><span class="mx-auto block h-3 w-3 rounded-sm border border-violet-500 bg-white"/></button>
          </div>
        </div>
      </div>
      <footer class="shrink-0 space-y-2 border-t border-gray-700 bg-gray-950 p-2" style="padding-bottom:max(8px,env(safe-area-inset-bottom))">
        <div class="flex flex-wrap items-center gap-2 text-xs"><span>{{region.width}} × {{region.height}} px</span><button type="button" :disabled="busy||!loaded" class="rounded border px-2 py-1" @click="full">Full image</button><label>Aspect <select v-model="ratio" :disabled="busy||!loaded" class="rounded border bg-gray-900 p-1" @change="fitRatio"><option v-for="r in ['free','1:1','9:16','16:9','4:5','5:4','3:4','4:3','2:3','3:2']" :key="r" :value="r">{{r==='free'?'Free':r}}</option></select></label><label class="ml-auto">Scale <select v-model.number="factor" :disabled="busy" class="rounded border bg-gray-900 p-1"><option v-for="f in [1,2,3,4]" :key="f" :value="f">×{{f}}</option></select></label></div>
        <p class="text-xs text-gray-400">{{output ? 'Crop output: '+output.width+' × '+output.height+' px' : 'Reduce area or scale (max 32 MP / 8192 px)'}} · ×1 keeps source pixels; ×2–4 interpolate, no new detail.</p>
        <p class="text-xs text-gray-400">When adding or replacing: {{ smartCompression ? 'Smart quality (large PNGs may be resized / JPEG-compressed)' : 'Original PNG quality' }}. Save PNG always exports the selected crop without Smart Compression. No paid AI request.</p>
        <p v-if="error" class="text-sm text-red-400" role="alert">{{error}}</p><p v-if="status" role="status" class="text-xs text-green-400">{{status}}</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" :disabled="!output||busy||!loaded" class="flex-1 rounded border px-2 py-3 text-sm disabled:opacity-40" @click="save('download')">Save PNG to device</button>
          <button type="button" :disabled="!output||busy||!loaded||!canAddReference" class="flex-1 rounded bg-violet-600 px-2 py-3 text-sm disabled:opacity-40" @click="save('add')">Add as REF {{ nextReferenceNumber }} (keep original)</button>
          <button v-if="replaceReferenceNumber" type="button" :disabled="!output||busy||!loaded" class="w-full rounded border border-violet-400 px-2 py-2 text-sm text-violet-200 disabled:opacity-40" @click="save('replace')">Replace REF {{ replaceReferenceNumber }} with crop (same position)</button>
        </div>
      </footer>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import {ref,onMounted,onBeforeUnmount} from 'vue'
import {refineMaskAlpha} from '../maskRefine'
type Img={base64:string;mimeType:string}
type Point={x:number;y:number}
type Stroke={mode:'edit'|'erase'|'protect'|'unprotect';size:number;points:Point[]}
const props=defineProps<{source:Img;edited:Img;mask:string;protection:string}>()
const emit=defineEmits<{(e:'apply',mask:string,protection:string):void;(e:'close'):void}>()
const bg=ref<'source'|'edited'>('edited'), mode=ref<Stroke['mode']>('edit')
const size=ref(25), radius=ref(0), ready=ref(false),error=ref(''),busy=ref(false)
const overlay=ref<HTMLCanvasElement|null>(null)
const count=ref(0), active=ref<Stroke|null>(null)
const strokes:Stroke[]=[]
let pointer:number|null=null,disposed=false
let frame=0
const edit=document.createElement('canvas'), protect=document.createElement('canvas'), base=document.createElement('canvas'), baseProtect=document.createElement('canvas')
let w=0,h=0
function url(i:Img){return 'data:'+i.mimeType+';base64,'+i.base64}
function load(src:string){return new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(new Error('Mask editor could not decode image'));i.src=src})}
function ctx(c:HTMLCanvasElement){const x=c.getContext('2d',{willReadFrequently:true});if(!x)throw new Error('Canvas unavailable');return x}
function paint(s:Stroke){
  const c=ctx(s.mode==='protect'||s.mode==='unprotect'?protect:edit)
  const p=s.points[0];if(!p)return
  c.save();c.globalCompositeOperation=s.mode==='erase'||s.mode==='unprotect'?'destination-out':'source-over'
  c.strokeStyle=c.fillStyle=s.mode==='protect'||s.mode==='unprotect'?'#22b87c':'#f000b8'
  c.lineWidth=s.size;c.lineCap=c.lineJoin='round';c.beginPath();c.moveTo(p.x,p.y)
  for(const q of s.points.slice(1))c.lineTo(q.x,q.y)
  c.stroke()
  if(s.points.length===1){c.beginPath();c.arc(p.x,p.y,s.size/2,0,Math.PI*2);c.fill()}
  c.restore()
}
function rebuild(){
  if(!overlay.value||!ready.value)return
  ctx(edit).clearRect(0,0,w,h);ctx(edit).drawImage(base,0,0)
  ctx(protect).clearRect(0,0,w,h);ctx(protect).drawImage(baseProtect,0,0)
  for(const s of strokes)paint(s)
  if(active.value)paint(active.value)
  const c=ctx(overlay.value);c.clearRect(0,0,w,h);c.globalAlpha=.45;c.drawImage(edit,0,0);c.globalAlpha=.72;c.drawImage(protect,0,0);c.globalAlpha=1
}
function redraw(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;rebuild()})}
function point(e:PointerEvent){const r=overlay.value!.getBoundingClientRect();return {x:Math.max(0,Math.min(w,(e.clientX-r.left)*w/r.width)),y:Math.max(0,Math.min(h,(e.clientY-r.top)*h/r.height))}}
function start(e:PointerEvent){if(!ready.value||busy.value||active.value||(e.pointerType==='mouse'&&e.button!==0))return;pointer=e.pointerId;overlay.value!.setPointerCapture(e.pointerId);active.value={mode:mode.value,size:size.value*w/overlay.value!.getBoundingClientRect().width,points:[point(e)]};redraw()}
function move(e:PointerEvent){if(active.value&&pointer===e.pointerId){active.value.points.push(point(e));redraw()}}
function finish(e:PointerEvent){if(!active.value||pointer!==e.pointerId)return;const q=point(e),last=active.value.points.at(-1);if(!last||q.x!==last.x||q.y!==last.y)active.value.points.push(q);strokes.push(active.value);active.value=null;pointer=null;count.value=strokes.length;redraw()}
function cancel(){active.value=null;pointer=null;redraw()}
function undo(){if(busy.value||active.value)return;strokes.pop();count.value=strokes.length;redraw()}
function reset(){if(busy.value||active.value)return;strokes.length=0;count.value=0;radius.value=0;redraw()}
async function apply(){
  if(!ready.value||busy.value||active.value)return
  busy.value=true;error.value=''
  try{
    await new Promise<void>(r=>requestAnimationFrame(()=>r()))
    if(disposed)return
    rebuild()
    const data=refineMaskAlpha(ctx(edit).getImageData(0,0,w,h).data,ctx(protect).getImageData(0,0,w,h).data,w,h,radius.value)
    let selected=0;for(let i=3;i<data.length;i+=4)if(data[i])selected++
    if(!selected||selected===w*h)throw new Error('Keep both editable and protected pixels.')
    const c=document.createElement('canvas');c.width=w;c.height=h
    try{const x=ctx(c),pixels=x.createImageData(w,h);pixels.data.set(data);x.putImageData(pixels,0,0);const encoded=c.toDataURL('image/png');if(!encoded.startsWith('data:image/png;base64,'))throw new Error('Mask encoding failed');emit('apply',encoded.split(',')[1]!,protect.toDataURL('image/png').split(',')[1]!)}
    finally{c.width=c.height=0}
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
onMounted(async()=>{
  try{
    const s=await load(url(props.source))
    const ai=await load(url(props.edited))
    if(Math.abs((ai.naturalWidth/ai.naturalHeight)/(s.naturalWidth/s.naturalHeight)-1)>0.01)throw new Error('Original and Raw AI aspect ratios differ. Use matching uncropped images.')
    const m=props.mask?await load('data:image/png;base64,'+props.mask):null
    const protection=props.protection?await load('data:image/png;base64,'+props.protection):null
    if(disposed||!overlay.value)return
    const scale=Math.min(1,2048/Math.max(s.naturalWidth,s.naturalHeight))
    w=m?.naturalWidth||Math.max(1,Math.round(s.naturalWidth*scale));h=m?.naturalHeight||Math.max(1,Math.round(s.naturalHeight*scale))
    if(w*h>4500000||Math.abs((w/h)/(s.naturalWidth/s.naturalHeight)-1)>0.01)throw new Error('Mask grid incompatible with source.')
    for(const c of [edit,protect,base,baseProtect,overlay.value]){c.width=w;c.height=h}
    if(m)ctx(base).drawImage(m,0,0)
    if(protection)ctx(baseProtect).drawImage(protection,0,0,w,h)
    ready.value=true;rebuild()
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
})
onBeforeUnmount(()=>{disposed=true;if(frame)cancelAnimationFrame(frame);for(const c of [edit,protect,base,baseProtect])c.width=c.height=0})
</script>
<template>
  <div class="space-y-2 rounded border border-violet-500 p-2">
    <h4 class="font-medium">Refine mask after generation · free</h4>
    <p class="text-xs text-gray-500">Paint on either image. Pink = edit; green = explicit protection, including against expansion. Outside the effective mask remains original. Expansion can expose AI-changed background; review the new preview.</p>
    <div class="flex gap-2"><button type="button" class="flex-1 rounded border p-2 text-xs" :class="bg==='source'?'border-violet-500':''" @click="bg='source'">Original</button><button type="button" class="flex-1 rounded border p-2 text-xs" :class="bg==='edited'?'border-violet-500':''" @click="bg='edited'">Raw AI</button></div>
    <div class="relative mx-auto w-full max-w-lg">
      <img :src="url(bg==='source'?source:edited)" class="block w-full" :style="ready?{aspectRatio:w+'/'+h,objectFit:'fill'}:{}" alt="Mask painting target" draggable="false"/>
      <canvas ref="overlay" class="absolute inset-0 h-full w-full touch-none" @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="cancel" @lostpointercapture="cancel"/>
    </div>
    <div class="grid grid-cols-2 gap-1">
      <button v-for="item in (['edit','erase','protect','unprotect'] as const)" :key="item" type="button" class="rounded border p-2 text-xs" :class="mode===item?'border-violet-500 font-bold':''" @click="mode=item">{{item==='edit'?'Add edit':item==='erase'?'Erase edit':item==='protect'?'Protect':'Erase protection'}}</button>
    </div>
    <label class="block text-xs">Brush {{size}} screen px<input v-model.number="size" type="range" min="4" max="100" class="block w-full"/></label>
    <label class="block text-xs">Expand edit mask {{radius}} mask px (applied on accept)<input v-model.number="radius" type="range" min="0" max="64" class="block w-full"/></label>
    <div class="flex gap-2"><button type="button" :disabled="!count||busy" class="flex-1 rounded border p-2 text-xs" @click="undo">Undo</button><button type="button" :disabled="busy" class="flex-1 rounded border p-2 text-xs" @click="reset">Reset this session</button></div>
    <p v-if="error" role="alert" class="text-xs text-red-500">{{error}}</p>
    <button type="button" :disabled="!ready||busy||!!active" class="w-full rounded bg-violet-600 p-2 text-white disabled:opacity-40" @click="apply">Accept refined mask · free</button>
    <button type="button" class="w-full rounded border p-2 text-xs" @click="emit('close')">Cancel refinement</button>
  </div>
</template>

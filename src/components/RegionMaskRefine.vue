<script setup lang="ts">
import {ref,onMounted,onBeforeUnmount} from 'vue'
import {refineMaskAlpha} from '../maskRefine'
type Img={base64:string;mimeType:string}
type Point={x:number;y:number}
type Stroke={mode:'edit'|'erase'|'protect'|'unprotect'|'lasso'|'subtract'|'protectLasso'|'invert';size:number;points:Point[]}
const props=defineProps<{source:Img;edited:Img;mask:string;protection:string;standalone?:boolean}>()
const emit=defineEmits<{(e:'apply',mask:string,protection:string):void;(e:'close'):void}>()
const bg=ref<'source'|'edited'>('edited'), mode=ref<Stroke['mode']>('lasso')
const size=ref(25), radius=ref(0), ready=ref(false),error=ref(''),busy=ref(false)
const overlay=ref<HTMLCanvasElement|null>(null)
const count=ref(0), active=ref<Stroke|null>(null),redoCount=ref(0),coverage=ref(''),status=ref('')
const undone:Stroke[]=[]
const strokes:Stroke[]=[]
let sourceImage:HTMLImageElement|null=null,aiImage:HTMLImageElement|null=null
let pointer:number|null=null,disposed=false
let frame=0
const edit=document.createElement('canvas'), protect=document.createElement('canvas'), base=document.createElement('canvas'), baseProtect=document.createElement('canvas')
let w=0,h=0
function url(i:Img){return 'data:'+i.mimeType+';base64,'+i.base64}
function load(src:string){return new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(new Error('Mask editor could not decode image'));i.src=src})}
function ctx(c:HTMLCanvasElement){const x=c.getContext('2d',{willReadFrequently:true});if(!x)throw new Error('Canvas unavailable');return x}
function paint(s:Stroke){
  const c=ctx(s.mode==='protect'||s.mode==='unprotect'||s.mode==='protectLasso'?protect:edit)
  if(s.mode==='invert'){const pixels=c.getImageData(0,0,w,h);for(let i=0;i<pixels.data.length;i+=4){pixels.data[i]=240;pixels.data[i+1]=0;pixels.data[i+2]=184;pixels.data[i+3]=255-pixels.data[i+3]!}c.putImageData(pixels,0,0);return}
  const p=s.points[0];if(!p)return
  c.save();c.globalCompositeOperation=s.mode==='erase'||s.mode==='unprotect'||s.mode==='subtract'?'destination-out':'source-over'
  c.strokeStyle=c.fillStyle=s.mode==='protect'||s.mode==='unprotect'||s.mode==='protectLasso'?'#22b87c':'#f000b8'
  c.lineWidth=s.size;c.lineCap=c.lineJoin='round';c.beginPath();c.moveTo(p.x,p.y)
  for(const q of s.points.slice(1))c.lineTo(q.x,q.y)
  if(s.mode==='lasso'||s.mode==='subtract'||s.mode==='protectLasso'){if(s.points.length>=3){c.closePath();c.fill()}c.restore();return}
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
  const c=ctx(overlay.value);c.clearRect(0,0,w,h);
  if(!active.value){const data=effective();const pixels=c.createImageData(w,h);pixels.data.set(data);let n=0;for(let i=3;i<data.length;i+=4){if(data[i])n++;pixels.data[i]=Math.round(data[i]!*.45)}c.putImageData(pixels,0,0);coverage.value=(100*n/(w*h)).toFixed(2)+'% selected'}else{c.globalAlpha=.45;c.drawImage(edit,0,0);c.globalAlpha=1}
  c.globalAlpha=.72;c.drawImage(protect,0,0);c.globalAlpha=1
}
function effective(){return refineMaskAlpha(ctx(edit).getImageData(0,0,w,h).data,ctx(protect).getImageData(0,0,w,h).data,w,h,radius.value)}
function redraw(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;rebuild()})}
function point(e:PointerEvent){const r=overlay.value!.getBoundingClientRect();return {x:Math.max(0,Math.min(w,(e.clientX-r.left)*w/r.width)),y:Math.max(0,Math.min(h,(e.clientY-r.top)*h/r.height))}}
function start(e:PointerEvent){if(!ready.value||busy.value||active.value||(e.pointerType==='mouse'&&e.button!==0))return;pointer=e.pointerId;overlay.value!.setPointerCapture(e.pointerId);active.value={mode:mode.value,size:size.value*w/overlay.value!.getBoundingClientRect().width,points:[point(e)]};redraw()}
function move(e:PointerEvent){if(active.value&&pointer===e.pointerId){active.value.points.push(point(e));redraw()}}
function finish(e:PointerEvent){if(!active.value||pointer!==e.pointerId)return;const q=point(e),last=active.value.points.at(-1);if(!last||q.x!==last.x||q.y!==last.y)active.value.points.push(q);strokes.push(active.value);undone.length=0;redoCount.value=0;active.value=null;pointer=null;count.value=strokes.length;redraw()}
function cancel(){active.value=null;pointer=null;redraw()}
function undo(){if(busy.value||active.value)return;const s=strokes.pop();if(s)undone.push(s);redoCount.value=undone.length;count.value=strokes.length;redraw()}
function redo(){if(busy.value||active.value)return;const s=undone.pop();if(s)strokes.push(s);count.value=strokes.length;redoCount.value=undone.length;redraw()}
function invert(){if(!ready.value||busy.value||active.value)return;strokes.push({mode:'invert',size:0,points:[]});undone.length=0;redoCount.value=0;count.value=strokes.length;redraw()}
function reset(){if(busy.value||active.value)return;strokes.length=0;undone.length=0;redoCount.value=0;count.value=0;radius.value=0;redraw()}
async function apply(action:'accept'|'mask'|'extract'='accept'){
  if(!ready.value||busy.value||active.value)return
  busy.value=true;error.value='';status.value=''
  try{
    await new Promise<void>(r=>requestAnimationFrame(()=>r()))
    if(disposed)return
    rebuild()
    const data=effective()
    let selected=0;for(let i=3;i<data.length;i+=4)if(data[i])selected++
    if(!selected||(action==='accept'&&selected===w*h))throw new Error('Select a nonempty area; Pixel Lock also needs protected pixels.')
    const c=document.createElement('canvas');c.width=w;c.height=h
    try{
      const x=ctx(c),pixels=x.createImageData(w,h);pixels.data.set(data);x.putImageData(pixels,0,0)
      if(action==='accept'){const encoded=c.toDataURL('image/png');if(!encoded.startsWith('data:image/png;base64,'))throw new Error('Mask encoding failed');emit('apply',encoded.split(',')[1]!,protect.toDataURL('image/png').split(',')[1]!)}
      else if(action==='mask'){await download(c,'banacanvas-edit-mask.png');status.value='Mask PNG exported · transparent outside selection'}
      else{
        const img=bg.value==='source'?sourceImage:aiImage
        if(!img||img.naturalWidth*img.naturalHeight>12_000_000)throw new Error('Extraction limited to 12 megapixels.')
        const output=document.createElement('canvas');output.width=img.naturalWidth;output.height=img.naturalHeight
        try{const o=ctx(output);o.drawImage(img,0,0);o.globalCompositeOperation='destination-in';o.imageSmoothingEnabled=false;o.drawImage(c,0,0,output.width,output.height);await download(output,'banacanvas-extract.png');status.value=output.width+' × '+output.height+' transparent PNG exported'}
        finally{output.width=output.height=0}
      }
    }
    finally{c.width=c.height=0}
  }catch(e){error.value=e instanceof Error?e.message:String(e)}
  finally{busy.value=false}
}
async function download(c:HTMLCanvasElement,name:string){
  const b=await new Promise<Blob>((resolve,reject)=>c.toBlob(v=>v&&v.type==='image/png'?resolve(v):reject(new Error('PNG export failed')),'image/png'))
  const u=URL.createObjectURL(b),a=document.createElement('a');a.href=u;a.download=name
  document.body.appendChild(a);try{a.click()}finally{a.remove();window.setTimeout(()=>URL.revokeObjectURL(u),60_000)}
}
onMounted(async()=>{
  try{
    const s=await load(url(props.source))
    const ai=props.standalone?s:await load(url(props.edited))
    sourceImage=s;aiImage=ai
    if(props.standalone)bg.value='source'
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
onBeforeUnmount(()=>{disposed=true;if(frame)cancelAnimationFrame(frame);sourceImage=aiImage=null;for(const c of [edit,protect,base,baseProtect])c.width=c.height=0})
</script>
<template>
  <div class="space-y-2 rounded border border-violet-500 p-2">
    <h4 class="font-medium">Mask Studio · local / free</h4>
    <p class="text-xs text-gray-500">Paint on either image. Pink = edit; green = explicit protection, including against expansion. Outside the effective mask remains original. Expansion can expose AI-changed background; review the new preview.</p>
    <div v-if="!standalone" class="flex gap-2"><button type="button" class="flex-1 rounded border p-2 text-xs" :class="bg==='source'?'border-violet-500':''" @click="bg='source'">Original</button><button type="button" class="flex-1 rounded border p-2 text-xs" :class="bg==='edited'?'border-violet-500':''" @click="bg='edited'">Raw AI</button></div>
    <div class="relative mx-auto w-full max-w-lg">
      <img :src="url(bg==='source'?source:edited)" class="block w-full" :style="ready?{aspectRatio:w+'/'+h,objectFit:'fill'}:{}" alt="Mask painting target" draggable="false"/>
      <canvas ref="overlay" class="absolute inset-0 h-full w-full touch-none" @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="cancel" @lostpointercapture="cancel"/>
    </div>
    <div class="grid grid-cols-2 gap-1">
      <button v-for="item in (['lasso','subtract','edit','erase','protectLasso','protect','unprotect'] as const)" :key="item" type="button" class="rounded border p-2 text-xs" :class="mode===item?'border-violet-500 font-bold':''" @click="mode=item">{{item==='lasso'?'Lasso +':item==='subtract'?'Lasso −':item==='protectLasso'?'Protect lasso':item==='edit'?'Brush +':item==='erase'?'Eraser':item==='protect'?'Protect brush':'Erase protection'}}</button>
    </div>
    <label class="block text-xs">Brush {{size}} screen px<input v-model.number="size" type="range" min="4" max="100" class="block w-full"/></label>
    <label class="block text-xs">Expand / contract {{radius}} mask px<input v-model.number="radius" type="range" min="-128" max="128" step="1" :disabled="busy||!!active" @change="redraw" class="block w-full"/></label>
    <p class="text-xs">{{w}} × {{h}} mask grid · {{coverage}} · negative shrinks, positive expands. Preview updates on slider release.</p>
    <button type="button" :disabled="!ready||busy||!!active" class="rounded border p-2 text-xs" @click="invert">Invert selection (protection stays)</button>
    <div class="flex gap-2"><button type="button" :disabled="!count||busy" class="flex-1 rounded border p-2 text-xs" @click="undo">Undo</button><button type="button" :disabled="!redoCount||busy" class="flex-1 rounded border p-2 text-xs" @click="redo">Redo</button><button type="button" :disabled="busy" class="flex-1 rounded border p-2 text-xs" @click="reset">Reset this session</button></div>
    <p v-if="error" role="alert" class="text-xs text-red-500">{{error}}</p>
    <button type="button" :disabled="!ready||busy||!!active" class="w-full rounded bg-violet-600 p-2 text-white disabled:opacity-40" v-if="!standalone" @click="apply('accept')">Accept refined mask · free</button>
    <div class="grid grid-cols-2 gap-2"><button type="button" :disabled="!ready||busy||!!active" class="rounded border p-2 text-xs" @click="apply('mask')">Save mask PNG</button><button type="button" :disabled="!ready||busy||!!active" class="rounded bg-violet-600 p-2 text-white text-xs" @click="apply('extract')">Extract transparent PNG</button></div>
    <p v-if="status" role="status" class="text-xs text-green-500">{{status}}</p>
    <button type="button" class="w-full rounded border p-2 text-xs" @click="emit('close')">Close Mask Studio</button>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { maskCanvas, paintStroke, MAX_STROKES, MAX_POINTS, type MaskStroke, type MaskPoint } from '../localMasks'
import { compositeToSource, drawPlacedLayer, type MaskPlacement } from '../maskPlacement'
import { cleanAlpha } from '../localImageLayers'
const props=defineProps<{ image:HTMLImageElement; kind:'overlay'|'base'; strokes:MaskStroke[]; contextBase?:HTMLImageElement|null; contextLayer?:HTMLCanvasElement|null; placement?:MaskPlacement; cutoff?:number }>()
const emit=defineEmits<{(e:'change',strokes:MaskStroke[]):void;(e:'close'):void}>()
const canvas=ref<HTMLCanvasElement|null>(null)
const scroll=ref<HTMLDivElement|null>(null)
const committed=shallowRef<HTMLCanvasElement|null>(null)
const history=shallowRef<MaskStroke[]>([...props.strokes]), redoStack=shallowRef<MaskStroke[]>([])
const mode=ref<'paint'|'restore'|'pan'>('paint')
const size=ref(4),hardness=ref(100),zoom=ref(100),maskOnly=ref(false)
const hasContext=computed(()=>Boolean(props.contextBase && props.placement))
const contextView=ref(hasContext.value)
const showComposite=computed(()=>contextView.value && hasContext.value && !maskOnly.value)
const error=ref('')
const viewport=ref<{width:number;height:number;top:number;left:number}|null>(null)
function syncViewport(){const v=window.visualViewport;viewport.value=v?{width:v.width,height:v.height,top:v.offsetTop,left:v.offsetLeft}:null}
const dialogStyle=computed(()=>{const v=viewport.value;return v?{top:v.top+'px',left:v.left+'px',width:v.width+'px',height:v.height+'px',right:'auto',bottom:'auto'}:{height:'100dvh'}})
const aspect=computed(()=>{const img=showComposite.value?props.contextBase!:props.image;return img.naturalWidth/img.naturalHeight})
const scale=Math.min(1,1400/Math.max(props.image.naturalWidth,props.image.naturalHeight))
const w=Math.max(1,Math.round(props.image.naturalWidth*scale)),h=Math.max(1,Math.round(props.image.naturalHeight*scale))
const viewSize=computed(()=>{const img=showComposite.value?props.contextBase!:props.image;const scale=Math.min(1,1800/Math.max(img.naturalWidth,img.naturalHeight));return {w:Math.max(1,Math.round(img.naturalWidth*scale)),h:Math.max(1,Math.round(img.naturalHeight*scale))}})
const canUndo=computed(()=>history.value.length>0)
const draft=shallowRef<MaskStroke|null>(null)
let pointer:number|null=null,frame=0
let scratch:HTMLCanvasElement|null=null
let source:HTMLCanvasElement|null=null, retouched:HTMLCanvasElement|null=null
function prepareSource(){
  source=document.createElement('canvas');source.width=w;source.height=h
  const ctx=source.getContext('2d')!;ctx.drawImage(props.image,0,0,w,h)
  if(props.kind==='overlay' && props.cutoff){const p=ctx.getImageData(0,0,w,h);cleanAlpha(p.data,props.cutoff);ctx.putImageData(p,0,0)}
  retouched=document.createElement('canvas');retouched.width=w;retouched.height=h
}
function render(){
  const c=canvas.value
  if(!c||!committed.value)return
  const vw=viewSize.value.w,vh=viewSize.value.h
  if(c.width!==vw||c.height!==vh){c.width=vw;c.height=vh}
  const ctx=c.getContext('2d')
  if(!ctx)return
  if(!scratch){scratch=document.createElement('canvas');scratch.width=w;scratch.height=h}
  const mc=scratch.getContext('2d')!
  mc.clearRect(0,0,w,h);mc.drawImage(committed.value,0,0)
  if(draft.value)paintStroke(mc,draft.value,w,h)
  ctx.clearRect(0,0,vw,vh)
  if(maskOnly.value){ctx.fillStyle='black';ctx.fillRect(0,0,vw,vh);ctx.drawImage(scratch,0,0,vw,vh);return}
  if(props.kind==='overlay' && source && retouched){
    const rc=retouched.getContext('2d')!
    rc.clearRect(0,0,w,h);rc.drawImage(source,0,0)
    rc.globalCompositeOperation='destination-out';rc.drawImage(scratch,0,0);rc.globalCompositeOperation='source-over'
    if(showComposite.value && props.contextBase && props.placement){
      ctx.drawImage(props.contextBase,0,0,vw,vh)
      drawPlacedLayer(ctx,retouched,w,h,vw,vh,props.placement)
    }else ctx.drawImage(retouched,0,0,vw,vh)
  }else{
    ctx.drawImage(props.image,0,0,vw,vh)
    if(showComposite.value && props.contextLayer && props.placement){
      drawPlacedLayer(ctx,props.contextLayer,props.contextLayer.width,props.contextLayer.height,vw,vh,{...props.placement,crop:{x:0,y:0,width:1,height:1}})
    }
    mc.globalCompositeOperation='source-in';mc.fillStyle='#ff365f';mc.fillRect(0,0,w,h);mc.globalCompositeOperation='source-over'
    ctx.globalAlpha=0.55;ctx.drawImage(scratch,0,0,vw,vh);ctx.globalAlpha=1
  }
}
function queueRender(){if(!frame)frame=requestAnimationFrame(()=>{frame=0;render()})}
function rebuild(){
  if(committed.value)committed.value.width=committed.value.height=0
  committed.value=maskCanvas(w,h,history.value)
  queueRender()
}
function update(){
  emit('change',[...history.value])
  rebuild()
}
function undo(){
  if(pointer!==null||!history.value.length)return
  redoStack.value=[...redoStack.value,history.value[history.value.length-1]!]
  history.value=history.value.slice(0,-1);update()
}
function redo(){
  if(pointer!==null||!redoStack.value.length)return
  history.value=[...history.value,redoStack.value[redoStack.value.length-1]!]
  redoStack.value=redoStack.value.slice(0,-1);update()
}
function clear(){
  if(pointer!==null||!history.value.length||!window.confirm('Clear all brush edits?'))return
  history.value=[];redoStack.value=[];update()
}
function point(e:PointerEvent):MaskPoint{
  const r=canvas.value!.getBoundingClientRect()
  const p={x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height}
  return showComposite.value && props.kind==='overlay' && props.placement
    ? compositeToSource(p,viewSize.value.w,viewSize.value.h,props.placement) : p
}
function begin(e:PointerEvent){
  if(mode.value==='pan'||pointer!==null||e.button!==0||!canvas.value)return
  e.preventDefault()
  if(history.value.length>=MAX_STROKES){error.value='Stroke limit reached. Undo or clear edits.';return}
  const p=point(e)
  if(p.x<0||p.x>1||p.y<0||p.y>1)return
  error.value=''
  pointer=e.pointerId;canvas.value.setPointerCapture(e.pointerId)
  draft.value={mode:mode.value,size:size.value/100,hardness:props.kind==='base'?1:hardness.value/100,points:[p]}
  queueRender()
}
function move(e:PointerEvent){
  if(pointer!==e.pointerId||!draft.value)return
  e.preventDefault()
  const p=point(e),pts=draft.value.points,last=pts[pts.length-1]!
  if(p.x<0||p.x>1||p.y<0||p.y>1)return
  if(Math.hypot((p.x-last.x)*w,(p.y-last.y)*h)<1.5)return
  if(pts.length<MAX_POINTS)pts.push(p)
  else pts[pts.length-1]=p
  queueRender()
}
function end(e:PointerEvent){
  if(pointer!==e.pointerId)return
  const stroke=draft.value;pointer=null;draft.value=null
  if(stroke){history.value=[...history.value,stroke];redoStack.value=[];update()}
}
function done(){if(pointer!==null&&draft.value){history.value=[...history.value,draft.value];draft.value=null;pointer=null;emit('change',[...history.value])}emit('close')}
function fit(){zoom.value=100;scroll.value?.scrollTo(0,0)}
watch([maskOnly,contextView],()=>{fit();queueRender()})
onMounted(()=>{
  syncViewport();window.visualViewport?.addEventListener('resize',syncViewport);window.visualViewport?.addEventListener('scroll',syncViewport);window.addEventListener('resize',syncViewport);prepareSource();rebuild()
})
onBeforeUnmount(()=>{
  window.visualViewport?.removeEventListener('resize',syncViewport);window.visualViewport?.removeEventListener('scroll',syncViewport);window.removeEventListener('resize',syncViewport)
  if(frame)cancelAnimationFrame(frame)
  if(committed.value)committed.value.width=committed.value.height=0
  if(scratch)scratch.width=scratch.height=0
  if(source)source.width=source.height=0
  if(retouched)retouched.width=retouched.height=0
  if(canvas.value)canvas.value.width=canvas.value.height=0
})
</script>
<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[1100] flex min-h-0 flex-col overflow-hidden bg-gray-950 text-white" :style="dialogStyle" role="dialog" aria-modal="true" :aria-label="kind==='overlay'?'Overlay retouch':'AI edit mask'" @keydown.esc.stop="done">
      <header class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gray-700 p-2" style="padding-top:max(8px,env(safe-area-inset-top))">
        <div><h3 class="font-semibold">{{ kind==='overlay'?'Overlay retouch':'Mark old equipment' }}</h3><p class="text-xs text-gray-400">{{ kind==='overlay'?'Erase / restore original overlay pixels':'Red marks areas for future AI editing' }}</p></div>
        <button type="button" class="min-h-11 rounded bg-violet-600 px-3 py-2 text-sm" @click="done">Done ×</button>
      </header>
      <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-gray-700 p-2 text-xs">
        <button v-for="m in (['paint','restore','pan'] as const)" :key="m" type="button" class="min-h-10 rounded border px-3 py-1" :class="mode===m?'border-violet-400 bg-violet-700':'border-gray-600'" @click="mode=m">{{m==='paint'?(kind==='overlay'?'Erase':'Mark'):m==='restore'?'Restore':'Pan'}}</button>
        <button type="button" :disabled="!canUndo" class="rounded border border-gray-600 px-2 py-2 disabled:opacity-40" @click="undo">Undo</button>
        <button type="button" :disabled="!redoStack.length" class="rounded border border-gray-600 px-2 py-2 disabled:opacity-40" @click="redo">Redo</button>
        <button type="button" :disabled="!canUndo" class="rounded border border-gray-600 px-2 py-2 disabled:opacity-40" @click="clear">Clear</button>
        <label class="flex items-center gap-1"><input v-model="maskOnly" type="checkbox" :disabled="draft!==null" />Mask only</label>
        <button v-if="hasContext" type="button" :disabled="draft!==null || maskOnly" class="rounded border border-violet-400 px-3 py-2 disabled:opacity-40" @click="contextView=!contextView">{{contextView?'View: Composite':kind==='overlay'?'View: Overlay only':'View: Original base'}}</button>
      </div>
      <div ref="scroll" class="min-h-0 flex-1 overflow-auto" style="overscroll-behavior:contain">
        <div class="mx-auto" :style="{width:zoom+'%',maxWidth:zoom===100?'min(100%, '+(54*aspect)+'dvh)':'none'}">
          <canvas ref="canvas" class="block w-full select-none" :style="{aspectRatio:String(aspect),touchAction:mode==='pan'?'pan-x pan-y':'none',backgroundColor:'#e5e7eb',backgroundImage:'conic-gradient(#bfc3ca 25%,#e5e7eb 0 50%,#bfc3ca 0 75%,#e5e7eb 0)',backgroundSize:'20px 20px'}" @pointerdown="begin" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end" />
        </div>
      </div>
      <footer class="shrink-0 space-y-2 border-t border-gray-700 p-2" style="padding-bottom:max(8px,env(safe-area-inset-bottom))">
        <p v-if="error" role="alert" class="text-xs text-red-400">{{error}}</p>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" class="rounded border px-3 py-2" @click="zoom=Math.max(100,zoom-50)">−</button>
          <button type="button" class="rounded border px-3 py-2" @click="fit">Fit</button>
          <button type="button" class="rounded border px-3 py-2" @click="zoom=Math.min(600,zoom+50)">+</button>
          <span>{{zoom}}% · {{history.length}} edits</span>
          <button type="button" class="ml-auto min-h-11 rounded bg-violet-600 px-3 py-2" @click="done">Return to editor</button>
        </div>
        <label class="block text-xs">Brush size: {{size.toFixed(1)}}%<input v-model.number="size" type="range" min="0.2" max="30" step="0.2" class="block w-full accent-violet-500"/></label>
        <label v-if="kind==='overlay'" class="block text-xs">Hardness: {{hardness}}%<input v-model.number="hardness" type="range" min="0" max="100" class="block w-full accent-violet-500"/></label>
      </footer>
    </div>
  </Teleport>
</template>

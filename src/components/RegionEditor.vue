<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount } from 'vue'
import type { InputImage } from '../types'
import ReferenceUrlImport from './ReferenceUrlImport.vue'

import type { AssetInfo } from '../assetLibrary'
import ReferenceThumbnail from './ReferenceThumbnail.vue'
import RegionMaskRefine from './RegionMaskRefine.vue'
import { allowFeedbackPaint, referenceBytes, prepareReferenceFile, optimizeReferenceForRequest, type RegionReferenceQuality } from '../referenceUpload'

const props = defineProps<{ source: { base64: string; mimeType: string } }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'apply', payload: { annotated: string; annotationMimeType: string; instruction: string; width: number; height: number; references: InputImage[]; nativeMask?: { base: string; mask: string }; lockMask?: string; lockProtection?: string }): void
}>()
type Point = { x: number; y: number }
type Stroke = { tool: 'brush' | 'eraser' | 'rectangle'; points: Point[]; size: number }
const image = ref<HTMLImageElement | null>(null)
const overlay = ref<HTMLCanvasElement | null>(null)
const tool = ref<Stroke['tool']>('brush')
const size = ref(35)
const instruction = ref('')
const expandPrompt = ref(false)
const preparing = ref(false)
// The marked image is a visual guide, not a pixel-exact mask. Preserve the exact base separately.
const compactAnnotation = ref(true)
let redrawFrame = 0
function scheduleRedraw() {
  if (!redrawFrame) redrawFrame = requestAnimationFrame(() => { redrawFrame = 0; redraw() })
}
function cancelRedraw() { if (redrawFrame) cancelAnimationFrame(redrawFrame); redrawFrame = 0 }
const references = ref<InputImage[]>([])
const referenceQuality = ref<RegionReferenceQuality>('compact4k')
const pixelLock = ref(true)
const preparedSize = ref('')
async function readLocalReference(blob: Blob) {
  if (!['image/png','image/jpeg','image/webp'].includes(blob.type) || !blob.size || blob.size > 32_000_000) throw new Error('Choose a JPEG, PNG or WebP up to 32 MB (local import limit).')
  const head=new Uint8Array(await blob.slice(0,12).arrayBuffer())
  const jpeg=head[0]===255&&head[1]===216&&head[2]===255
  const png=[137,80,78,71,13,10,26,10].every((v,i)=>head[i]===v)
  const webp=String.fromCharCode(...head.slice(0,4))==='RIFF'&&String.fromCharCode(...head.slice(8,12))==='WEBP'
  if (!(blob.type==='image/jpeg'&&jpeg||blob.type==='image/png'&&png||blob.type==='image/webp'&&webp)) throw new Error('Invalid image format. Check the actual PNG/JPEG/WebP file.')
  const file = blob instanceof File ? blob : new File([blob], 'asset', {type:blob.type})
  return prepareReferenceFile(file, false)
}
async function requestCopies() {
  const quality=referenceQuality.value
  const copies: InputImage[]=[]
  for (const refImage of references.value) copies.push(await optimizeReferenceForRequest(refImage, quality))
  return copies
}
async function previewSizes() {
  if (readingFiles.value || preparing.value || urlBusy.value) return
  readingFiles.value=true; error.value=''; preparedSize.value=''
  try {
    await allowFeedbackPaint()
    const copies=await requestCopies()
    preparedSize.value=copies.map((item,i)=>'REF '+(i+1)+': '+(referenceBytes(item.base64)/1e6).toFixed(2)+' MB').join(' · ') || 'No technical references.'
  } catch(e) { error.value=e instanceof Error?e.message:String(e) }
  finally {readingFiles.value=false}
}
function checkInlineBudget(parts:string[], instruction:string) {
  const bytes=parts.reduce((n,p)=>n+p.length,0)+new TextEncoder().encode(instruction).length+65536
  preparedSize.value='Estimated inline request: '+(bytes/1e6).toFixed(2)+' MB (Base64 + prompt + overhead)'
  if(bytes>19_000_000) throw new Error(preparedSize.value+'. Above local 19 MB safety budget. Choose a smaller technical reference or source. No API request sent.')
}
const readingFiles = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const referencePanelOpen = ref(false)
const referenceMode = ref<'upload' | 'library' | 'url'>('upload')
const assets = ref<AssetInfo[]>([])
const assetSearch = ref('')
const loadingAssets = ref(false)
const assetError = ref('')
const urlBusy = ref(false)
let disposed = false
const filteredAssets = computed(() => {
  const q = assetSearch.value.trim().toLowerCase()
  return assets.value.filter(a => !q || (a.name + ' ' + a.category).toLowerCase().includes(q))
})
async function showAssets() {
  if (preparing.value || readingFiles.value || urlBusy.value || loadingAssets.value) return
  referenceMode.value = 'library'
  loadingAssets.value = true
  assetError.value = ''
  try {
    const { listAssets } = await import('../assetLibrary')
    const items = await listAssets()
    if (!disposed) assets.value = items
  } catch (e) {
    if (!disposed) assetError.value = e instanceof Error ? e.message : String(e)
  } finally { loadingAssets.value = false }
}
async function addAsset(id: string) {
  if (preparing.value || readingFiles.value || urlBusy.value || references.value.length >= 12) return
  readingFiles.value = true
  assetError.value = ''
  try {
    const { loadAsset } = await import('../assetLibrary')
    const input = await readLocalReference(await loadAsset(id))
    if (!disposed) addReference(input)
  } catch (e) {
    if (!disposed) assetError.value = e instanceof Error ? e.message : String(e)
  } finally { readingFiles.value = false }
}
function addReference(image: InputImage) {
  if (!disposed && !preparing.value && references.value.length < 12) { references.value = [...references.value, image]; preparedSize.value = '' }
}
async function addReferenceFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length || preparing.value || readingFiles.value || urlBusy.value) return
  error.value = ''
  readingFiles.value = true
  try {
    for (const file of files.slice(0, 12 - references.value.length)) addReference(await readLocalReference(file))
  } catch (e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { readingFiles.value = false }
}
const ready = ref(false)
const studioOpen=ref(false),studioMask=ref(''),studioProtection=ref(''),studioBusy=ref(false)
const studioImage=shallowRef<HTMLImageElement|null>(null)
async function openStudio(){if(!ready.value||preparing.value||active.value||studioBusy.value||!overlay.value)return;studioBusy.value=true;try{redraw();studioMask.value=(await encodeCanvas(overlay.value,'image/png')).base64;if(!disposed)studioOpen.value=true}catch(e){error.value=String(e)}finally{studioBusy.value=false}}
async function acceptStudio(mask:string,protection:string){studioBusy.value=true;try{const img=await new Promise<HTMLImageElement>((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(new Error('Unable to decode studio mask'));i.src='data:image/png;base64,'+mask});if(disposed)return;studioImage.value=img;studioProtection.value=protection;strokes.value=[];undone.value=[];studioOpen.value=false;redraw()}catch(e){error.value=String(e)}finally{studioBusy.value=false}}
const strokes = ref<Stroke[]>([])
const undone = ref<Stroke[]>([])
const active = ref<Stroke | null>(null)
let pointerId: number | null = null
const sourceUrl = computed(() => 'data:' + props.source.mimeType + ';base64,' + props.source.base64)
const canApply = computed(() => ready.value && !preparing.value && !readingFiles.value && !urlBusy.value && !active.value && !studioOpen.value && !studioBusy.value && (!!studioImage.value || strokes.value.some(s => s.tool !== 'eraser')) && !!instruction.value.trim())

function initialize() {
  if (!image.value || !overlay.value || !image.value.naturalWidth) return
  const scale = Math.min(1, 2048 / Math.max(image.value.naturalWidth, image.value.naturalHeight))
  overlay.value.width = Math.max(1, Math.round(image.value.naturalWidth * scale))
  overlay.value.height = Math.max(1, Math.round(image.value.naturalHeight * scale))
  ready.value = true
  redraw()
}
function renderStroke(ctx: CanvasRenderingContext2D, s: Stroke) {
  const a = s.points[0]
  if (!a) return
  ctx.save()
  ctx.globalCompositeOperation = s.tool === 'eraser' ? 'destination-out' : 'source-over'
  ctx.strokeStyle = ctx.fillStyle = '#f000b8'
  ctx.lineWidth = s.size
  ctx.lineCap = ctx.lineJoin = 'round'
  if (s.tool === 'rectangle') {
    const b = s.points.at(-1) ?? a
    ctx.fillRect(Math.min(a.x,b.x), Math.min(a.y,b.y), Math.abs(b.x-a.x), Math.abs(b.y-a.y))
  } else {
    ctx.beginPath()
    ctx.moveTo(a.x,a.y)
    for (const p of s.points.slice(1)) ctx.lineTo(p.x,p.y)
    ctx.stroke()
    if (s.points.length === 1) {
      ctx.beginPath(); ctx.arc(a.x,a.y,s.size/2,0,2*Math.PI); ctx.fill()
    }
  }
  ctx.restore()
}
function redraw() {
  const c = overlay.value
  const ctx = c?.getContext('2d')
  if (!c || !ctx) return
  ctx.clearRect(0,0,c.width,c.height)
  if(studioImage.value)ctx.drawImage(studioImage.value,0,0,c.width,c.height)
  for (const s of strokes.value) renderStroke(ctx,s)
  if (active.value) renderStroke(ctx,active.value)
}
function point(e: PointerEvent): Point {
  const c = overlay.value!
  const r = c.getBoundingClientRect()
  return { x: Math.max(0, Math.min(c.width,(e.clientX-r.left)*c.width/r.width)), y: Math.max(0, Math.min(c.height,(e.clientY-r.top)*c.height/r.height)) }
}
function start(e: PointerEvent) {
  if (!ready.value || preparing.value || studioOpen.value || studioBusy.value || studioImage.value || active.value || (e.pointerType === 'mouse' && e.button !== 0)) return
  const c = overlay.value!
  pointerId = e.pointerId
  c.setPointerCapture(e.pointerId)
  active.value = { tool: tool.value, size: size.value*c.width/c.getBoundingClientRect().width, points: [point(e)] }
  redraw()
}
function move(e: PointerEvent) {
  if (!active.value || e.pointerId !== pointerId) return
  const p = point(e)
  if (active.value.tool === 'rectangle') active.value.points.splice(1,1,p)
  else active.value.points.push(p)
  scheduleRedraw()
}
function finish(e: PointerEvent) {
  if (!active.value || e.pointerId !== pointerId) return
  move(e)
  cancelRedraw()
  strokes.value.push(active.value)
  active.value = null
  pointerId = null
  undone.value = []
  redraw()
}
function cancelStroke(e: PointerEvent) {
  if (e.pointerId !== pointerId) return
  cancelRedraw()
  active.value = null; pointerId = null; redraw()
}
function undo() { if (preparing.value) return; const s = strokes.value.pop(); if (s) undone.value.push(s); redraw() }
function redo() { if (preparing.value) return; const s = undone.value.pop(); if (s) strokes.value.push(s); redraw() }
function clear() { if (preparing.value||studioBusy.value||studioOpen.value) return; studioImage.value=null;studioProtection.value='';strokes.value = []; undone.value = []; redraw() }
const error = ref('')
function encodeCanvas(canvas: HTMLCanvasElement, mimeType: string): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob || blob.type !== mimeType) { reject(new Error('Unable to encode ' + mimeType)); return }
      const reader = new FileReader()
      reader.onload = () => { const url = String(reader.result); resolve({ base64: url.slice(url.indexOf(',') + 1), mimeType: blob.type }) }
      reader.onerror = reader.onabort = () => reject(new Error('Image encoding failed'))
      reader.readAsDataURL(blob)
    }, mimeType, mimeType === 'image/jpeg' ? 0.95 : undefined)
  })
}
async function apply(mode: 'annotated' | 'native', previewOnly = false) {
  if (!canApply.value || !image.value || !overlay.value) return
  if (mode === 'native' && references.value.length) { error.value = 'Native binary mask requires no additional references. Use annotated edit for those.'; return }
  const lockRequested = pixelLock.value && !previewOnly
  const promptSnapshot = instruction.value.trim()
  const compact = compactAnnotation.value
  const scratch: HTMLCanvasElement[] = []
  preparing.value = true
  error.value = ''
  try {
    await allowFeedbackPaint()
    if (disposed || !image.value || !overlay.value) return
    cancelRedraw(); redraw()
    const mask = overlay.value
    const maskCtx = mask.getContext('2d')
    if (!maskCtx) throw new Error('Mask canvas unavailable.')
    const pixels = maskCtx.getImageData(0,0,mask.width,mask.height).data
    let selected = false
    for (let i = 3; i < pixels.length; i += 4) { if (pixels[i] > 0) { selected = true; break } }
    if (!selected) throw new Error('Mark a region first.')
    let lockMask = lockRequested && mode === 'annotated' ? (await encodeCanvas(mask, 'image/png')).base64 : undefined
    const refSnapshot = await requestCopies()
    if (mode === 'native') {
      if (Math.min(mask.width, mask.height) < 512) throw new Error('Native mask requires both image dimensions to be at least 512 pixels. No request sent.')
      const baseCanvas = document.createElement('canvas'); scratch.push(baseCanvas)
      baseCanvas.width = mask.width; baseCanvas.height = mask.height
      const baseCtx = baseCanvas.getContext('2d')
      const maskCanvas = document.createElement('canvas'); scratch.push(maskCanvas)
      maskCanvas.width = mask.width; maskCanvas.height = mask.height
      const binaryCtx = maskCanvas.getContext('2d')
      if (!baseCtx || !binaryCtx) throw new Error('Unable to prepare native mask.')
      baseCtx.fillStyle = '#ffffff'; baseCtx.fillRect(0,0,mask.width,mask.height)
      baseCtx.drawImage(image.value,0,0,mask.width,mask.height)
      const binary = binaryCtx.createImageData(mask.width,mask.height)
      let white = 0
      for (let i=0; i<pixels.length; i+=4) {
        const v = pixels[i+3]! >= 128 ? 255 : 0
        binary.data[i] = v; binary.data[i+1] = v; binary.data[i+2] = v; binary.data[i+3] = 255
        if (v) white++
      }
      if (!white || white === mask.width * mask.height) throw new Error('Mark a nonempty region, leaving some protected pixels.')
      binaryCtx.putImageData(binary,0,0)
      const base = await encodeCanvas(baseCanvas, 'image/png')
      const binaryMask = await encodeCanvas(maskCanvas, 'image/png')
      if (lockRequested) {
        for (let i=0;i<binary.data.length;i+=4) binary.data[i+3]=binary.data[i]!
        binaryCtx.putImageData(binary,0,0)
        lockMask=(await encodeCanvas(maskCanvas,'image/png')).base64
      }
      checkInlineBudget([base.base64,binaryMask.base64],promptSnapshot)
      if (previewOnly) return
      if (!disposed) emit('apply', { annotated: '', annotationMimeType: 'image/png', instruction: promptSnapshot, width: mask.width, height: mask.height, references: [], nativeMask: { base: base.base64, mask: binaryMask.base64 }, lockMask, lockProtection: lockRequested ? studioProtection.value : undefined })
      return
    }
    const canvas = document.createElement('canvas'); scratch.push(canvas)
    canvas.width = mask.width; canvas.height = mask.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Unable to prepare annotated image.')
    if (compact) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,canvas.width,canvas.height) }
    ctx.drawImage(image.value,0,0,canvas.width,canvas.height)
    ctx.globalAlpha = 0.42
    ctx.drawImage(mask,0,0)
    const width = image.value.naturalWidth, height = image.value.naturalHeight
    const annotated = await encodeCanvas(canvas, compact ? 'image/jpeg' : 'image/png')
    checkInlineBudget([props.source.base64,annotated.base64,...refSnapshot.map(r=>r.base64)],promptSnapshot)
    if (previewOnly) return
    if (!disposed) emit('apply', { annotated: annotated.base64, annotationMimeType: annotated.mimeType, instruction: promptSnapshot, width, height, references: refSnapshot, lockMask, lockProtection: lockRequested ? studioProtection.value : undefined })
  } catch (e) { if (!disposed) error.value = e instanceof Error ? e.message : String(e) }
  finally { for (const canvas of scratch) canvas.width = canvas.height = 0; preparing.value = false }
}
function onKey(e: KeyboardEvent) { if (e.key === 'Escape') { e.stopPropagation(); if(studioOpen.value)studioOpen.value=false;else emit('close') } }
onMounted(() => { document.addEventListener('keydown',onKey,true); if (image.value?.complete) initialize() })
onBeforeUnmount(() => { disposed = true; cancelRedraw(); document.removeEventListener('keydown',onKey,true) })
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Edit Region">
      <section class="flex max-h-[95dvh] w-full max-w-3xl flex-col gap-3 overflow-y-auto rounded-xl bg-gray-900 p-3 text-white sm:p-5">
        <header class="flex items-center justify-between">
          <h2 class="text-lg font-semibold">Edit Region — Nano Banana 3</h2>
          <button type="button" class="rounded bg-gray-700 px-3 py-2" @click="emit('close')">Close</button>
        </header>
        <p class="text-sm text-gray-300">1. Mark the target area. 2. Add optional technical references. 3. Write the instruction and choose a paid edit. AI may also change unmarked areas.</p>
        <p class="text-xs text-gray-400">Edit target: {{ image?.naturalWidth || '…' }} × {{ image?.naturalHeight || '…' }} px · {{ (referenceBytes(source.base64)/1000000).toFixed(2) }} MB. The original is kept separately.</p>
        <button type="button" class="w-full rounded bg-violet-600 p-3 font-medium" :disabled="!ready||preparing||studioBusy||!!active" @click="openStudio">Open Mask Studio · free</button>
        <p v-if="studioImage" class="text-xs text-gray-400">Studio mask active. Reopen Mask Studio to refine while retaining explicit protection, or Clear to start over.</p>
        <div v-if="studioOpen" class="fixed inset-0 z-[140] overflow-y-auto bg-gray-950 p-3"><div class="mx-auto max-w-2xl"><RegionMaskRefine :source="source" :edited="source" :mask="studioMask" :protection="studioProtection" @apply="acceptStudio" @close="studioOpen=false"/></div></div>
        <div class="flex flex-wrap items-center gap-2 text-sm">
          <button v-for="name in (['brush','rectangle','eraser'] as const)" :key="name" type="button" :disabled="!!active||!!studioImage" class="rounded px-3 py-2 capitalize" :class="tool === name ? 'bg-violet-600' : 'bg-gray-700'" @click="tool = name">{{ name }}</button>
          <label class="flex items-center gap-2">Size <input v-model.number="size" type="range" min="5" max="90" class="w-24" /></label>
          <button type="button" :disabled="!strokes.length || !!active" class="rounded bg-gray-700 px-3 py-2 disabled:opacity-40" @click="undo">Undo</button>
          <button type="button" :disabled="!undone.length || !!active" class="rounded bg-gray-700 px-3 py-2 disabled:opacity-40" @click="redo">Redo</button>
          <button type="button" :disabled="!!active" class="rounded bg-gray-700 px-3 py-2 disabled:opacity-40" @click="clear">Clear</button>
        </div>
        <div class="flex shrink-0 justify-center">
          <div class="relative inline-block max-w-full">
            <img ref="image" :src="sourceUrl" alt="Image to edit" class="block max-h-[49dvh] max-w-full select-none object-contain" draggable="false" @load="initialize" @error="error = 'Unable to load image.'" />
            <canvas ref="overlay" class="absolute inset-0 h-full w-full touch-none opacity-[0.42] cursor-crosshair" aria-label="Draw selection" @pointerdown.prevent="start" @pointermove.prevent="move" @pointerup.prevent="finish" @pointercancel="cancelStroke" />
          </div>
        </div>
        <div class="rounded-lg border border-gray-700 p-3">
          <div class="mb-2 text-sm font-medium">Technical references ({{ references.length }}/12) · Image 3 onward</div>
          
          <div class="mb-2 space-y-2">
            <label class="block text-xs">Technical reference request quality
              <select v-model="referenceQuality" :disabled="preparing || readingFiles" @change="preparedSize = ''" class="mt-1 w-full rounded border border-gray-500 bg-gray-800 p-2 text-sm">
                <option value="compact4k">4K Compact · max 4096 px, JPEG 95% if opaque</option>
                <option value="original">Original · unchanged bytes</option>
                <option value="detail">Detail · max 2048 px</option>
                <option value="smart">Smart · max 1600 px</option>
              </select>
            </label>
            <button type="button" :disabled="preparing || readingFiles || urlBusy" @click="previewSizes" class="w-full rounded border border-gray-500 p-2 text-xs">Preview prepared reference sizes · free</button>
            <p v-if="preparedSize" class="text-xs text-gray-300">{{ preparedSize }}</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <div v-for="item in references" :key="item.id" class="relative">
              <div class="h-16 w-16 overflow-hidden rounded bg-gray-800"><ReferenceThumbnail :image="item" /></div>
              <span class="block text-[10px] text-gray-400">{{ (referenceBytes(item.base64)/1000000).toFixed(2) }} MB</span>
              <button type="button" class="absolute right-0 top-0 rounded bg-gray-900 px-1 text-white" aria-label="Remove reference" :disabled="preparing" @click="references = references.filter(r => r.id !== item.id); preparedSize = ''">×</button>
            </div>
          </div>
          <div v-if="references.length < 12" class="mt-2">
            <button type="button" class="w-full rounded bg-gray-700 px-3 py-2 text-sm font-medium" :aria-expanded="referencePanelOpen" :disabled="preparing || readingFiles || urlBusy" @click="referencePanelOpen = !referencePanelOpen">+ Add Reference {{ referencePanelOpen ? '▴' : '▾' }}</button>
            <div v-if="referencePanelOpen" class="mt-2 space-y-2">
              <div class="flex gap-1 text-xs">
                <button type="button" class="flex-1 rounded px-2 py-2" :class="referenceMode === 'upload' ? 'bg-violet-600' : 'bg-gray-700'" :disabled="readingFiles || urlBusy" @click="referenceMode = 'upload'">Upload</button>
                <button type="button" class="flex-1 rounded px-2 py-2" :class="referenceMode === 'library' ? 'bg-violet-600' : 'bg-gray-700'" :disabled="readingFiles || urlBusy || loadingAssets" @click="showAssets">Asset Library</button>
                <button type="button" class="flex-1 rounded px-2 py-2" :class="referenceMode === 'url' ? 'bg-violet-600' : 'bg-gray-700'" :disabled="readingFiles || urlBusy" @click="referenceMode = 'url'">URL</button>
              </div>
              <div v-if="referenceMode === 'upload'">
                <input ref="fileInput" type="file" accept="image/jpeg,image/png,image/webp" multiple class="hidden" :disabled="readingFiles" @change="addReferenceFiles" />
                <button type="button" class="w-full rounded border border-gray-500 px-3 py-3 text-sm disabled:opacity-40" :disabled="preparing || readingFiles" @click="fileInput?.click()">{{ readingFiles ? 'Reading…' : 'Choose images from device' }}</button>
              </div>
              <div v-else-if="referenceMode === 'library'" class="space-y-2">
                <input v-model="assetSearch" type="search" placeholder="Search saved assets" aria-label="Search saved assets" class="w-full rounded border border-gray-600 bg-gray-800 px-2 py-2 text-sm" />
                <p v-if="loadingAssets" class="text-xs text-gray-400">Loading library…</p>
                <p v-else-if="!filteredAssets.length && !assetError" class="text-xs text-gray-400">No matching assets.</p>
                <div v-else class="grid max-h-52 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                  <button v-for="asset in filteredAssets" :key="asset.id" type="button" class="min-w-0 rounded border border-gray-700 bg-gray-800 p-2 text-left disabled:opacity-40" :disabled="readingFiles || asset.size > 32000000" @click="addAsset(asset.id)">
                    <img :src="asset.thumbnail" :alt="asset.name" loading="lazy" class="h-16 w-full object-contain" />
                    <span class="mt-1 block truncate text-xs">{{ asset.name }}</span>
                    <span class="block truncate text-[10px] text-gray-400">{{ asset.size > 32000000 ? 'Exceeds 32 MB local limit' : asset.category }}</span>
                  </button>
                </div>
                <p v-if="assetError" role="alert" class="text-xs text-red-300">{{ assetError }}</p>
              </div>
              <ReferenceUrlImport v-else :disabled="preparing || readingFiles" @add="addReference" @busy="urlBusy = $event" />
              <p class="text-xs text-gray-400">Device and library: JPEG / PNG / WebP · max 32 MB each. URL import retains its 4 MB limit.</p>
            </div>
          </div>
        </div>
        <div class="shrink-0 space-y-2"><div class="flex items-center justify-between gap-2"><label for="region-prompt" class="font-medium text-sm">Edit prompt</label><button type="button" :disabled="preparing" class="rounded border px-3 py-2 text-xs" @click="expandPrompt=true">Expand prompt</button></div><textarea id="region-prompt" v-model="instruction" :disabled="preparing" rows="5" placeholder="Describe the change to the marked area..." class="block min-h-32 w-full resize-y rounded-lg border border-gray-600 bg-gray-800 p-3 text-base" /></div>
        <div v-if="expandPrompt" class="fixed inset-0 z-[150] flex flex-col gap-2 bg-gray-950 p-3 text-white" style="height:100dvh" role="dialog" aria-label="Expanded edit prompt" @keydown.esc.stop="expandPrompt=false"><div class="flex items-center justify-between"><h3 class="font-semibold">Edit prompt</h3><button type="button" class="rounded bg-violet-600 px-4 py-2" @click="expandPrompt=false">Done</button></div><textarea v-model="instruction" aria-label="Expanded prompt" class="min-h-0 flex-1 w-full resize-none rounded border bg-gray-900 p-3 text-base" /><span class="text-xs text-gray-400">{{instruction.length}} characters · same prompt, no request sent</span></div>
        <p v-if="error" role="alert" class="text-sm text-red-300">{{ error }}</p>
        <label class="flex items-start gap-2 text-xs text-gray-300"><input v-model="compactAnnotation" type="checkbox" :disabled="preparing" class="mt-0.5 accent-violet-600" /> Compact marked guide (JPEG 95%, same editor resolution; white background if transparent). Uncheck for PNG. Original target is unchanged; technical references use the selected request quality.</label>
        <p class="text-xs text-gray-400">Annotated Edit sends {{ references.length + 2 }} images: original (Image 1), marked guide (Image 2), then technical references. Original + technical refs: {{ ((referenceBytes(source.base64)+references.reduce((sum,item)=>sum+referenceBytes(item.base64),0))/1000000).toFixed(2) }} MB original inputs, before optimization, guide and Base64 overhead.</p>
        <p v-if="preparing" role="status" class="text-sm text-violet-200">Preparing edit locally… no request until encoding completes.</p>
        <label class="flex items-start gap-2 text-xs text-gray-300"><input v-model="pixelLock" type="checkbox" :disabled="preparing" /> Enable local Pixel Lock after successful edit (free PNG preview/export; opaque images, unchanged composition).</label>
        <button type="button" :disabled="!canApply" class="rounded border border-gray-500 px-3 py-2 text-xs disabled:opacity-40" @click="apply('annotated', true)">Preview full annotated request size · free</button>
        <p v-if="preparedSize" class="text-xs text-gray-300">{{ preparedSize }}</p>
        <button type="button" :disabled="!canApply" class="rounded-lg bg-violet-600 px-4 py-3 font-semibold disabled:opacity-40" @click="apply('annotated')">Apply Annotated Edit (1 paid request)</button>
        <button type="button" :disabled="!canApply || references.length > 0" class="rounded-lg border border-violet-400 px-4 py-3 font-semibold text-violet-200 disabled:opacity-40" @click="apply('native')">Native Hard Mask (experimental · 1 paid request)</button>
        <p class="text-xs text-gray-400">Native mask uses matching opaque PNGs at the editor resolution (each side 512–2048 px), no extra references. Transparency is flattened on white. API support and unchanged outside pixels are not guaranteed. No fallback request.</p>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import type { InputImage } from '../types'
import { cleanAlpha, alphaBounds } from '../localImageLayers'
import LocalFullscreenPreview from './LocalFullscreenPreview.vue'
import AssetLibraryPanel from './AssetLibraryPanel.vue'
import LocalMaskEditor from './LocalMaskEditor.vue'
import type { MaskPlacement } from '../maskPlacement'
import { maskCanvas, exportEditMask, type MaskStroke } from '../localMasks'
import { readLastProject, saveLastProject, exportProject, importProject, downloadWorkspaceFile, type WorkspaceProject } from '../workspaceProject'

const props = defineProps<{ source?: { base64: string; mimeType: string } | null; references: InputImage[]; canAddReference: boolean; openLibrary?: boolean; sourceRole?: 'base' | 'layer' }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'addReference', base64: string, mimeType: string): void }>()
const base = shallowRef<HTMLImageElement | null>(null)
const originalLayer = shallowRef<HTMLImageElement | null>(null)
const layer = shallowRef<HTMLCanvasElement | null>(null)
const preview = ref<HTMLCanvasElement | null>(null)
const stage = ref<HTMLDivElement | null>(null)
const zoom = ref(100)
const showHandles = ref(true)
const libraryOpen = ref(Boolean(props.openLibrary))
const librarySection = ref<HTMLElement | null>(null)
async function toggleLibrary() {
  libraryOpen.value = !libraryOpen.value
  if (libraryOpen.value) { await nextTick(); librarySection.value?.scrollIntoView({block:'nearest'}) }
}
async function useLibraryAsset(kind: 'base' | 'layer', blob: Blob) {
  const url = URL.createObjectURL(blob)
  try { await load(kind,url) } finally { URL.revokeObjectURL(url) }
}
function getLibraryLayer(): Promise<Blob> {
  if (!layer.value || busy.value) return Promise.reject(new Error('No available layer'))
  return canvasBlob(layer.value)
}
const fullscreenOpen = ref(false)
const maskEditor = ref<'overlay'|'base'|null>(null)
const sourceCrop=shallowRef({x:0,y:0,width:1,height:1})
const maskPlacement=computed<MaskPlacement|undefined>(()=>base.value&&layer.value?{x:x.value/100,y:y.value/100,width:width.value/100,height:overlayHeight.value/100,rotation:rotation.value,opacity:opacity.value/100,crop:sourceCrop.value}:undefined)
const overlayMask = shallowRef<MaskStroke[]>([]), baseMask = shallowRef<MaskStroke[]>([])
function changeMask(strokes:MaskStroke[]) {
  if(maskEditor.value==='overlay')overlayMask.value=strokes
  else if(maskEditor.value==='base')baseMask.value=strokes
  scheduleSave()
}
function closeMaskEditor() {
  if(maskEditor.value==='overlay')rebuildLayer()
  maskEditor.value=null
  void persist()
}
async function downloadMask() {
  if(!base.value || !baseMask.value.length || busy.value)return
  busy.value=true
  let c:HTMLCanvasElement|undefined
  try {c=exportEditMask(base.value.naturalWidth,base.value.naturalHeight,baseMask.value);downloadWorkspaceFile(await canvasBlob(c),'banacanvas-edit-mask-'+Date.now()+'.png')}
  catch(e){fail(e)}finally{if(c)c.width=c.height=0;busy.value=false}
}
const fullscreenButton = ref<HTMLButtonElement | null>(null)
async function closeFullscreen() {
  fullscreenOpen.value = false
  await nextTick()
  fullscreenButton.value?.focus({ preventScroll: true })
}
const previewAspect = computed(() => base.value ? base.value.naturalWidth / base.value.naturalHeight : layer.value ? layer.value.width / layer.value.height : 1)
const overlayHeight = computed(() => layer.value ? width.value * previewAspect.value * layer.value.height / layer.value.width * heightStretch.value : 0)
type GestureMode = 'move' | 'scale' | 'rotate' | 'left' | 'right' | 'top' | 'bottom'
const activeGesture = shallowRef<{ id: number; mode: GestureMode; startX: number; startY: number; x: number; y: number; width: number; heightStretch: number; overlayHeight: number; rotation: number; cx: number; cy: number; distance: number; angle: number; stageWidth: number; stageHeight: number } | null>(null)
const cutoff = ref(8)
const crop = ref(false)
const x = ref(50), y = ref(50), width = ref(70), heightStretch = ref(1), rotation = ref(0), opacity = ref(100)
const baseChoice = ref(''), layerChoice = ref('')
const error = ref('')
const removed = ref(0)
const busy = ref(false)
let disposed = false
let baseTicket = 0, layerTicket = 0
let baseBlob:Blob|null = null, overlayBlob:Blob|null = null
const pendingProject = shallowRef<WorkspaceProject|null>(null)
const workspaceReady = ref(false), workspaceBusy = ref(true), workspaceStatus = ref('Checking local workspace…')
const workspaceError = ref('')
let saveTimer: ReturnType<typeof setTimeout> | undefined
let saveQueue:Promise<void> = Promise.resolve()
let revision=0, savedRevision=-1
function snapshot():WorkspaceProject|null {
  if (!baseBlob && !overlayBlob) return null
  return {version:1,savedAt:Date.now(),base:baseBlob,overlay:overlayBlob,overlayMask:overlayMask.value,baseMask:baseMask.value,settings:{x:x.value,y:y.value,width:width.value,heightStretch:heightStretch.value,rotation:rotation.value,opacity:opacity.value,cutoff:cutoff.value,crop:crop.value}}
}
function persist():Promise<void> {
  clearTimeout(saveTimer)
  if(!workspaceReady.value) return saveQueue
  const p=snapshot(), rev=revision
  if(!p || rev===savedRevision) return saveQueue
  workspaceStatus.value='Saving…'
  saveQueue=saveQueue.catch(()=>{}).then(async()=>{
    if(rev===savedRevision) return
    try {await saveLastProject(p);savedRevision=rev;workspaceError.value='';if(revision===rev) workspaceStatus.value='Autosaved locally'}
    catch(e){workspaceError.value='Autosave failed: '+(e instanceof Error?e.message:String(e));workspaceStatus.value='Not saved'}
  })
  return saveQueue
}
function scheduleSave() {
  if(!workspaceReady.value || disposed) return
  revision++
  clearTimeout(saveTimer)
  workspaceStatus.value='Unsaved changes'
  saveTimer=setTimeout(()=>{void persist()},500)
}
async function decodeBlob(blob:Blob|null):Promise<HTMLImageElement|null> {
  if(!blob) return null
  const url=URL.createObjectURL(blob)
  try{return await decode(url)}finally{URL.revokeObjectURL(url)}
}
async function restoreProject(p:WorkspaceProject) {
  workspaceBusy.value=true;workspaceError.value=''
  try {
    const [b,l]=await Promise.all([decodeBlob(p.base),decodeBlob(p.overlay)])
    if(disposed)return
    clearTimeout(saveTimer)
    ++baseTicket;++layerTicket
    workspaceReady.value=false
    base.value=b;originalLayer.value=l;baseBlob=p.base;overlayBlob=p.overlay
    if(layer.value)layer.value.width=layer.value.height=0
    layer.value=null
    overlayMask.value=p.overlayMask??[];baseMask.value=p.baseMask??[]
    const t=p.settings
    x.value=t.x;y.value=t.y;width.value=t.width;heightStretch.value=t.heightStretch;rotation.value=t.rotation;opacity.value=t.opacity;cutoff.value=t.cutoff;crop.value=t.crop
    if(l)rebuildLayer()
    baseChoice.value='';layerChoice.value='';zoom.value=100
    await nextTick()
    render()
    pendingProject.value=null
    workspaceReady.value=true
    scheduleSave()
    await persist()
  } catch(e){workspaceError.value=e instanceof Error?e.message:String(e)}
  finally{workspaceBusy.value=false}
}
async function startNewProject() {
  if(workspaceBusy.value)return
  if(workspaceReady.value && snapshot() && !window.confirm('Start a new composition? Download your current project first if you want to keep it.'))return
  workspaceBusy.value=true
  await persist()
  workspaceReady.value=false
  clearTimeout(saveTimer)
  ++baseTicket;++layerTicket
  base.value=null;originalLayer.value=null;baseBlob=null;overlayBlob=null
  if(layer.value)layer.value.width=layer.value.height=0
  layer.value=null;removed.value=0;overlayMask.value=[];baseMask.value=[]
  reset();cutoff.value=8;crop.value=false;zoom.value=100;baseChoice.value='';layerChoice.value=''
  await nextTick()
  render()
  pendingProject.value=null;workspaceReady.value=true;workspaceBusy.value=false;workspaceStatus.value='New project · add images'
  if(props.source)await load(props.sourceRole === 'base' ? 'base' : 'layer',`data:${props.source.mimeType};base64,${props.source.base64}`)
}
async function downloadProject() {
  const p=snapshot()
  if(!p || workspaceBusy.value)return
  workspaceBusy.value=true;workspaceError.value=''
  try{downloadWorkspaceFile(await exportProject(p),'banacanvas-project-'+Date.now()+'.bcproject.zip')}
  catch(e){workspaceError.value=e instanceof Error?e.message:String(e)}
  finally{workspaceBusy.value=false}
}
async function openProjectFile(event:Event) {
  const input=event.target as HTMLInputElement, file=input.files?.[0];input.value=''
  if(!file || workspaceBusy.value)return
  if(workspaceReady.value && snapshot() && !window.confirm('Replace the current workspace with this project?'))return
  workspaceBusy.value=true;workspaceError.value=''
  try{await persist();await restoreProject(await importProject(file))}
  catch(e){workspaceError.value=e instanceof Error?e.message:String(e)}
  finally{workspaceBusy.value=false}
}
async function closeEditor() {
  await persist()
  emit('close')
}
function saveOnHide(){if(document.visibilityState==='hidden')void persist()}

const dims = computed(() => base.value ? base.value.naturalWidth + ' × ' + base.value.naturalHeight : 'No base image')
const layerDims = computed(() => layer.value ? layer.value.width + ' × ' + layer.value.height : 'No layer')
function fail(e: unknown) { error.value = e instanceof Error ? e.message : String(e) }
function decode(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth * img.naturalHeight > 32_000_000) reject(new Error('Image exceeds the 32 MP local editing limit.'))
      else resolve(img)
    }
    img.onerror = () => reject(new Error('Cannot decode image.'))
    img.src = url
  })
}
async function load(kind: 'base' | 'layer', url: string) {
  const ticket = kind === 'base' ? ++baseTicket : ++layerTicket
  error.value = ''
  try {
    const [img,blob] = await Promise.all([decode(url),fetch(url).then(r=>r.blob())])
    if (disposed || ticket !== (kind === 'base' ? baseTicket : layerTicket)) return
    if(blob.size>40*1024*1024)throw new Error('Image exceeds 40 MB workspace limit')
    if (kind === 'base') {base.value = img;baseBlob=blob;baseMask.value=[]}
    else { originalLayer.value = img;overlayBlob=blob;overlayMask.value=[]; rebuildLayer() }
    scheduleSave()
    await nextTick()
    render()
  } catch (e) { if (!disposed) fail(e) }
}
async function chooseFile(kind: 'base' | 'layer', event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const url = URL.createObjectURL(file)
  try { await load(kind, url) } finally { URL.revokeObjectURL(url) }
}
function chooseReference(kind: 'base' | 'layer', id: string) {
  const image = props.references.find(r => r.id === id)
  if (image) void load(kind, `data:${image.mimeType};base64,${image.base64}`)
}
function rebuildLayer() {
  const img = originalLayer.value
  if (!img) return
  try {
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const ctx = c.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('Canvas unavailable.')
    ctx.drawImage(img, 0, 0)
    const pixels = ctx.getImageData(0, 0, c.width, c.height)
    removed.value = cleanAlpha(pixels.data, cutoff.value)
    ctx.putImageData(pixels, 0, 0)
    const bounds = crop.value ? alphaBounds(pixels.data, c.width, c.height) : null
    sourceCrop.value=bounds?{x:bounds.x/c.width,y:bounds.y/c.height,width:bounds.width/c.width,height:bounds.height/c.height}:{x:0,y:0,width:1,height:1}
    // Keep crop bounds fixed to the cleaned source, so brush edits cannot shift placement.
    if(overlayMask.value.length){
      const mask=maskCanvas(c.width,c.height,overlayMask.value)
      ctx.globalCompositeOperation='destination-out';ctx.drawImage(mask,0,0);ctx.globalCompositeOperation='source-over'
      mask.width=mask.height=0
    }
    let output = c
    if (bounds) {
      output = document.createElement('canvas')
      output.width = bounds.width; output.height = bounds.height
      const trimmed = output.getContext('2d')
      if (!trimmed) throw new Error('Canvas unavailable.')
      trimmed.drawImage(c, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height)
      c.width = c.height = 0
    }
    if (layer.value) layer.value.width = layer.value.height = 0
    layer.value = output
    render()
  } catch (e) { fail(e) }
}
function draw(c: HTMLCanvasElement, maxSize?: number, includeLayer = true) {
  const b = base.value, l = layer.value
  const w = b?.naturalWidth ?? l?.width ?? 1, h = b?.naturalHeight ?? l?.height ?? 1
  const scale = maxSize ? Math.min(1, maxSize / Math.max(w, h)) : 1
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale))
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable.')
  ctx.imageSmoothingQuality = 'high'
  if (b) ctx.drawImage(b, 0, 0, c.width, c.height)
  if (l && includeLayer) {
    if (!b) { ctx.drawImage(l, 0, 0, c.width, c.height); return }
    const dw = c.width * width.value / 100, dh = dw * l.height / l.width * heightStretch.value
    ctx.save()
    ctx.translate(c.width * x.value / 100, c.height * y.value / 100)
    ctx.rotate(rotation.value * Math.PI / 180)
    ctx.globalAlpha = opacity.value / 100
    ctx.drawImage(l, -dw / 2, -dh / 2, dw, dh)
    ctx.restore()
  }
}
function drawFullscreen(c: HTMLCanvasElement, before: boolean) { draw(c, undefined, !before) }
function render() {
  if (!preview.value) return
  try { draw(preview.value, 1200) } catch (e) { fail(e) }
}
function clamp(value: number, min: number, max: number) { return Math.min(max, Math.max(min, value)) }
function beginGesture(event: PointerEvent, mode: GestureMode) {
  if (busy.value || maskEditor.value || !base.value || !layer.value || !stage.value || activeGesture.value || event.button !== 0) return
  const rect = stage.value.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const cx = rect.left + rect.width * x.value / 100
  const cy = rect.top + rect.height * y.value / 100
  const dx = event.clientX - cx, dy = event.clientY - cy
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  activeGesture.value = { id: event.pointerId, mode, startX: event.clientX, startY: event.clientY, x: x.value, y: y.value,
    width: width.value, heightStretch: heightStretch.value, overlayHeight: overlayHeight.value, rotation: rotation.value, cx, cy, distance: Math.max(1, Math.hypot(dx,dy)), angle: Math.atan2(dy,dx),
    stageWidth: rect.width, stageHeight: rect.height }
}
function moveGesture(event: PointerEvent) {
  const g = activeGesture.value
  if (!g || event.pointerId !== g.id) return
  if (g.mode === 'move') {
    x.value = clamp(g.x + (event.clientX-g.startX)/g.stageWidth*100, -50, 150)
    y.value = clamp(g.y + (event.clientY-g.startY)/g.stageHeight*100, -50, 150)
  } else if (g.mode === 'scale') {
    width.value = clamp(g.width * Math.hypot(event.clientX-g.cx,event.clientY-g.cy)/g.distance, 1, 200)
  } else if (g.mode === 'rotate') {
    const delta = (Math.atan2(event.clientY-g.cy,event.clientX-g.cx)-g.angle)*180/Math.PI
    rotation.value = ((g.rotation+delta+540)%360)-180
  } else {
    // Resize along the rotated object's own axes. Keep the opposite edge fixed.
    const a = g.rotation * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a)
    const dx = event.clientX-g.startX, dy = event.clientY-g.startY
    const horizontal = g.mode === 'left' || g.mode === 'right'
    const sign = g.mode === 'left' || g.mode === 'top' ? -1 : 1
    const initialW = g.stageWidth*g.width/100, initialH = g.stageHeight*g.overlayHeight/100
    if (initialW <= 0 || initialH <= 0) return
    const projected = horizontal ? dx*cos+dy*sin : -dx*sin+dy*cos
    let delta: number
    if (horizontal) {
      const nextW = clamp(initialW+sign*projected, Math.max(g.stageWidth/100,initialW*g.heightStretch/5), Math.min(g.stageWidth*2,initialW*g.heightStretch/0.15))
      width.value = nextW/g.stageWidth*100
      heightStretch.value = g.heightStretch*initialW/nextW
      delta = nextW-initialW
    } else {
      const nextH = clamp(initialH+sign*projected, initialH*0.15/g.heightStretch, initialH*5/g.heightStretch)
      heightStretch.value = g.heightStretch*nextH/initialH
      delta = nextH-initialH
    }
    const shift = sign*delta/2
    x.value = clamp(g.x + shift*(horizontal ? cos : -sin)/g.stageWidth*100,-50,150)
    y.value = clamp(g.y + shift*(horizontal ? sin : cos)/g.stageHeight*100,-50,150)
  }
}
function finishGesture(event: PointerEvent) {
  if (activeGesture.value?.id === event.pointerId) activeGesture.value = null
}
function reset() { x.value = 50; y.value = 50; width.value = 70; heightStretch.value = 1; rotation.value = 0; opacity.value = 100 }
function canvasBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error('PNG export failed.')), 'image/png'))
}
async function exportImage(kind: 'layer' | 'composite', asReference = false) {
  if (busy.value || !layer.value) return
  busy.value = true; error.value = ''
  let output: HTMLCanvasElement | undefined
  try {
    if (kind === 'layer') output = layer.value
    else { output = document.createElement('canvas'); draw(output) }
    const blob = await canvasBlob(output)
    if (asReference) {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(new Error('PNG read failed.'))
        reader.readAsDataURL(blob)
      })
      if (!disposed) emit('addReference', data.slice(data.indexOf(',') + 1), 'image/png')
    } else {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url
      a.download = 'banacanvas-' + kind + '-' + Date.now() + '.png'
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
    }
  } catch (e) { fail(e) }
  finally {
    if (output && kind === 'composite') output.width = output.height = 0
    busy.value = false
  }
}
watch([cutoff, crop],()=>{rebuildLayer();scheduleSave()})
watch([x, y, width, heightStretch, rotation, opacity],()=>{render();scheduleSave()})
onMounted(async () => {
  document.addEventListener('visibilitychange',saveOnHide)
  try {
    const p=await readLastProject()
    if(disposed)return
    pendingProject.value=p
    workspaceBusy.value=false
    if(p)workspaceStatus.value='Previous project available'
    else await startNewProject()
  }catch(e){
    if(disposed)return
    workspaceBusy.value=false
    workspaceError.value='Cannot read workspace: '+(e instanceof Error?e.message:String(e))
    await startNewProject()
  }
})
onBeforeUnmount(() => {
  void persist()
  disposed = true
  clearTimeout(saveTimer)
  document.removeEventListener('visibilitychange',saveOnHide)
  if (layer.value) layer.value.width = layer.value.height = 0
})
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[70] overflow-y-auto overflow-x-hidden bg-gray-950/90 p-2 sm:p-6" role="dialog" aria-modal="true" aria-label="Local Layer Editor" @keydown.esc="maskEditor ? closeMaskEditor() : fullscreenOpen ? closeFullscreen() : closeEditor()">
      <div class="mx-auto w-full min-w-0 max-w-5xl rounded-xl bg-white p-3 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:p-5">
        <header class="mb-3 flex items-center justify-between gap-2">
          <div><h2 class="font-semibold">Local Layer Editor · experimental</h2><p class="text-xs text-gray-500">Browser only · no API requests · originals unchanged</p></div>
          <button type="button" class="rounded border px-3 py-2" @click="closeEditor">Close</button>
        </header>
        <section class="mb-3 space-y-2 rounded-lg border border-violet-400/60 p-2" aria-label="Workspace project">
          <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="text-sm font-semibold">Workspace · project</h3><span class="text-xs text-gray-500" role="status">{{ workspaceStatus }}</span></div>
          <div v-if="pendingProject && !workspaceReady" class="space-y-2">
            <p class="text-sm">Previous composition saved {{ new Date(pendingProject.savedAt).toLocaleString() }}. Resume or start a new one.<span v-if="sourceRole === 'base'"> Choose New project to use the selected reference as the base.</span></p>
            <button type="button" :disabled="workspaceBusy" class="rounded bg-violet-600 px-3 py-2 text-sm text-white disabled:opacity-40" @click="restoreProject(pendingProject)">Restore last project</button>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" :disabled="workspaceBusy" class="rounded border px-3 py-2 text-sm disabled:opacity-40" @click="startNewProject">New project</button>
            <button type="button" :disabled="workspaceBusy || !workspaceReady || (!base && !layer)" class="rounded border px-3 py-2 text-sm disabled:opacity-40" @click="downloadProject">Download project</button>
            <label class="cursor-pointer rounded border px-3 py-2 text-sm">Open project<input type="file" accept=".zip,.bcproject,application/zip" class="sr-only" :disabled="workspaceBusy" @change="openProjectFile" /></label>
          </div>
          <p v-if="workspaceError" role="alert" class="text-xs text-red-500">{{ workspaceError }}</p>
          <p class="text-xs text-gray-500">Autosave is local to this browser and site address. Download project ZIP to move between versions or devices.</p>
        </section>
        <div v-show="workspaceReady" :inert="workspaceBusy">
        <div ref="librarySection" class="mb-3">
          <button type="button" class="w-full rounded-lg border border-violet-500 px-3 py-2 text-sm font-medium text-violet-600 dark:text-violet-300" :aria-expanded="libraryOpen" @click="toggleLibrary">{{ libraryOpen ? 'Hide Asset Library' : 'Open Asset Library' }}</button>
          <AssetLibraryPanel v-if="libraryOpen" class="mt-2" :can-save-layer="Boolean(layer) && !busy" :get-layer="getLibraryLayer" :can-add-reference="canAddReference" @use="useLibraryAsset" @reference="(data,mime) => emit('addReference',data,mime)" />
        </div>
        <div class="grid min-w-0 gap-3 lg:grid-cols-2">
          <div class="order-2 min-w-0 space-y-3 lg:order-1">
            <label class="block text-sm">Base photo <input type="file" accept="image/*" class="mt-1 block w-full text-xs" @change="chooseFile('base', $event)" /></label>
            <select v-if="references.length" v-model="baseChoice" class="w-full rounded border bg-transparent p-2 text-sm" @change="chooseReference('base', baseChoice)">
              <option value="">Or choose base from references</option><option v-for="(r,i) in references" :key="r.id" :value="r.id">Reference {{ i+1 }}</option>
            </select>
            <label class="block text-sm">Overlay PNG <input type="file" accept="image/png,image/webp" class="mt-1 block w-full text-xs" @change="chooseFile('layer', $event)" /></label>
            <select v-if="references.length" v-model="layerChoice" class="w-full rounded border bg-transparent p-2 text-sm" @change="chooseReference('layer', layerChoice)">
              <option value="">Or choose overlay from references</option><option v-for="(r,i) in references" :key="r.id" :value="r.id">Reference {{ i+1 }}</option>
            </select>
            <p class="text-xs text-gray-500">Base: {{ dims }} · Layer: {{ layerDims }}</p>
            <label class="block text-sm">Alpha cleanup threshold: {{ cutoff }}<input v-model.number="cutoff" type="range" min="0" max="64" class="block w-full accent-violet-600" :disabled="!layer || busy" /></label>
            <p class="text-xs text-gray-500">{{ removed.toLocaleString() }} low-alpha pixels removed. 0 = no cleanup.</p>
            <label class="flex items-center gap-2 text-sm"><input v-model="crop" type="checkbox" :disabled="!layer || busy" /> Trim transparent border (changes alignment)</label>
            <details class="space-y-2 rounded border border-gray-300 p-2 dark:border-gray-700" v-if="base && layer">
              <summary class="cursor-pointer text-sm font-medium">Advanced · precise transform</summary>
              <label class="block text-sm">X position: {{ x.toFixed(1) }}%<input v-model.number="x" type="range" min="-50" max="150" step="0.1" class="block w-full accent-violet-600" /></label>
              <label class="block text-sm">Y position: {{ y.toFixed(1) }}%<input v-model.number="y" type="range" min="-50" max="150" step="0.1" class="block w-full accent-violet-600" /></label>
              <label class="block text-sm">Layer width: {{ width.toFixed(1) }}%<input v-model.number="width" type="range" min="1" max="200" step="0.1" class="block w-full accent-violet-600" /></label>
              <label class="block text-sm">Height stretch: {{ (heightStretch*100).toFixed(0) }}%<input v-model.number="heightStretch" type="range" min="0.15" max="5" step="0.01" class="block w-full accent-violet-600" /></label>
              <button type="button" class="rounded border px-3 py-2 text-sm" @click="heightStretch = 1">Restore proportions</button>
              <label class="block text-sm">Rotation: {{ rotation.toFixed(1) }}°<input v-model.number="rotation" type="range" min="-180" max="180" step="0.5" class="block w-full accent-violet-600" /></label>
              <label class="block text-sm">Opacity: {{ opacity }}%<input v-model.number="opacity" type="range" min="0" max="100" class="block w-full accent-violet-600" /></label>
              <button type="button" class="rounded border px-3 py-2 text-sm" @click="reset">Reset placement</button>
            </details>
          </div>
          <div class="order-1 min-w-0 space-y-3 lg:order-2">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <button type="button" class="rounded border px-2 py-1" @click="zoom = 100">Fit</button>
              <button type="button" class="rounded border px-2 py-1" @click="zoom = Math.max(100, zoom-25)">−</button>
              <span>{{ zoom }}%</span>
              <button type="button" class="rounded border px-2 py-1" @click="zoom = Math.min(400, zoom+25)">+</button>
              <label class="flex items-center gap-1"><input v-model="showHandles" type="checkbox" /> Object move</label>
              <button ref="fullscreenButton" type="button" :disabled="(!base && !layer) || busy" class="rounded bg-violet-600 px-3 py-2 text-white disabled:opacity-40" @click="fullscreenOpen = true">⛶ Preview Fullscreen</button>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" :disabled="!originalLayer || busy" class="rounded border border-violet-500 px-3 py-2 text-sm disabled:opacity-40" @click="maskEditor='overlay'">Retouch overlay{{ overlayMask.length ? ' · '+overlayMask.length : '' }}</button>
              <button type="button" :disabled="!base || busy" class="rounded border border-violet-500 px-3 py-2 text-sm disabled:opacity-40" @click="maskEditor='base'">Mark old equipment{{ baseMask.length ? ' · '+baseMask.length : '' }}</button>
              <button v-if="baseMask.length" type="button" :disabled="!base || busy" class="rounded bg-violet-600 px-3 py-2 text-sm text-white disabled:opacity-40" @click="downloadMask">Download AI mask PNG</button>
            </div>
            <p v-if="baseMask.length" class="text-xs text-gray-500">AI mask: white = edit, black = protect. Mask matches base/composite resolution. No AI request is made here.</p>
            <p v-if="base && layer" class="text-xs text-gray-500">Drag inside to move. Corners scale proportionally; square side handles stretch width or height. Top circle rotates. Advanced controls are below.</p>
            <div class="relative w-full overflow-auto rounded border" style="max-height:70vh;overscroll-behavior:contain">
              <div class="mx-auto" :style="{width: zoom+'%', maxWidth: zoom===100 ? 'min(100%, '+(65*previewAspect)+'vh)' : 'none'}">
                <div ref="stage" class="relative w-full select-none" :style="{aspectRatio:String(previewAspect),backgroundColor:'#e5e7eb',backgroundImage:'conic-gradient(#bfc3ca 25%,#e5e7eb 0 50%,#bfc3ca 0 75%,#e5e7eb 0)',backgroundSize:'20px 20px'}"
                  @pointermove="moveGesture" @pointerup="finishGesture" @pointercancel="finishGesture" @lostpointercapture="finishGesture">
                  <canvas ref="preview" class="absolute inset-0 block h-full w-full" />
                  <div v-if="base && layer && showHandles" class="absolute border-2 border-violet-400" :style="{left:x+'%',top:y+'%',width:width+'%',height:overlayHeight+'%',transform:'translate(-50%, -50%) rotate('+rotation+'deg)',touchAction:'none'}">
                    <button type="button" aria-label="Move overlay" class="absolute inset-0 cursor-move bg-transparent" style="touch-action:none" @pointerdown.stop.prevent="beginGesture($event,'move')" />
                    <button v-for="corner in ['tl','tr','bl','br']" :key="corner" type="button" :aria-label="'Resize overlay '+corner" class="absolute z-10 h-7 w-7 rounded-full cursor-nwse-resize" :style="{left:corner.endsWith('l')?'0%':'100%',top:corner.startsWith('t')?'0%':'100%',transform:'translate(-50%,-50%)',touchAction:'none'}" @pointerdown.stop.prevent="beginGesture($event,'scale')">
                      <span class="mx-auto block h-3.5 w-3.5 rounded-full border-2 border-violet-600 bg-white shadow" />
                    </button>
                    <button v-for="side in (['left','right','top','bottom'] as const)" :key="side" type="button" :aria-label="'Stretch '+side" class="absolute z-10 flex h-7 w-7 items-center justify-center" :class="side==='left'||side==='right'?'cursor-ew-resize':'cursor-ns-resize'" :style="{left:side==='left'?'0%':side==='right'?'100%':'50%',top:side==='top'?'0%':side==='bottom'?'100%':'50%',transform:'translate(-50%,-50%)',touchAction:'none'}" @pointerdown.stop.prevent="beginGesture($event,side)">
                      <span class="block h-3 w-3 rounded-sm border-2 border-violet-600 bg-white shadow" />
                    </button>
                    <div class="pointer-events-none absolute left-1/2 h-6 w-px -translate-x-1/2 bg-violet-400" style="bottom:100%" />
                    <button type="button" aria-label="Rotate overlay" class="absolute left-1/2 z-10 h-8 w-8 -translate-x-1/2 rounded-full cursor-grab" style="bottom:calc(100% + 8px);touch-action:none" @pointerdown.stop.prevent="beginGesture($event,'rotate')">
                      <span class="mx-auto flex h-5 w-5 items-center justify-center rounded-full border-2 border-violet-600 bg-white text-xs text-violet-700 shadow">↻</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <p v-if="error" role="alert" class="text-sm text-red-500">{{ error }}</p>
            <div class="flex flex-wrap gap-2">
              <button type="button" :disabled="!layer || busy" class="rounded border border-violet-500 px-3 py-2 text-sm disabled:opacity-40" @click="libraryOpen = true; nextTick(() => librarySection?.scrollIntoView({block:'start'}))">Save to Asset Library</button>
              <button type="button" :disabled="!layer || busy" class="rounded bg-violet-600 px-3 py-2 text-sm text-white disabled:opacity-40" @click="exportImage('layer')">Download cleaned layer PNG</button>
              <button type="button" :disabled="!base || !layer || busy" class="rounded bg-violet-600 px-3 py-2 text-sm text-white disabled:opacity-40" @click="exportImage('composite')">Download composite PNG</button>
              <button type="button" :disabled="!base || !layer || busy || !canAddReference" class="rounded border px-3 py-2 text-sm disabled:opacity-40" @click="exportImage('composite', true)">Add composite to references</button>
            </div>
            <p class="text-xs text-gray-500">Export uses full image resolution. Preview is scaled. Canvas placement does not invent missing parts; the base photo remains underneath.</p>
          </div>
        </div>
        </div>
      </div>
    </div>
    <LocalMaskEditor v-if="maskEditor==='overlay' && originalLayer" :image="originalLayer" kind="overlay" :strokes="overlayMask" :context-base="base" :placement="maskPlacement" :cutoff="cutoff" @change="changeMask" @close="closeMaskEditor" />
    <LocalMaskEditor v-else-if="maskEditor==='base' && base" :image="base" kind="base" :strokes="baseMask" :context-base="base" :context-layer="layer" :placement="maskPlacement" @change="changeMask" @close="closeMaskEditor" />
    <LocalFullscreenPreview v-if="fullscreenOpen" :aspect="previewAspect" :can-compare="Boolean(base && layer)" :draw="drawFullscreen" @close="closeFullscreen" />
  </Teleport>
</template>

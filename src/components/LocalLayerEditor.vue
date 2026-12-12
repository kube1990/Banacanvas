<script setup lang="ts">
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import type { InputImage } from '../types'
import { cleanAlpha, alphaBounds } from '../localImageLayers'
import LocalFullscreenPreview from './LocalFullscreenPreview.vue'
import AssetLibraryPanel from './AssetLibraryPanel.vue'

const props = defineProps<{ source?: { base64: string; mimeType: string } | null; references: InputImage[]; canAddReference: boolean; openLibrary?: boolean }>()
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
    const img = await decode(url)
    if (disposed || ticket !== (kind === 'base' ? baseTicket : layerTicket)) return
    if (kind === 'base') base.value = img
    else { originalLayer.value = img; rebuildLayer() }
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
  if (busy.value || !base.value || !layer.value || !stage.value || activeGesture.value || event.button !== 0) return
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
watch([cutoff, crop], rebuildLayer)
watch([x, y, width, heightStretch, rotation, opacity], render)
onMounted(() => {
  if (props.source) void load('layer', `data:${props.source.mimeType};base64,${props.source.base64}`)
})
onBeforeUnmount(() => { disposed = true; if (layer.value) layer.value.width = layer.value.height = 0 })
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[70] overflow-y-auto overflow-x-hidden bg-gray-950/90 p-2 sm:p-6" role="dialog" aria-modal="true" aria-label="Local Layer Editor" @keydown.esc="fullscreenOpen ? closeFullscreen() : emit('close')">
      <div class="mx-auto w-full min-w-0 max-w-5xl rounded-xl bg-white p-3 text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:p-5">
        <header class="mb-3 flex items-center justify-between gap-2">
          <div><h2 class="font-semibold">Local Layer Editor · experimental</h2><p class="text-xs text-gray-500">Browser only · no API requests · originals unchanged</p></div>
          <button type="button" class="rounded border px-3 py-2" @click="emit('close')">Close</button>
        </header>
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
    <LocalFullscreenPreview v-if="fullscreenOpen" :aspect="previewAspect" :can-compare="Boolean(base && layer)" :draw="drawFullscreen" @close="closeFullscreen" />
  </Teleport>
</template>

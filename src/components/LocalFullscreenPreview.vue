<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { fitPreview, clampPreviewPan, anchoredPreviewPan, type PreviewPoint } from '../localPreview'

const props = defineProps<{ aspect: number; canCompare: boolean; draw: (canvas: HTMLCanvasElement, before: boolean) => void }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const viewport = ref<HTMLDivElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const closeButton = ref<HTMLButtonElement | null>(null)
const before = ref(false)
const zoom = ref(1)
const pan = ref<PreviewPoint>({ x: 0, y: 0 })
const size = ref({ width: 0, height: 0 })
const visibleViewport = ref<{width:number;height:number;top:number;left:number} | null>(null)
function syncVisibleViewport() {
  const v = window.visualViewport
  visibleViewport.value = v ? {width:v.width,height:v.height,top:v.offsetTop,left:v.offsetLeft} : null
}
const fullscreenStyle = computed(() => {
  const v = visibleViewport.value
  return v ? {top:v.top+'px',left:v.left+'px',width:v.width+'px',height:v.height+'px',right:'auto',bottom:'auto'} : {height:'100dvh'}
})
const fit = computed(() => fitPreview(size.value, props.aspect))
const error = ref('')
const pointers = new Map<number, PreviewPoint>()
let observer: ResizeObserver | undefined
let gesture: { center: PreviewPoint; distance: number; zoom: number; pan: PreviewPoint } | null = null

function measure() {
  const el = viewport.value
  if (!el) return
  size.value = { width: el.clientWidth, height: el.clientHeight }
  pan.value = clampPreviewPan(pan.value, size.value, fit.value, zoom.value)
  // A resize invalidates the gesture baseline.
  resetGesture()
}
function render() {
  if (!canvas.value) return
  try { props.draw(canvas.value, before.value); error.value = '' }
  catch (e) { error.value = e instanceof Error ? e.message : String(e) }
}
function clampZoom(value: number) { return Math.max(1, Math.min(8, value)) }
function setView(value: number, position: PreviewPoint) {
  zoom.value = clampZoom(value)
  pan.value = clampPreviewPan(position, size.value, fit.value, zoom.value)
}
function fitView() { setView(1, { x: 0, y: 0 }) }
function localPoint(event: PointerEvent): PreviewPoint {
  const r = viewport.value!.getBoundingClientRect()
  return { x: event.clientX-r.left-r.width/2, y: event.clientY-r.top-r.height/2 }
}
function sample() {
  const p = Array.from(pointers.values())
  const a = p[0], b = p[1]
  if (!a) return null
  return b
    ? { center: { x: (a.x+b.x)/2, y: (a.y+b.y)/2 }, distance: Math.max(1, Math.hypot(a.x-b.x,a.y-b.y)) }
    : { center: a, distance: 0 }
}
function resetGesture() {
  const s = sample()
  gesture = s ? { ...s, zoom: zoom.value, pan: { ...pan.value } } : null
}
function pointerDown(event: PointerEvent) {
  if (!viewport.value || event.button !== 0 || pointers.size >= 2) return
  pointers.set(event.pointerId, localPoint(event))
  viewport.value.setPointerCapture(event.pointerId)
  resetGesture()
}
function pointerMove(event: PointerEvent) {
  if (!pointers.has(event.pointerId) || !gesture) return
  pointers.set(event.pointerId, localPoint(event))
  const now = sample()
  if (!now) return
  const z = clampZoom(gesture.distance ? gesture.zoom * now.distance / gesture.distance : gesture.zoom)
  setView(z, anchoredPreviewPan(gesture.pan, gesture.center, now.center, z / gesture.zoom))
}
function pointerEnd(event: PointerEvent) {
  if (pointers.delete(event.pointerId)) resetGesture()
}
function changeZoom(factor: number) {
  const z = clampZoom(zoom.value * factor)
  setView(z, anchoredPreviewPan(pan.value, {x:0,y:0}, {x:0,y:0}, z/zoom.value))
}
function wheel(event: WheelEvent) {
  const r = viewport.value!.getBoundingClientRect()
  const p = { x:event.clientX-r.left-r.width/2, y:event.clientY-r.top-r.height/2 }
  const z = clampZoom(zoom.value * Math.exp(-event.deltaY * 0.0015))
  setView(z, anchoredPreviewPan(pan.value,p,p,z/zoom.value))
}
watch(before, render)
onMounted(() => {
  syncVisibleViewport()
  window.visualViewport?.addEventListener('resize', syncVisibleViewport)
  window.visualViewport?.addEventListener('scroll', syncVisibleViewport)
  window.addEventListener('resize', syncVisibleViewport)
  measure()
  if (viewport.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(viewport.value)
  }
  render()
  closeButton.value?.focus({ preventScroll: true })
})
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', syncVisibleViewport)
  window.visualViewport?.removeEventListener('scroll', syncVisibleViewport)
  window.removeEventListener('resize', syncVisibleViewport)
  observer?.disconnect()
  pointers.clear()
  if (canvas.value) canvas.value.width = canvas.value.height = 0
})
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-[1000] flex min-h-0 flex-col overflow-hidden bg-gray-950 text-white" :style="fullscreenStyle" role="dialog" aria-modal="true" aria-label="Fullscreen preview" @keydown.esc.stop="emit('close')">
      <header class="relative z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gray-700 bg-gray-950 p-2 sm:p-3" style="padding-top:max(8px,env(safe-area-inset-top));padding-left:max(8px,env(safe-area-inset-left));padding-right:max(8px,env(safe-area-inset-right))">
        <button ref="closeButton" type="button" class="min-h-11 rounded-lg bg-violet-600 px-3 py-2 text-sm font-semibold" @click.stop="emit('close')">← Back to editor</button>
        <div v-if="canCompare" class="flex rounded-lg border border-gray-600 p-0.5" aria-label="Compare">
          <button type="button" class="rounded-md px-3 py-2 text-sm" :class="before ? 'bg-white text-gray-900' : 'text-gray-300'" :aria-pressed="before" @click="before = true">Before</button>
          <button type="button" class="rounded-md px-3 py-2 text-sm" :class="!before ? 'bg-white text-gray-900' : 'text-gray-300'" :aria-pressed="!before" @click="before = false">After</button>
        </div>
        <span class="text-xs text-gray-400">{{ Math.round(zoom*100) }}%</span>
        <button type="button" aria-label="Close preview" class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-gray-500 bg-gray-800 text-2xl" @click.stop="emit('close')">×</button>
      </header>
      <div ref="viewport" class="relative min-h-0 flex-1 overflow-hidden select-none" style="touch-action:none;overscroll-behavior:contain" @pointerdown.prevent="pointerDown" @pointermove.prevent="pointerMove" @pointerup="pointerEnd" @pointercancel="pointerEnd" @lostpointercapture="pointerEnd" @wheel.prevent="wheel" @dblclick="zoom > 1 ? fitView() : changeZoom(2)">
        <canvas ref="canvas" class="pointer-events-none absolute block" :style="{ width:fit.width*zoom+'px',height:fit.height*zoom+'px',left:'calc(50% + '+pan.x+'px)',top:'calc(50% + '+pan.y+'px)',transform:'translate(-50%, -50%)',backgroundColor:'#e5e7eb',backgroundImage:'conic-gradient(#bfc3ca 25%,#e5e7eb 0 50%,#bfc3ca 0 75%,#e5e7eb 0)',backgroundSize:'20px 20px' }" />
        <p v-if="error" class="absolute inset-x-2 top-2 rounded bg-red-950 p-2 text-sm" role="alert">{{ error }}</p>
      </div>
      <footer class="relative z-10 flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-gray-700 bg-gray-950 p-2" style="padding-bottom:max(8px,env(safe-area-inset-bottom))">
        <button type="button" class="rounded border border-gray-600 px-4 py-2" @click="changeZoom(0.8)">−</button>
        <button type="button" class="rounded border border-gray-600 px-4 py-2" @click="fitView">Fit</button>
        <button type="button" class="rounded border border-gray-600 px-4 py-2" @click="changeZoom(1.25)">+</button>
        <button type="button" class="min-h-11 rounded-lg bg-violet-600 px-4 py-2 text-sm font-semibold" @click.stop="emit('close')">Done · Return to editor</button>
      </footer>
    </div>
  </Teleport>
</template>

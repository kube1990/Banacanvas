<script setup lang="ts">
import { ref, shallowRef, computed, onMounted, onBeforeUnmount, watch, nextTick, defineAsyncComponent } from 'vue'
import { useApiKeyStore } from './stores/apiKey'
import { useHistoryStore } from './stores/history'
import { useTheme } from './composables/useTheme'
import { useI18n } from './composables/useI18n'
import { useGenerationParams } from './composables/useGenerationParams'
import { useImageGeneration, type GenerationRequest } from './composables/useImageGeneration'
import { snapshotIndependentRequest, repeatRequestFromHistory } from './regeneration'
import { getUiPhaseSamples, recordUiPhase } from './uiProfiling'
import { useGenerationShortcut } from './composables/useGenerationShortcut'
import { useEndNotification } from './composables/useEndNotification'
import { useResizableSidebar } from './composables/useResizableSidebar'
import { getHistoryInputImages } from './historyImages'
import { useReferenceImageResize } from './composables/useReferenceImageResize'
import { allowFeedbackPaint, getReferencePreview, prepareReferenceFile, getReferenceDiagnostic, referenceBytes, optimizeReferenceForRequest, type ReferenceQuality } from './referenceUpload'
import { GEMINI_NANO_BANANA_3_MODEL, closestAspectRatio, getAspectRatios, getMaxInputImages } from './config/models'
import type { GenerationConfig, HistoryEntry, InputImage, ModelOption, ToastType } from './types'
import { withoutNativeStudio } from './geminiImageTools'
import AspectRatioSuggestionDialog from './components/AspectRatioSuggestionDialog.vue'
import ReferenceImageResizeDialog from './components/ReferenceImageResizeDialog.vue'
import GenerationPanel from './components/GenerationPanel.vue'
import ParameterPanel from './components/ParameterPanel.vue'
import ImageDisplay from './components/ImageDisplay.vue'
import RegionEditor from './components/RegionEditor.vue'
const RegionPixelLock = defineAsyncComponent(() => import('./components/RegionPixelLock.vue'))
const LocalPixelLock = defineAsyncComponent(() => import('./components/LocalPixelLock.vue'))
const showLocalPixelLock=ref(false)
const MaskStudio=defineAsyncComponent(()=>import('./components/MaskStudio.vue'))
const showMaskStudio=ref(false)
import Toast from './components/Toast.vue'

const ApiKeyDialog = defineAsyncComponent(() => import('./components/ApiKeyDialog.vue'))
const LocalLayerEditor = defineAsyncComponent(() => import('./components/LocalLayerEditor.vue'))
const ExtractRegion = defineAsyncComponent(() => import('./components/ExtractRegion.vue'))
const HistoryPanel = defineAsyncComponent(() => import('./components/HistoryPanel.vue'))
const ModelCatalogPanel = defineAsyncComponent(() => import('./components/ModelCatalogPanel.vue'))

const apiKeyStore = useApiKeyStore()
const historyStore = useHistoryStore()
const { mode: themeMode, cycle: cycleTheme } = useTheme()
const { t, locale, toggleLocale } = useI18n()

// Toast
const toasts = ref<{ id: number; message: string; type: ToastType }[]>([])
let toastId = 0

function showToast(message: string, type: ToastType = 'info') {
  const id = ++toastId
  toasts.value.push({ id, message, type })
  setTimeout(() => {
    toasts.value = toasts.value.filter((t) => t.id !== id)
  }, 5000)
}

const { notifyOnEnd, notify } = useEndNotification()
const {
  selectedProvider,
  selectedModel,
  config,
  downloadFormat,
  suggestAspectRatio,
  changeModel,
  changeProvider,
  applyHistoryConfig,
} = useGenerationParams()
const {
  loading,
  backgroundStatus,
  generationTiming,
  recoverBackgroundJobs,
  resultImage,
  resultInteractionId,
  resultIdentity,
  resultMimeType,
  resultText,
  resultUsage,
  errorMessage,
  batchResults,
  batchProgress,
  generate,
  cancel: cancelGeneration,
  clearResult,
  showHistoryEntries,
  historySaveError,
  savingHistory,
  retrySaveHistory,
} = useImageGeneration({ toast: showToast, notify })

// Dialog state
const showApiKeyDialog = ref(false)
const showAspectRatioDialog = ref(false)
const aspectRatioSuggestion = ref({ width: 0, height: 0, ratio: '' })
const pendingFirstImageId = ref<string | null>(null)

function handleFirstImageAdded(id: string) {
  pendingFirstImageId.value = id
}

function suggestImageAspectRatio(width: number, height: number) {
  if (!suggestAspectRatio.value) return
  const ratio = closestAspectRatio(width, height, getAspectRatios(selectedModel.value.id))
  aspectRatioSuggestion.value = { width, height, ratio }
  showAspectRatioDialog.value = true
}

function applyAspectRatioSuggestion() {
  config.value = { ...config.value, aspectRatio: aspectRatioSuggestion.value.ratio }
  showAspectRatioDialog.value = false
}

// Generation state
const prompt = ref('')
// Last independent submitted request; keep exact prepared references and settings.
const lastGenerationRequest = shallowRef<GenerationRequest | null>(null)
const repeatSummary = computed(() => {
  const last = lastGenerationRequest.value
  if (!last) return ''
  const c = last.config
  return [c.provider, c.model, c.imageSize, c.aspectRatio, c.thinkingLevel, last.inputImages.length + ' REF', (c.batchSize ?? 1) + ' request(s)'].filter(Boolean).join(' · ')
})
async function submitIndependent(request: GenerationRequest) {
  lastGenerationRequest.value = snapshotIndependentRequest(request)
  await generate(request)
}
async function handleRegenerate() {
  const last = lastGenerationRequest.value
  if (!last || nativeBusy.value) return
  const request = snapshotIndependentRequest(last)
  if (!request) return
  if (!apiKeyStore.hasKeyFor(request.config.provider)) { showApiKeyDialog.value = true; return }
  if (backgroundStatus.value.includes('outcome unknown') && !window.confirm('The previous submission may have been billed. Submit a new paid generation anyway?')) return
  regionBefore.value = null
  await submitIndependent(request)
}
// Mount only the visible controls: CSS-hidden panels still run Vue effects.
const layoutMedia = typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)') : null
const desktopLayout = ref(layoutMedia?.matches ?? true)
function syncLayout() { desktopLayout.value = layoutMedia?.matches ?? true }
const showLocalLayers = ref(false)
const openLocalAssetLibrary = ref(false)
const referenceToolsSource = ref<InputImage | null>(null)
const localLayerReference = ref<{base64:string;mimeType:string}|null>(null)
const localLayerSource = computed(() => localLayerReference.value ?? (resultImage.value && resultMimeType.value === 'image/png'
  ? { base64: resultImage.value, mimeType: resultMimeType.value } : null))
const regionSource = ref<{ base64: string; mimeType: string } | null>(null)
const extractSource = ref<{base64:string;mimeType:string;referenceId?:string}|null>(null)
const extractReferenceIndex = computed(() => extractSource.value?.referenceId
  ? inputImages.value.findIndex(image => image.id === extractSource.value?.referenceId) : -1)
const selectedReferenceIndex = computed(() => referenceToolsSource.value
  ? inputImages.value.findIndex(image => image.id === referenceToolsSource.value?.id) : -1)
const regionBefore = ref<{ base64: string; mimeType: string } | null>(null)
const regionLock = shallowRef<{ source: {base64:string;mimeType:string}; edited: {base64:string;mimeType:string}; mask:string; protection?:string; id:string } | null>(null)
function captureRegionLock(source: {base64:string;mimeType:string}, mask?:string,protection?:string) {
  if(mask && resultImage.value && resultMimeType.value && resultIdentity.value && !errorMessage.value && !batchResults.value.length) regionLock.value={source,edited:{base64:resultImage.value,mimeType:resultMimeType.value},mask,protection,id:resultIdentity.value.id}
}
const lastEditInputs = ref<{ kind: string; images: ReturnType<typeof describeEditInputs>; totalBytes: number } | null>(null)
function recordEditInputs(kind: string, inputs: InputImage[], roles: string[]) {
  const images = describeEditInputs(inputs, roles)
  lastEditInputs.value = { kind, images, totalBytes: images.reduce((total, item) => total + item.currentBytes, 0) }
  return images
}
const canRegionEdit = computed(() => selectedProvider.value === 'gemini' && selectedModel.value.id === GEMINI_NANO_BANANA_3_MODEL)
function openReferenceTools(image: InputImage) {
  if (loading.value || referenceImagesBusy.value || regionSource.value || extractSource.value || showLocalLayers.value) return
  referenceToolsSource.value = image
}
function useReferenceTool(tool: 'extract' | 'edit' | 'layers') {
  const image = referenceToolsSource.value
  if (!image || loading.value || referenceImagesBusy.value || (tool === 'edit' && !canRegionEdit.value)) return
  const source = {base64:image.base64,mimeType:image.mimeType}
  referenceToolsSource.value = null
  if (tool === 'extract') extractSource.value = { ...source, referenceId: image.id }
  else if (tool === 'edit') regionSource.value = source
  else {
    localLayerReference.value = source
    openLocalAssetLibrary.value = false
    showLocalLayers.value = true
  }
}
function closeLocalLayers() {
  showLocalLayers.value = false
  localLayerReference.value = null
}
function openRegionEditor() {
  if (!loading.value && canRegionEdit.value && resultImage.value && resultMimeType.value) {
    regionSource.value = { base64: resultImage.value, mimeType: resultMimeType.value }
  }
}
async function applyRegionEdit(payload: { annotated: string; annotationMimeType: string; instruction: string; width: number; height: number; references: InputImage[]; nativeMask?: { base: string; mask: string }; lockMask?: string; lockProtection?:string }) {
  const source = regionSource.value
  if (!source || loading.value || !canRegionEdit.value) return
  if (!apiKeyStore.hasGeminiKey) { regionSource.value = null; showApiKeyDialog.value = true; return }
  regionBefore.value = source
  regionLock.value = null
  regionSource.value = null
  if (payload.nativeMask) {
    const inputs = [payload.nativeMask.base, payload.nativeMask.mask].map(base64 => ({ id: crypto.randomUUID(), base64, mimeType: 'image/png' }))
    await generate({
      prompt: payload.instruction,
      config: { ...withoutNativeStudio(config.value), provider: 'gemini', model: GEMINI_NANO_BANANA_3_MODEL,
        nativeTask: 'mask', nativePng: true, imageSize: '2K', thinkingLevel: 'MEDIUM',
        imageBackground: 'opaque', googleSearch: false, googleImageSearch: false, batchSize: 1 },
      inputImages: inputs,
      referenceDiagnostics: recordEditInputs('Native Hard Mask', inputs, ['Base image', 'Binary mask']),
    })
    captureRegionLock(source,payload.lockMask,payload.lockProtection)
    return
  }
  const inputs: InputImage[] = [{ ...source, id: crypto.randomUUID() }, { base64: payload.annotated, mimeType: payload.annotationMimeType, id: crypto.randomUUID() }, ...payload.references.slice(0, 12)]
  await generate({
    prompt: 'Image 1 is the original photograph and the only edit target. Image 2 is an annotated copy: translucent magenta marks show the region to change. Do not reproduce the marks. Edit only the marked area. Keep the composition, geometry, identity, lighting, colors and all unmarked details of image 1 unchanged. Return one clean full image. ' + (payload.references.length ? 'Images 3 and later are technical references only. Match the relevant part shown in them inside the marked region; do not copy their backgrounds, people, or other details. ' : '') + 'User instruction: ' + payload.instruction,
    config: { ...withoutNativeStudio(config.value), provider: 'gemini', model: GEMINI_NANO_BANANA_3_MODEL, aspectRatio: closestAspectRatio(payload.width, payload.height, getAspectRatios(GEMINI_NANO_BANANA_3_MODEL)), batchSize: 1 },
    inputImages: inputs,
    referenceDiagnostics: recordEditInputs('Annotated Edit', inputs, ['Original edit target', 'Marked guide', ...payload.references.map((_, index) => 'Technical reference ' + (index + 1))]),
  })
  captureRegionLock(source,payload.lockMask,payload.lockProtection)
}

function describeEditInputs(inputs: InputImage[], roles: string[]) {
  return inputs.map((img, index) => ({ ...getReferenceDiagnostic(img), reference: index + 1,
    role: roles[index], currentBytes: referenceBytes(img.base64), mimeType: img.mimeType }))
}

// Input images (for image-to-image, max 14)
const inputImages = ref<InputImage[]>([])
const referenceDiagnostics = computed(() => inputImages.value.map((img, index) => ({ ...getReferenceDiagnostic(img), reference: index + 1, currentBytes: referenceBytes(img.base64), mimeType: img.mimeType })))
const referenceTotalBytes = computed(() => referenceDiagnostics.value.reduce((sum, row) => sum + row.currentBytes, 0))
const requestReferenceQuality = ref<ReferenceQuality>('original')
try {
  const saved = localStorage.getItem('banacanvas-request-reference-quality')
  if (saved === 'smart' || saved === 'detail') requestReferenceQuality.value = saved
} catch { /* optional preference */ }
watch(requestReferenceQuality, quality => {
  try { localStorage.setItem('banacanvas-request-reference-quality', quality) } catch { /* optional preference */ }
})
const preparedReferenceSummary = ref<{ quality: ReferenceQuality; count: number; sourceBytes: number; sentBytes: number; prepareMs: number } | null>(null)
watch([inputImages, requestReferenceQuality], () => { preparedReferenceSummary.value = null }, { flush: 'sync' })
async function prepareRequestCopies(images: InputImage[], quality: ReferenceQuality): Promise<InputImage[]> {
  const started = performance.now()
  const sourceBytes = images.reduce((sum, image) => sum + referenceBytes(image.base64), 0)
  const copies: InputImage[] = []
  for (const image of images) copies.push(await optimizeReferenceForRequest(image, quality))
  preparedReferenceSummary.value = { quality, count: copies.length, sourceBytes,
    sentBytes: copies.reduce((sum, image) => sum + referenceBytes(image.base64), 0),
    prepareMs: Math.round(performance.now() - started) }
  return copies
}
function describeRequestCopies(images: InputImage[]) {
  return images.map((img, index) => ({ ...getReferenceDiagnostic(img), reference: index + 1, currentBytes: referenceBytes(img.base64), mimeType: img.mimeType }))
}
async function previewRequestCopies() {
  if (nativeBusy.value) return
  nativePreparing.value = true
  const images = [...inputImages.value], quality = requestReferenceQuality.value
  try { await allowFeedbackPaint(); await prepareRequestCopies(images, quality) }
  catch { showToast('Reference optimization unavailable. Choose Original or try again. No API request sent.', 'error') }
  finally { nativePreparing.value = false }
}
// Bounded local performance samples; no reactive writes during long-task delivery.
const uiPerformanceSamples: Record<string, unknown>[] = []
const uiPerformanceObservers: PerformanceObserver[] = []
const uiPerformanceTypes: string[] = []
const uiPerformanceSnapshot = shallowRef<Record<string, unknown> | null>(null)
const diagnosticsOpen = ref(false)
function toggleDiagnostics(event: Event) {
  diagnosticsOpen.value = (event.currentTarget as HTMLDetailsElement).open
  if (diagnosticsOpen.value) snapshotUiPerformance()
}
function observeUiPerformance() {
  if (typeof PerformanceObserver === 'undefined') return
  for (const type of ['longtask', 'long-animation-frame', 'event']) {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) continue
    try {
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          const detail = entry as PerformanceEntry & { blockingDuration?: number; processingStart?: number; processingEnd?: number; interactionId?: number; target?: Node | null; scripts?: Array<{ sourceURL?: string; sourceFunctionName?: string; duration?: number; forcedStyleAndLayoutDuration?: number }> }
          if (type === 'event' && !detail.interactionId) continue
          const target = detail.target instanceof Element ? detail.target : null
          uiPerformanceSamples.push({
            ...(type === 'event' ? { event: entry.name, interactionId: detail.interactionId,
              target: target ? target.tagName.toLowerCase() + (target.id ? '#' + target.id : '') : undefined,
              inputDelayMs: detail.processingStart === undefined ? undefined : Math.max(0, Math.round(detail.processingStart - entry.startTime)),
              processingMs: detail.processingStart === undefined || detail.processingEnd === undefined ? undefined : Math.max(0, Math.round(detail.processingEnd - detail.processingStart)),
              presentationDelayMs: detail.processingEnd === undefined ? undefined : Math.max(0, Math.round(entry.startTime + entry.duration - detail.processingEnd)),
            } : {}),
            type: entry.entryType, startMs: Math.round(entry.startTime), durationMs: Math.round(entry.duration),
            blockingDurationMs: detail.blockingDuration,
            scripts: detail.scripts?.slice(0, 5).map(script => ({
              file: script.sourceURL?.split(/[?#]/)[0]?.split('/').pop(),
              function: script.sourceFunctionName, durationMs: script.duration,
              forcedLayoutMs: script.forcedStyleAndLayoutDuration,
            })),
          })
          if (uiPerformanceSamples.length > 120) uiPerformanceSamples.shift()
        }
      })
      const options: PerformanceObserverInit & { durationThreshold?: number } = { type, buffered: true }
      if (type === 'event') options.durationThreshold = 40
      observer.observe(options)
      uiPerformanceObservers.push(observer)
      uiPerformanceTypes.push(type)
    } catch { /* browser may not expose this entry type */ }
  }
}
function snapshotUiPerformance() {
  uiPerformanceSnapshot.value = { supportedTypes: [...uiPerformanceTypes], timeOrigin: performance.timeOrigin,
    capturedAtEpochMs: Date.now(), recentEntries: [...uiPerformanceSamples],
    localPhases: getUiPhaseSamples(), history: { ready: historyStore.ready, loadedEntries: historyStore.entries.length },
    note: 'Local phase durations are elapsed times, not proof of main-thread blocking. Compare startMs with event and long-frame timings.' }
}
const diagnosticsText = computed(() => JSON.stringify({ version: 'performance-reference-v4', requestReferenceQuality: requestReferenceQuality.value, preparedReferenceSummary: preparedReferenceSummary.value, currentReferences: referenceDiagnostics.value, currentReferenceTotalBytes: referenceTotalBytes.value, latestBackgroundGeneration: generationTiming.value, lastRegionEditInputs: lastEditInputs.value, uiPerformance: uiPerformanceSnapshot.value, note: 'XHR upload milestones are browser-reported, not server-acknowledged. Upload time can include connection setup/preflight; time after upload until response headers includes network and server processing, not pure inference. Missing events are not estimated. Retrieval includes polling and suspension. Current references may differ from the last generation.' }, null, 2))
const generationClockNow = ref(Date.now())
const generationClockActive = computed(() => typeof generationTiming.value.startedAtEpochMs === 'number' && generationTiming.value.attemptEndedAtEpochMs === undefined)
watch(generationClockActive, (active, _previous, onCleanup) => {
  generationClockNow.value = Date.now()
  if (!active) return
  const timer = window.setInterval(() => { generationClockNow.value = Date.now() }, 1000)
  onCleanup(() => window.clearInterval(timer))
}, { immediate: true })
const generationClockElapsed = computed(() => {
  const start = generationTiming.value.startedAtEpochMs
  if (typeof start !== 'number') return undefined
  const stopped = generationTiming.value.attemptElapsedMs
  return typeof stopped === 'number' ? stopped : Math.max(0, generationClockNow.value - start)
})
function formatGenerationClock(ms: unknown) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
}
const diagnosticsCopied = ref(false)
async function copyDiagnostics() {
  snapshotUiPerformance()
  try { await navigator.clipboard.writeText(diagnosticsText.value); diagnosticsCopied.value = true; setTimeout(() => { diagnosticsCopied.value = false }, 2000) }
  catch { showToast('Clipboard unavailable. Expand and copy the diagnostics text manually.', 'info') }
}
const { resizeAsPng, request: resizeRequest, resizingIds, busy: resizingReferences, decide: decideResize, restoreImages } = useReferenceImageResize(
  inputImages,
  (message) => showToast(message, 'error'),
)
const maxReferenceImages = computed(() => getMaxInputImages(selectedModel.value.id))
// This applies only to newly picked/dropped/pasted local PNG files, never restored history.
const autoResizeUploads = ref(true)
try { autoResizeUploads.value = localStorage.getItem('banacanvas-auto-resize-png-uploads') !== 'false' } catch { /* optional preference */ }
watch(autoResizeUploads, value => {
  try { localStorage.setItem('banacanvas-auto-resize-png-uploads', String(value)) } catch { /* optional preference */ }
})
const importingCount = ref(0)
const importingReferences = computed(() => importingCount.value > 0)
const referenceImagesBusy = computed(() => importingReferences.value || resizingReferences.value)
let importQueue = Promise.resolve()
let importEpoch = 0

function cancelReferenceImports() {
  importEpoch++
}

// Reference uploads edit the next request's workspace, not the immutable in-flight snapshot.
// Opening Android's picker can trigger background recovery and transient loading.
function queueReferenceFiles(files: File[]) {
  const candidates = files.slice()
  if (!candidates.length) return
  const epoch = importEpoch
  const resizePng = autoResizeUploads.value
  importingCount.value++
  importQueue = importQueue.then(async () => {
    if (epoch !== importEpoch) return
    await allowFeedbackPaint()
    for (const file of candidates) {
      if (epoch !== importEpoch || inputImages.value.length >= maxReferenceImages.value) break
      try {
        const image = await prepareReferenceFile(file, resizePng)
        if (epoch !== importEpoch || inputImages.value.length >= maxReferenceImages.value) break
        const first = inputImages.value.length === 0
        inputImages.value = [...inputImages.value, image]
        if (first) handleFirstImageAdded(image.id)
      } catch {
        if (epoch === importEpoch) showToast(file.name + ' — ' + t('referenceImageDecodeFailed'), 'error')
      }
    }
  }).catch(() => {
    if (epoch === importEpoch) showToast(t('referenceImageDecodeFailed'), 'error')
  }).finally(() => { importingCount.value-- })
}
useGenerationShortcut(
  () => prompt.value.trim().length > 0 && !loading.value && !referenceImagesBusy.value && !showModelCatalog.value && !regionSource.value && !showLocalLayers.value && !extractSource.value && !referenceToolsSource.value && !desktopGenerationPanel.value?.showReferenceManager && !mobileGenerationPanel.value?.showReferenceManager && !desktopGenerationPanel.value?.showModifyDialog && !mobileGenerationPanel.value?.showModifyDialog,
  handleGenerate,
)
const desktopGenerationPanel = ref<InstanceType<typeof GenerationPanel>>()
const mobileGenerationPanel = ref<InstanceType<typeof GenerationPanel>>()

// Read the current reference only after resize decisions and replacements finish.
watch(
  () => [pendingFirstImageId.value, referenceImagesBusy.value,
    inputImages.value.find((image) => image.id === pendingFirstImageId.value)] as const,
  ([id, busy, image], _previous, onCleanup) => {
    if (!id) return
    if (!image) {
      pendingFirstImageId.value = null
      return
    }
    if (busy) return
    let current = true
    onCleanup(() => { current = false })
    void getReferencePreview(image).then(({ width, height }) => {
      if (!current) return
      suggestImageAspectRatio(width, height)
      pendingFirstImageId.value = null
    }).catch(() => { if (current) pendingFirstImageId.value = null })
  },
)

function isEditableTarget(target: EventTarget | null) {
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && target.isContentEditable)
}

function handlePaste(event: ClipboardEvent) {
  if (referenceToolsSource.value || extractSource.value || regionSource.value || showLocalLayers.value || showHistory.value || showModelCatalog.value || isEditableTarget(event.target)) return

  const files = event.clipboardData?.files
  if (!files?.length || !Array.from(files).some(file => !file.type || file.type === 'application/octet-stream' || file.type.startsWith('image/'))) return

  event.preventDefault()
  const panel = window.matchMedia('(min-width: 768px)').matches
    ? desktopGenerationPanel.value
    : mobileGenerationPanel.value
  panel?.addClipboardFiles(files)
}

const hasWorkspaceContent = computed(() => Boolean(
  prompt.value || inputImages.value.length || resultImage.value || resultText.value
  || resultUsage.value || errorMessage.value || batchResults.value.length || batchProgress.value,
))

function clearWorkspace() {
  if (loading.value) return
  const started = performance.now()
  cancelReferenceImports()
  regionBefore.value = null
  lastEditInputs.value = null
  prompt.value = ''
  inputImages.value = []
  showAspectRatioDialog.value = false
  clearResult()
  recordUiPhase('workspace.clear.sync', started)
  void nextTick(() => recordUiPhase('workspace.clear.vueFlush', started))
}

function addResultToReferences(base64: string, mimeType: string) {
  if (referenceImagesBusy.value) return
  const existing = inputImages.value.findIndex(image => image.mimeType === mimeType && image.base64 === base64)
  if (existing >= 0) {
    showToast('Already in references as REF ' + (existing + 1) + '.', 'info')
    return
  }
  if (inputImages.value.length >= maxReferenceImages.value) {
    showToast(t('referenceImagesLimitReached').replace('{count}', String(maxReferenceImages.value)), 'error')
    return
  }
  inputImages.value = [...inputImages.value, { id: crypto.randomUUID(), base64, mimeType }]
  showToast('Result added as REF ' + inputImages.value.length + '. Original bytes kept.', 'success')
}

function useResultAsOnlyReference(base64: string, mimeType: string) {
  if (loading.value || referenceImagesBusy.value || maxReferenceImages.value < 1) return
  if (inputImages.value.length === 1 && inputImages.value[0]?.base64 === base64 && inputImages.value[0]?.mimeType === mimeType) {
    showToast('Result is already REF 1.', 'info')
    return
  }
  if (inputImages.value.length && !window.confirm('Replace all current references with this result as REF 1? The result and saved history will not be deleted.')) return
  cancelReferenceImports()
  pendingFirstImageId.value = null
  showAspectRatioDialog.value = false
  inputImages.value = [{ id: crypto.randomUUID(), base64, mimeType }]
  showToast('Result set as REF 1. Original bytes kept.', 'success')
}

// Crop export goes through the reference worker, with explicit add/replace semantics.
function acceptExtractReference(image: InputImage, replace: boolean) {
  const index = extractReferenceIndex.value
  if (replace) {
    if (index < 0) { showToast('The source reference is no longer available.', 'error'); return }
    const next = [...inputImages.value]
    next[index] = image
    inputImages.value = next
    showToast('REF ' + (index + 1) + ' replaced with crop. Order unchanged.', 'success')
  } else {
    if (inputImages.value.length >= maxReferenceImages.value) {
      showToast(t('referenceImagesLimitReached').replace('{count}', String(maxReferenceImages.value)), 'error'); return
    }
    inputImages.value = [...inputImages.value, image]
    showToast('Crop added as REF ' + inputImages.value.length + '. Original kept.', 'success')
  }
}

// Model catalog full-page view
const showModelCatalog = ref(false)
const catalogMounted = ref(false)
watch(showModelCatalog, (open) => { if (open) catalogMounted.value = true })
const catalogToggle = ref<HTMLButtonElement | null>(null)
const catalogContainer = ref<HTMLElement | null>(null)

async function openModelCatalog() {
  if (showHistory.value) {
    showHistory.value = false
    historyFullPage.value = false
  }
  showModelCatalog.value = true
  await nextTick()
  catalogContainer.value?.querySelector<HTMLButtonElement>('button')?.focus()
}

async function closeModelCatalog() {
  showModelCatalog.value = false
  await nextTick()
  catalogToggle.value?.focus()
}

function toggleModelCatalog() {
  if (showModelCatalog.value) void closeModelCatalog()
  else void openModelCatalog()
}

function handleCatalogSelect(model: ModelOption) {
  changeModel(model)
  void closeModelCatalog()
}

// History sidebar
const showHistory = ref(false)
// Mount the (lazy-loaded) history panel only once it is first opened.
const historyMounted = ref(false)
watch(showHistory, (open) => {
  if (!open) return
  historyMounted.value = true
  void historyStore.init().catch((e: unknown) => {
    showToast(t('historyLoadFailed', { error: e instanceof Error ? e.message : String(e) }), 'error')
  })
})
const historyFullPage = ref(false)
const historyToggle = ref<HTMLButtonElement | null>(null)
const historyContainer = ref<HTMLElement | null>(null)
const { width: sidebarWidth, onMouseDown: onSidebarResizeStart, onTouchStart: onSidebarResizeTouchStart } = useResizableSidebar(288, 450)

async function openHistoryFullPage() {
  showModelCatalog.value = false
  showHistory.value = true
  historyFullPage.value = true
  await nextTick()
  historyContainer.value?.querySelector<HTMLButtonElement>('button')?.focus()
}

async function closeHistory() {
  showHistory.value = false
  historyFullPage.value = false
  await nextTick()
  historyToggle.value?.focus()
}

function toggleHistory() {
  if (showHistory.value) void closeHistory()
  else {
    showModelCatalog.value = false
    showHistory.value = true
  }
}

function handleHistoryKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !showApiKeyDialog.value) {
    if (showHistory.value) void closeHistory()
    else if (showModelCatalog.value) void closeModelCatalog()
  }
}

function checkBackgroundOnReturn() {
  generationClockNow.value = Date.now()
  if (document.visibilityState !== 'hidden') void recoverBackgroundJobs()
}
watch(() => apiKeyStore.geminiKey, () => { checkBackgroundOnReturn() })
onMounted(() => {
  syncLayout()
  layoutMedia?.addEventListener('change', syncLayout)
  observeUiPerformance()
  document.addEventListener('visibilitychange', checkBackgroundOnReturn)
  window.addEventListener('online', checkBackgroundOnReturn)
  window.addEventListener('focus', checkBackgroundOnReturn)
  checkBackgroundOnReturn()
  document.addEventListener('paste', handlePaste)
  // History is loaded on demand (or when saving/recovering a real job).
  // Show API key dialog if no key set for any provider
  if (!apiKeyStore.hasGeminiKey && !apiKeyStore.hasOpenRouterKey && !apiKeyStore.hasVercelKey) {
    showApiKeyDialog.value = true
  }
})

onBeforeUnmount(() => {
  layoutMedia?.removeEventListener('change', syncLayout)
  for (const observer of uiPerformanceObservers) observer.disconnect()
  document.removeEventListener('paste', handlePaste)
  document.removeEventListener('visibilitychange', checkBackgroundOnReturn)
  window.removeEventListener('online', checkBackgroundOnReturn)
  window.removeEventListener('focus', checkBackgroundOnReturn)
  cancelReferenceImports()
  cancelGeneration(true)
})

async function handleGenerate() {
  if (nativePreparing.value || loading.value || referenceImagesBusy.value || regionSource.value || extractSource.value || showLocalLayers.value || referenceToolsSource.value) return
  const provider = selectedModel.value.provider
  if (!apiKeyStore.hasKeyFor(provider)) {
    showApiKeyDialog.value = true
    return
  }
  if (canRegionEdit.value && (config.value.batchSize ?? 1) === 1) { await runNative('start'); return }
  const instruction = prompt.value
  const requestConfig = { ...withoutNativeStudio(config.value), model: selectedModel.value.id, provider }
  const sources = [...inputImages.value], quality = requestReferenceQuality.value
  let prepared: InputImage[]
  nativePreparing.value = true
  try { if (quality !== 'original') await allowFeedbackPaint(); prepared = await prepareRequestCopies(sources, quality) }
  catch { showToast('Reference optimization failed. Choose Original or try again. No API request sent.', 'error'); return }
  finally { nativePreparing.value = false }
  regionBefore.value = null
  await submitIndependent({
    prompt: instruction,
    config: requestConfig,
    inputImages: prepared,
    referenceDiagnostics: describeRequestCopies(prepared),
  })
}

// Native tools are explicit; all single Nano Banana 3 requests use the recoverable background transport.
const nativeUseToolPrompt = ref(false)
const nativeSourceChoice = ref<'result' | 'reference'>('result')
const nativeUpscaleSize = ref<'2K' | '4K' | '8K'>('4K')
const nativeSource = computed<InputImage | undefined>(() => {
  if (nativeSourceChoice.value === 'reference') return inputImages.value.length === 1 ? inputImages.value[0] : undefined
  if (!resultImage.value || !resultMimeType.value || batchResults.value.length) return undefined
  return { id: 'native-result', base64: resultImage.value, mimeType: resultMimeType.value }
})
const nativePreparing = ref(false)
const nativeBusy = computed(() => nativePreparing.value || loading.value || referenceImagesBusy.value || !!regionSource.value || !!extractSource.value || showLocalLayers.value || !!referenceToolsSource.value)
type NativeAction = 'start' | 'continue' | 'png' | 'extract' | 'decompose' | 'upscale' | 'segment' | 'depth' | 'normals'
async function runNative(action: NativeAction, modificationInstruction?: string) {
  if (!canRegionEdit.value || nativeBusy.value) return
  if (!apiKeyStore.hasGeminiKey) { showApiKeyDialog.value = true; return }
  const instruction = action === 'continue' ? (modificationInstruction ?? '').trim() : prompt.value.trim()
  const source = nativeSource.value
  const basic: GenerationConfig = { ...withoutNativeStudio(config.value), provider: 'gemini', model: GEMINI_NANO_BANANA_3_MODEL,
    batchSize: 1, nativePng: true }
  let requestConfig = basic
  let inputs: InputImage[] = []
  let requestPrompt = instruction
  if (action === 'start' || action === 'png') {
    requestPrompt = instruction
    if (!requestPrompt) { showToast('Enter an instruction in Prompt.', 'info'); return }
    inputs = [...inputImages.value]
    requestConfig = { ...basic, nativeSession: action === 'start' }
  } else if (action === 'continue') {
    if (!resultInteractionId.value || !instruction) return
    requestConfig = { ...basic, nativeSession: true, previousInteractionId: resultInteractionId.value }
  } else {
    if (!source) { showToast('Select one uploaded reference or the current single result.', 'info'); return }
    inputs = [source]
    requestConfig = { ...basic, imageBackground: 'auto', googleSearch: false, googleImageSearch: false, imageSize: '2K' }
    if (action === 'upscale') {
      requestConfig = { ...requestConfig, nativeTask: 'upscale', nativeOutputSize: nativeUpscaleSize.value }
      requestPrompt = ''
    } else if (action === 'extract') {
      if (!instruction) { showToast('Describe the object to isolate.', 'info'); return }
      requestConfig = { ...requestConfig, imageBackground: 'transparent', thinkingLevel: 'MEDIUM' }
      requestPrompt = 'Isolate this object onto a genuinely transparent background. Preserve the visible geometry and detail. Object: ' + instruction
    } else if (action === 'decompose') {
      nativePreparing.value = true
      try {
        const { width, height } = await getReferencePreview(source)
        requestConfig = { ...requestConfig, aspectRatio: closestAspectRatio(width, height, getAspectRatios(GEMINI_NANO_BANANA_3_MODEL)), nativeTask: 'decompose', thinkingLevel: 'HIGH' }
      } catch {
        showToast('Cannot read source dimensions for layer registration. No request sent.', 'error')
        return
      } finally { nativePreparing.value = false }
      if (loading.value || !canRegionEdit.value) return
      requestPrompt = 'Separate this source into 3–6 full-canvas PNG layers. Return the inpainted opaque background first, then transparent foreground layers in stacking order. Every layer must retain the original canvas coordinates, dimensions, scale and registration. Do not crop, center or assemble a contact sheet. ' + (nativeUseToolPrompt.value ? instruction : '')
    } else {
      requestConfig = { ...requestConfig, nativeTask: 'perception', thinkingLevel: 'HIGH' }
      const tasks = {
        segment: 'Generate a pixel-aligned instance segmentation image of the input, with each distinct object a different solid color on black. No gradients, text, outlines or original texture.',
        depth: 'Estimate monocular metric depth for every pixel using a continuous RGB depth palette: black=0m, dark red=0.38m, red=0.80m, orange=1.28m, yellow=1.83m, yellow-green=2.47m, green=3.23m, aquamarine=4.14m, cyan=5.28m, sky blue=6.73m, blue=8.71m, violet=11.6m, magenta=16.5m, pink=27.4m, pale pink=50m, white=infinite distance. Interpolate smoothly. No original color, texture, shadows, text or legends. Treat the result as an uncalibrated model estimate.',
        normals: 'Estimate a pixel-aligned camera-space normal map. Axes: +X right, +Y up, +Z toward the viewer. Encode unit normals in 8-bit RGB: R=255*(1-nx)/2, G=255*(1+ny)/2, B=255*(1+nz)/2. Front-facing RGB (128,128,255), left (255,128,128), right (0,128,128), up (128,255,128), down (128,0,128). Interpolate geometry smoothly, with no original lighting, shadows or texture.',
      }
      requestPrompt = tasks[action] + (nativeUseToolPrompt.value ? ' ' + instruction : '')
    }
  }
  if (action === 'start' || action === 'png') {
    const quality = requestReferenceQuality.value
    nativePreparing.value = true
    try { if (quality !== 'original') await allowFeedbackPaint(); inputs = await prepareRequestCopies(inputs, quality) }
    catch { showToast('Reference optimization failed. Choose Original or try again. No API request sent.', 'error'); return }
    finally { nativePreparing.value = false }
  }
  regionBefore.value = null
  const request = { prompt: requestPrompt, config: requestConfig, inputImages: inputs,
    referenceDiagnostics: describeRequestCopies(inputs) }
  if (action === 'start' || action === 'png') await submitIndependent(request)
  else await generate(request)
  // Never submit or retry a paid request automatically.
  // Keep the submitted instruction available for an explicit new generation or edit.
}

function restoreHistoryReferences(entry: HistoryEntry) {
  cancelReferenceImports()
  pendingFirstImageId.value = null
  showAspectRatioDialog.value = false
  restoreImages(getHistoryInputImages(entry).map((image) => ({ ...image, id: crypto.randomUUID() })))
}

function handleHistorySelectBatch(entries: HistoryEntry[]) {
  if (entries.length === 0) return
  regionBefore.value = null
  const [first] = entries
  prompt.value = first.prompt
  const fallback = applyHistoryConfig(first)
  lastGenerationRequest.value = fallback ? null : repeatRequestFromHistory(first)
  if (fallback) {
    showToast(t('modelUnavailableFallback')
      .replace('{model}', fallback.unavailableModel)
      .replace('{fallback}', fallback.fallback.name), 'info')
  }
  restoreHistoryReferences(first)
  showHistoryEntries(entries)
  void closeHistory()
}

function handleHistorySelect(entry: HistoryEntry) {
  handleHistorySelectBatch([entry])
}
</script>

<template>
  <div class="h-screen flex flex-col overflow-hidden" @keydown="handleHistoryKeydown">
    <!-- Header -->
    <header class="shrink-0 border-b border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
      <div class="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
        <div class="flex items-center gap-2">
          <img src="/favicon-128x128.png" alt="Banacanvas" class="w-10 h-10" />
          <span class="text-lg font-bold text-gray-900 dark:text-gray-100">{{ t('appName') }}</span>
        </div>
        <div class="flex items-center gap-2">
          <!-- Language toggle -->
          <button
            @click="toggleLocale()"
            class="rounded-lg p-2 text-sm font-medium text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer min-w-[36px]"
          >
            {{ locale === 'en' ? '中' : 'EN' }}
          </button>
          <!-- Theme toggle -->
          <button
            @click="cycleTheme()"
            class="rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
            :title="themeMode === 'system' ? t('themeSystem') : themeMode === 'light' ? t('themeLight') : t('themeDark')"
          >
            <!-- System -->
            <svg v-if="themeMode === 'system'" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
            </svg>
            <!-- Light -->
            <svg v-else-if="themeMode === 'light'" class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
            </svg>
            <!-- Dark -->
            <svg v-else class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
            </svg>
          </button>
          <!-- Model catalog toggle -->
          <button
            ref="catalogToggle"
            @click="toggleModelCatalog"
            :aria-label="t('modelCatalog')"
            :aria-expanded="showModelCatalog"
            :class="[
              'rounded-lg p-2 transition-colors cursor-pointer',
              showModelCatalog
                ? 'text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/40'
                : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800',
            ]"
            :title="t('modelCatalog')"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zm10 0a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z" />
            </svg>
          </button>
          <!-- History toggle -->
          <button
            ref="historyToggle"
            @click="toggleHistory"
            :aria-label="t('history')"
            :aria-expanded="showHistory"
            class="rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors cursor-pointer"
            :title="t('history')"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </button>
          <!-- Settings -->
          <button
            @click="showApiKeyDialog = true"
            :class="[
              'rounded-lg p-2 transition-colors cursor-pointer',
              apiKeyStore.hasGeminiKey || apiKeyStore.hasOpenRouterKey || apiKeyStore.hasVercelKey
                ? 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'
                : 'text-red-500 bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-950/50',
            ]"
            :title="t('apiKeySettings')"
          >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
            </svg>
          </button>
          <!-- GitHub -->
          <a
            href="https://github.com/BYJRK/Banacanvas"
            target="_blank"
            rel="noopener noreferrer"
            class="rounded-lg p-2 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            title="GitHub"
          >
            <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" />
            </svg>
          </a>
        </div>
      </div>
    </header>

    <!-- Main content -->
    <div class="relative flex-1 flex min-h-0">
      <div v-show="!historyFullPage && !showModelCatalog" class="flex flex-1 min-h-0 min-w-0">
      <!-- Left: Controls -->
      <aside v-if="desktopLayout" class="w-80 border-r border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-y-auto p-4 flex flex-col gap-6 hidden md:flex">
        <GenerationPanel
          ref="desktopGenerationPanel"
          v-model:prompt="prompt"
          v-model:model="selectedModel"
          v-model:provider="selectedProvider"
          v-model:input-images="inputImages"
          :resizing-ids="resizingIds"
          :reference-images-busy="referenceImagesBusy"
          :importing-references="importingReferences"
          v-model:auto-resize-uploads="autoResizeUploads"
          v-model:resize-as-png="resizeAsPng"
          v-model:request-reference-quality="requestReferenceQuality"
          :prepared-reference-summary="preparedReferenceSummary"
          :request-preparing="nativePreparing"
          :native-session-mode="canRegionEdit && (config.batchSize ?? 1) === 1"
          :session-anchor-available="Boolean(resultInteractionId)"
          :repeat-available="Boolean(lastGenerationRequest)"
          :repeat-summary="repeatSummary"
          @preview-request="previewRequestCopies"
          @continue-session="(instruction) => runNative('continue', instruction)"
          @regenerate="handleRegenerate"
          :reference-total-bytes="referenceTotalBytes"
          @import-files="queueReferenceFiles"
          @cancel-imports="cancelReferenceImports"
          :loading="loading"
          :has-content="hasWorkspaceContent"
          @generate="handleGenerate"
          @cancel="cancelGeneration()"
          @clear="clearWorkspace"
          @update:model="changeModel"
          @provider-change="changeProvider"
          @open-model-catalog="openModelCatalog"
          @first-image-added="handleFirstImageAdded"
            @reference-tools="openReferenceTools"
          @toast="showToast"
        />
        <hr class="border-gray-200 dark:border-gray-800" />
        <ParameterPanel v-model="config" v-model:download-format="downloadFormat" :model-id="config.model" :provider="selectedProvider" :notify-on-end="notifyOnEnd" :suggest-aspect-ratio="suggestAspectRatio" @notify-change="notifyOnEnd = $event" @suggest-aspect-ratio-change="suggestAspectRatio = $event" />
      </aside>

      <!-- Center: Image display -->
      <main class="flex-1 overflow-y-auto p-4 sm:p-6 flex flex-col">
        <!-- Mobile controls (collapsed) -->
        <div v-if="!desktopLayout" class="md:hidden mb-4">
          <GenerationPanel
            ref="mobileGenerationPanel"
            v-model:prompt="prompt"
            v-model:model="selectedModel"
            v-model:provider="selectedProvider"
            v-model:input-images="inputImages"
            :resizing-ids="resizingIds"
            :reference-images-busy="referenceImagesBusy"
          :importing-references="importingReferences"
          v-model:auto-resize-uploads="autoResizeUploads"
          v-model:resize-as-png="resizeAsPng"
          v-model:request-reference-quality="requestReferenceQuality"
          :prepared-reference-summary="preparedReferenceSummary"
          :request-preparing="nativePreparing"
          :native-session-mode="canRegionEdit && (config.batchSize ?? 1) === 1"
          :session-anchor-available="Boolean(resultInteractionId)"
          :repeat-available="Boolean(lastGenerationRequest)"
          :repeat-summary="repeatSummary"
          @preview-request="previewRequestCopies"
          @continue-session="(instruction) => runNative('continue', instruction)"
          @regenerate="handleRegenerate"
          :reference-total-bytes="referenceTotalBytes"
          @import-files="queueReferenceFiles"
          @cancel-imports="cancelReferenceImports"
            :loading="loading"
            :has-content="hasWorkspaceContent"
            @generate="handleGenerate"
            @cancel="cancelGeneration()"
            @clear="clearWorkspace"
            @update:model="changeModel"
            @provider-change="changeProvider"
            @open-model-catalog="openModelCatalog"
            @first-image-added="handleFirstImageAdded"
            @reference-tools="openReferenceTools"
            @toast="showToast"
          />
          <details class="mt-3 rounded-lg border border-gray-300 p-3 dark:border-gray-700">
            <summary class="cursor-pointer font-medium text-sm">Parameters · {{ config.imageSize ?? '1K' }} · {{ config.thinkingLevel ?? 'Default' }} · {{ config.aspectRatio ?? 'Auto' }}</summary>
            <div class="mt-3">
              <ParameterPanel v-model="config" v-model:download-format="downloadFormat" :model-id="config.model" :provider="selectedProvider" :notify-on-end="notifyOnEnd" :suggest-aspect-ratio="suggestAspectRatio" @notify-change="notifyOnEnd = $event" @suggest-aspect-ratio-change="suggestAspectRatio = $event" />
            </div>
          </details>
        </div>

        <div v-if="generationClockElapsed !== undefined" class="mb-3 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="text-xs text-gray-500 dark:text-gray-400">{{ generationClockActive ? 'Generation elapsed' : 'Last generation attempt' }}</p>
              <p class="font-mono text-2xl font-semibold tabular-nums" role="timer" aria-live="off">{{ formatGenerationClock(generationClockElapsed) }}</p>
              <p class="text-xs text-gray-500 dark:text-gray-400">{{ generationTiming.outcome }}</p>
            </div>
          </div>
          <div v-if="generationTiming.requestBodyBytes !== undefined" class="mt-3 space-y-1 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span>{{ generationTiming.uploadCompleteMs !== undefined ? 'Upload finished (browser)' : generationTiming.outcome === 'submitting' ? 'Sending request (progress may be unavailable)' : 'Request upload' }}</span>
              <span class="tabular-nums">{{ (Number(generationTiming.uploadReportedBytes ?? 0) / 1000000).toFixed(2) }} / {{ (Number(generationTiming.requestBodyBytes) / 1000000).toFixed(2) }} MB</span>
            </div>
            <progress class="w-full h-2 accent-violet-600" :value="Math.min(Number(generationTiming.uploadReportedBytes ?? 0), Number(generationTiming.requestBodyBytes))" :max="Math.max(1, Number(generationTiming.requestBodyBytes))" aria-label="Browser-reported request upload progress"></progress>
            <div class="flex flex-wrap gap-x-4 gap-y-1 text-gray-500 dark:text-gray-400">
              <span v-if="generationTiming.uploadCompleteMs !== undefined">Upload: {{ (Number(generationTiming.uploadCompleteMs) / 1000).toFixed(2) }} s</span>
              <span v-if="generationTiming.afterUploadUntilHeadersMs !== undefined">After upload → response: {{ (Number(generationTiming.afterUploadUntilHeadersMs) / 1000).toFixed(2) }} s</span>
              <span v-else-if="generationTiming.uploadCompleteMs !== undefined && generationTiming.outcome === 'submitting'">Waiting for Google response…</span>
              <span v-if="generationTiming.createHttpStatus !== undefined">HTTP {{ generationTiming.createHttpStatus }}</span>
            </div>
            <p class="text-gray-500 dark:text-gray-400">Browser upload progress is not a server acknowledgment.</p>
          </div>
          <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
            <span v-if="generationTiming.readyToMinimizeMs !== undefined">Task saved: {{ (Number(generationTiming.readyToMinimizeMs) / 1000).toFixed(2) }} s</span>
            <span v-if="generationTiming.imageReceivedMs !== undefined">Image received: {{ (Number(generationTiming.imageReceivedMs) / 1000).toFixed(2) }} s</span>
            <span v-if="generationTiming.historySaveMs !== undefined">History save: {{ (Number(generationTiming.historySaveMs) / 1000).toFixed(2) }} s</span>
          </div>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">Elapsed includes time in the background and local saving; not pure model inference time.</p>
        </div>
        <details @toggle="toggleDiagnostics" class="mb-3 rounded-lg border border-gray-200 dark:border-gray-700 p-3 text-xs">
          <summary class="cursor-pointer font-medium">Diagnostics · current REF {{ (referenceTotalBytes / 1000000).toFixed(2) }} MB</summary>
          <p v-if="lastEditInputs" class="mt-2 text-gray-500 dark:text-gray-400">Last region edit (not current REF): {{ lastEditInputs.kind }} · {{ lastEditInputs.images.length }} images · {{ (lastEditInputs.totalBytes / 1000000).toFixed(2) }} MB before Base64.</p>
          <div v-if="lastEditInputs" class="mt-1 space-y-1">
            <p v-for="item in lastEditInputs.images" :key="item.reference">Image {{ item.reference }} · {{ item.role }} · {{ item.mimeType }} · {{ (item.currentBytes / 1000000).toFixed(2) }} MB</p>
          </div>
          <div class="mt-2 flex flex-wrap gap-2 items-center">
            <button type="button" class="rounded-md border border-gray-300 dark:border-gray-600 px-3 py-2" @click="copyDiagnostics">{{ diagnosticsCopied ? 'Copied' : 'Copy Diagnostics' }}</button>
            <span class="text-gray-500 dark:text-gray-400">Includes recent UI events, long frames and local history stages. No images or prompt text.</span>
            <span v-if="generationTiming.readyToMinimizeMs !== undefined">Ready to minimize: {{ (Number(generationTiming.readyToMinimizeMs) / 1000).toFixed(2) }} s</span>
          </div>
          <pre v-if="diagnosticsOpen" class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all select-all">{{ diagnosticsText }}</pre>
        </details>
        <div v-if="backgroundStatus" class="mb-3 rounded-lg border border-violet-300 bg-violet-50 p-3 text-xs text-violet-900 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-200" role="status" aria-live="polite">
          {{ backgroundStatus }}
          <button v-if="!loading" type="button" class="ml-2 underline" @click="checkBackgroundOnReturn">Check saved tasks</button>
        </div>
        <p v-if="selectedProvider === 'gemini' && selectedModel.id === GEMINI_NANO_BANANA_3_MODEL && (config.batchSize ?? 1) === 1" class="mb-2 text-xs text-gray-500">Single generations run on Google in background mode; prompts and images are stored by Google for recovery.</p>
        <div class="flex-1 flex items-start justify-center">
          <div class="w-full max-w-2xl">
            <div v-if="historySaveError" role="status" class="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              <p>{{ historySaveError }}</p>
              <button type="button" :disabled="loading" class="mt-3 rounded-lg border border-amber-300 px-3 py-1.5 font-medium hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-amber-700 dark:hover:bg-amber-900/40" @click="retrySaveHistory">
                {{ t(savingHistory ? 'historySaving' : 'historyRetrySave') }}
              </button>
            </div>
            <details v-if="canRegionEdit" class="mb-4 rounded-xl border border-violet-400 p-3 space-y-3">
              <summary class="cursor-pointer font-semibold">Advanced Image Tools</summary>
              <p class="text-xs text-gray-500 dark:text-gray-400">Direct Gemini v1beta only. Each action creates one recoverable background request on Google. Prompts and images are stored by Google. Multiple outputs can be billed separately. No automatic creation retry or fallback. Wait for the saved-task notice before minimizing. Native task support is account-dependent.</p>
              <p class="text-xs">Use New generation, Regenerate or Modify result beside the main Prompt. These advanced tools remain separate. Use the main Prompt for Generate PNG and Extract RGBA.</p>
              <div class="flex flex-wrap gap-2 text-xs">
                <button type="button" :disabled="nativeBusy || !prompt.trim()" class="rounded-lg border px-3 py-2 disabled:opacity-40" @click="runNative('png')">Generate PNG</button>
              </div>
              <label class="flex flex-wrap items-center gap-2 text-xs">Source for tools:
                <select v-model="nativeSourceChoice" class="rounded border bg-transparent p-1">
                  <option value="result">Current single result</option>
                  <option value="reference">Exactly one uploaded reference</option>
                </select>
              </label>
              <div class="flex flex-wrap gap-2 text-xs">
                <button type="button" :disabled="nativeBusy || !nativeSource || !prompt.trim()" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('extract')">Extract RGBA</button>
                <button type="button" :disabled="nativeBusy || !nativeSource" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('decompose')">Decompose layers</button>
              </div>
              <div class="flex flex-wrap gap-2 items-center text-xs">
                <label>Upscale to <select v-model="nativeUpscaleSize" class="rounded border bg-transparent p-1"><option>2K</option><option>4K</option><option>8K</option></select></label>
                <button type="button" :disabled="nativeBusy || !nativeSource" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('upscale')">Native upscale</button>
              </div>
              <details class="rounded border border-gray-300 p-2 space-y-2 dark:border-gray-700">
                <summary class="cursor-pointer font-medium text-xs">Geometry &amp; Perception</summary>
                <div class="flex flex-wrap gap-2 text-xs">
                <button type="button" :disabled="nativeBusy || !nativeSource" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('segment')">Segmentation map</button>
                <button type="button" :disabled="nativeBusy || !nativeSource" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('depth')">Metric depth (RGB)</button>
                <button type="button" :disabled="nativeBusy || !nativeSource" class="rounded border px-3 py-2 disabled:opacity-40" @click="runNative('normals')">Normal map</button>
                </div>
              </details>
              <label class="flex gap-2 items-center text-xs"><input type="checkbox" v-model="nativeUseToolPrompt" /> Use main Prompt as optional extra instructions for decomposition / geometry</label>
              <p class="text-xs text-gray-500 dark:text-gray-400">Layer, perception and upscale outputs are generative estimates, not pixel-exact extraction or measured 3D. Large outputs can exceed mobile memory. Hard Mask is in Edit Region. Select a single output from History to reuse it.</p>
            </details>
            <button v-if="canRegionEdit && resultImage && !loading && !errorMessage && !batchResults.length" type="button" class="mb-3 w-full rounded-lg bg-violet-600 px-4 py-2 font-medium text-white hover:bg-violet-700" @click="openRegionEditor">Edit Region</button>
            <details class="mb-3 rounded-lg border border-gray-300 p-2 dark:border-gray-700">
              <summary class="cursor-pointer text-sm font-medium">Local Studio · free</summary>
              <button type="button" :disabled="loading" class="mt-2 w-full rounded-lg bg-violet-600 px-4 py-3 font-medium text-white" @click="showMaskStudio=true">Open Mask Studio · free</button>
              <MaskStudio v-if="showMaskStudio" :initial="resultImage&&resultMimeType?{base64:resultImage,mimeType:resultMimeType}:undefined" @close="showMaskStudio=false"/>
              <button type="button" :disabled="loading" class="mt-2 w-full rounded-lg border border-violet-500 px-4 py-2 text-sm disabled:opacity-40" @click="showLocalPixelLock=!showLocalPixelLock">{{showLocalPixelLock?'Close':'Open'}} Local Pixel Lock recovery</button>
              <LocalPixelLock v-if="showLocalPixelLock"/>
              <button type="button" :disabled="loading" class="mt-2 w-full rounded-lg border border-violet-500 px-4 py-2 font-medium text-violet-600 dark:text-violet-300 disabled:opacity-40" @click="openLocalAssetLibrary = false; showLocalLayers = true">Open Local Layer Editor</button>
              <button type="button" :disabled="loading" class="mt-2 w-full rounded-lg border border-violet-500 px-4 py-2 text-sm disabled:opacity-40" @click="openLocalAssetLibrary = true; showLocalLayers = true">Open Asset Library</button>
            </details>
            <button v-if="resultImage && resultMimeType === 'image/png' && !loading" type="button" class="mb-3 w-full rounded-lg border border-violet-500 px-4 py-2 text-sm font-medium text-violet-600 dark:text-violet-300" @click="openLocalAssetLibrary = true; showLocalLayers = true">Save result to Asset Library</button>
            <ImageDisplay
              :image-base64="resultImage"
              :image-identity="resultIdentity"
              :image-mime-type="resultMimeType"
              :text-response="resultText"
              :error-message="errorMessage"
              :loading="loading"
              :usage="resultUsage"
              :download-format="downloadFormat"
              :batch-results="batchResults"
              :batch-progress="batchProgress"
              v-model:batch-size="config.batchSize"
              :model-id="config.model"
              :provider="selectedProvider"
              :generation-config="config"
              :can-add-reference="!referenceImagesBusy && inputImages.length < maxReferenceImages"
              :reference-limit="maxReferenceImages"
              :can-replace-references="!loading && !referenceImagesBusy && maxReferenceImages > 0"
              :reference-count="inputImages.length"
              @clear="regionBefore = null; regionLock = null; clearResult()"
              @add-reference="addResultToReferences"
              @replace-references="useResultAsOnlyReference"
              @extract-region="(base64,mimeType)=>extractSource={base64,mimeType}"
            />
            <RegionPixelLock v-if="regionLock && !loading && resultIdentity?.id === regionLock.id && resultImage === regionLock.edited.base64" :key="regionLock.id" :source="regionLock.source" :edited="regionLock.edited" :mask="regionLock.mask" :initial-protection="regionLock.protection" />
            <details v-if="regionBefore && !loading" class="mt-4 rounded-lg border border-gray-300 p-3 dark:border-gray-700">
              <summary class="cursor-pointer font-medium">Original before region edit</summary>
              <img :src="`data:${regionBefore.mimeType};base64,${regionBefore.base64}`" alt="Original before edit" class="mt-2 w-full rounded-lg" />
              <button v-if="canRegionEdit" type="button" class="mt-2 rounded-lg bg-violet-600 px-3 py-2 text-white" @click="regionSource = regionBefore">Edit original again</button>
            </details>
          </div>
        </div>
      </main>

      </div>

      <!-- Full-page model catalog -->
      <div
        v-if="catalogMounted"
        v-show="showModelCatalog"
        ref="catalogContainer"
        class="flex-1 min-h-0 min-w-0 bg-gray-50/60 dark:bg-gray-950 overflow-y-auto p-4 sm:p-6"
      >
        <ModelCatalogPanel
          :current-model="selectedModel"
          @back="closeModelCatalog"
          @select="handleCatalogSelect"
        />
      </div>

      <!-- Shared history browser: sidebar or full-page content -->
      <div
        v-show="showHistory && !historyFullPage"
        class="fixed inset-0 z-40 bg-black/40"
        aria-hidden="true"
        @click="closeHistory"
      />
      <aside
        ref="historyContainer"
        class="bg-white dark:bg-gray-900 min-h-0"
        :class="[
          historyFullPage
            ? 'absolute inset-0 p-4 sm:p-6'
            : 'fixed right-0 top-0 bottom-0 z-50 border-l border-gray-200 dark:border-gray-800 p-3 shadow-xl transition-transform duration-250 ease-out',
          !historyFullPage && !showHistory ? 'translate-x-full pointer-events-none' : '',
        ]"
        :style="historyFullPage ? undefined : { width: `min(${sidebarWidth}px, 100vw)` }"
        :inert="!showHistory"
        :aria-hidden="!showHistory"
      >
        <div
          v-if="!historyFullPage"
          class="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize z-10 hover:bg-violet-500/30 active:bg-violet-500/40 transition-colors"
          @mousedown.prevent="onSidebarResizeStart"
          @touchstart.prevent="onSidebarResizeTouchStart"
        />
        <HistoryPanel v-if="historyMounted" :active="showHistory" :full-page="historyFullPage" @open-full-page="openHistoryFullPage" @back="closeHistory" @select="handleHistorySelect" @select-batch="handleHistorySelectBatch" @toast="showToast" />
      </aside>
    </div>

    <!-- Toasts -->
    <div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
      <Toast
        v-for="toast in toasts"
        :key="toast.id"
        :message="toast.message"
        :type="toast.type"
        @close="toasts = toasts.filter((t) => t.id !== toast.id)"
      />
    </div>

    <!-- Footer -->
    <footer class="shrink-0 border-t border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 px-4 py-2 text-center text-xs text-gray-400 dark:text-gray-500">
      {{ t('poweredBy') }}
      <a href="https://vite.dev/" target="_blank" rel="noopener noreferrer" class="text-violet-500 hover:text-violet-600 dark:text-violet-400 dark:hover:text-violet-300">Vite</a>
      ·
      <a href="https://vuejs.org/" target="_blank" rel="noopener noreferrer" class="text-violet-500 hover:text-violet-600 dark:text-violet-400 dark:hover:text-violet-300">Vue</a>
      ·
      <a href="https://tailwindcss.com/" target="_blank" rel="noopener noreferrer" class="text-violet-500 hover:text-violet-600 dark:text-violet-400 dark:hover:text-violet-300">Tailwind CSS</a>
      ·
      <a href="https://headlessui.com/" target="_blank" rel="noopener noreferrer" class="text-violet-500 hover:text-violet-600 dark:text-violet-400 dark:hover:text-violet-300">Headless UI</a>
      ·
      <a href="./project-knowledge.html" target="_blank" rel="noopener noreferrer" class="font-medium text-violet-500 hover:text-violet-600 dark:text-violet-400 dark:hover:text-violet-300">Project Knowledge</a>
    </footer>

    <Teleport to="body">
      <div v-if="referenceToolsSource" class="fixed inset-0 z-[1100] flex items-center justify-center bg-black/75 p-3" role="dialog" aria-modal="true" aria-label="Reference image tools" @click.self="referenceToolsSource=null" @keydown.esc.stop="referenceToolsSource=null">
        <section class="flex max-h-[90dvh] w-full max-w-sm flex-col gap-2 overflow-y-auto rounded-xl bg-white p-3 text-gray-900 dark:bg-gray-900 dark:text-white">
          <header class="flex items-center justify-between gap-2"><h2 class="font-semibold">REF {{ selectedReferenceIndex + 1 }} · Image tools</h2><button type="button" autofocus class="min-h-10 rounded border px-3" @click="referenceToolsSource=null">Close ×</button></header>
          <img :src="'data:'+referenceToolsSource.mimeType+';base64,'+referenceToolsSource.base64" alt="Selected reference" class="mx-auto max-h-[35dvh] max-w-full rounded object-contain" />
          <button type="button" class="rounded bg-violet-600 px-3 py-3 text-left text-white" @click="useReferenceTool('extract')">Crop / Extract Region · free</button>
          <button type="button" :disabled="!canRegionEdit" class="rounded border border-violet-500 px-3 py-3 text-left disabled:opacity-40" @click="useReferenceTool('edit')">Edit selected reference · paid AI</button>
          <p v-if="!canRegionEdit" class="text-xs text-gray-500">Select Gemini Nano Banana 3 to use Edit Region.</p>
          <button type="button" class="rounded border px-3 py-3 text-left" @click="useReferenceTool('layers')">Local Layer Editor · free</button>
          <p class="text-xs text-gray-500 dark:text-gray-400">Crop creates a new image: add it as the next REF, replace this REF in place, or save it to your device. The source file is not modified. AI editing creates a separate result.</p>
          
        </section>
      </div>
    </Teleport>
    <LocalLayerEditor v-if="showLocalLayers" :open-library="openLocalAssetLibrary" :source="localLayerSource" :source-role="localLayerReference ? 'base' : 'layer'" :references="inputImages" :can-add-reference="inputImages.length < maxReferenceImages" @close="closeLocalLayers" @add-reference="addResultToReferences" />
    <ExtractRegion v-if="extractSource" :source="extractSource" :source-label="extractReferenceIndex >= 0 ? 'REF ' + (extractReferenceIndex + 1) : 'Current result'" :replace-reference-number="extractReferenceIndex >= 0 ? extractReferenceIndex + 1 : undefined" :next-reference-number="inputImages.length + 1" :smart-compression="autoResizeUploads" :can-add-reference="inputImages.length < maxReferenceImages" @close="extractSource=null" @reference="acceptExtractReference" />
    <RegionEditor v-if="regionSource" :source="regionSource" @close="regionSource = null" @apply="applyRegionEdit" />

    <!-- API Key Dialog -->
    <ApiKeyDialog :open="showApiKeyDialog" @close="showApiKeyDialog = false" />

    <!-- Aspect Ratio Suggestion Dialog -->
    <ReferenceImageResizeDialog :request="resizeRequest" @decide="decideResize" />
    <AspectRatioSuggestionDialog
      :open="showAspectRatioDialog && !referenceImagesBusy"
      :image-width="aspectRatioSuggestion.width"
      :image-height="aspectRatioSuggestion.height"
      :suggested-ratio="aspectRatioSuggestion.ratio"
      @apply="applyAspectRatioSuggestion"
      @close="showAspectRatioDialog = false"
    />
  </div>
</template>

<style scoped>
</style>

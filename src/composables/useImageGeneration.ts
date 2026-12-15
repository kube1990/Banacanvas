import { ref, shallowRef, computed } from 'vue'
import { useHistoryStore } from '../stores/history'
import { useGemini, BackgroundTerminalError, BackgroundCreateRejected } from './useGemini'
import { useApiKeyStore } from '../stores/apiKey'
import { GEMINI_NANO_BANANA_3_MODEL } from '../config/models'
import { fingerprintKey, listBackgroundJobs, putBackgroundJob, removeBackgroundJob, type BackgroundJob } from '../backgroundJobs'
import { useOpenRouter } from './useOpenRouter'
import { useVercelAI } from './useVercelAI'
import { useI18n } from './useI18n'
import { backfillHistoryDownloadNames, getHistoryImageIdentity, getImageDownloadName } from '../imageDownload'
import type { BatchResultItem, GenerationConfig, HistoryEntry, ImageIdentity, InputImage, Provider, ToastType, UsageInfo, GenerationResult, GenerationDiagnosticReport, GenerationReferenceDiagnostic } from '../types'
import { getReferenceDiagnostic, referenceBytes } from '../referenceUpload'
import { timeUiPhase } from '../uiProfiling'

export interface GenerationRequest {
  prompt: string
  config: GenerationConfig
  inputImages: InputImage[]
  referenceDiagnostics?: GenerationReferenceDiagnostic[]
}

interface ImageGenerationOptions {
  toast: (message: string, type: ToastType) => void
  notify: (success: boolean) => void
}

/** Runs single/batch generations across providers and owns the displayed result state. */
export function useImageGeneration({ toast, notify }: ImageGenerationOptions) {
  const historyStore = useHistoryStore()
  const apiKeyStore = useApiKeyStore()
  const { t } = useI18n()
  const providers = {
    gemini: useGemini(),
    openrouter: useOpenRouter(),
    vercel: useVercelAI(),
  } satisfies Record<Provider, unknown>

  const resultImage = ref<string | undefined>()
  const resultInteractionId = ref<string | undefined>()
  const resultIdentity = ref<ImageIdentity | undefined>()
  const resultMimeType = ref<string | undefined>()
  const resultText = ref<string | undefined>()
  const resultUsage = ref<UsageInfo | undefined>()
  const errorMessage = ref<string | null>(null)

  const batchResults = ref<BatchResultItem[]>([])
  const batchProgress = ref<{ current: number; total: number } | null>(null)
  const batchLoading = ref(false)
  let batchControllers: AbortController[] = []
  let userCancelled = false
  const singleRunning = shallowRef(false)
  const backgroundStatus = ref('')
  const generationTiming = shallowRef<Record<string, number | string>>({})
  function measure(name: string, value: number | string) {
    generationTiming.value = { ...generationTiming.value, [name]: typeof value === 'number' ? Math.round(value) : value }
  }
  // Epoch timestamps let the visible clock include Android suspension and page recovery.
  function stopTimer() {
    const start = generationTiming.value.startedAtEpochMs
    if (typeof start !== 'number' || generationTiming.value.attemptEndedAtEpochMs !== undefined) return
    const end = Date.now()
    generationTiming.value = { ...generationTiming.value, attemptEndedAtEpochMs: end, attemptElapsedMs: Math.max(0, end - start) }
  }
  const timingKey = (id: string) => 'banacanvas-background-clock:' + id
  function saveAcceptedClock(id: string) {
    try { localStorage.setItem(timingKey(id), JSON.stringify(generationTiming.value)) } catch { /* Optional timing only; task already saved in IndexedDB. */ }
  }
  function loadAcceptedClock(id: string): Record<string, number | string> {
    try {
      const raw = JSON.parse(localStorage.getItem(timingKey(id)) ?? '{}')
      const safe: Record<string, number | string> = {}
      for (const name of ['readyToMinimizeMs', 'persistAcceptedJobMs']) {
        if (typeof raw?.[name] === 'number' && Number.isFinite(raw[name]) && raw[name] >= 0) safe[name] = raw[name]
      }
      return safe
    } catch { return {} }
  }
  function clearAcceptedClock(id: string) {
    try { localStorage.removeItem(timingKey(id)) } catch { /* Optional timing only. */ }
  }
  let backgroundController: AbortController | undefined
  let activeBackground: BackgroundJob | undefined
  let activeKey = ''
  let recovering = false
  const historyWrites = shallowRef(0)
  const unsavedHistory = shallowRef<HistoryEntry[]>([])
  const lastSaveError = shallowRef('')
  const savingHistory = computed(() => historyWrites.value > 0)
  const historySaveError = computed(() => unsavedHistory.value.length > 0
    ? t('historySaveFailed', { count: unsavedHistory.value.length, error: lastSaveError.value })
    : null)

  const loading = computed(() => singleRunning.value || savingHistory.value || batchLoading.value
    || Object.values(providers).some((api) => api.loading.value))

  function clearResult() {
    resultImage.value = undefined
    resultInteractionId.value = undefined
    resultIdentity.value = undefined
    resultMimeType.value = undefined
    resultText.value = undefined
    resultUsage.value = undefined
    errorMessage.value = null
    batchResults.value = []
    batchProgress.value = null
    unsavedHistory.value = []
    lastSaveError.value = ''
  }

  function cancel(detach = false) {
    userCancelled = true
    const job = activeBackground
    const key = activeKey
    backgroundController?.abort()
    if (job?.interactionId && !detach) {
      backgroundStatus.value = 'Requesting cancellation…'
      void providers.gemini.cancelBackgroundImage(job.interactionId, key).then(() => {
        backgroundStatus.value = 'Cancellation requested. Checking saved task status…'
        void recoverBackgroundJobs()
      }).catch(() => { backgroundStatus.value = 'Cancellation not confirmed. Saved task will be checked on return.' })
    } else if (job && !detach) {
      backgroundStatus.value = 'Submission stopped before a task ID was confirmed. Do not assume the request was not charged.'
    }
    
    for (const api of Object.values(providers)) api.cancel()
    for (const c of batchControllers) {
      try { c.abort() } catch { /* ignore */ }
    }
    batchControllers = []
    batchLoading.value = false
    batchProgress.value = null
  }

  function describeSaveError(e: unknown) {
    return e instanceof Error && e.name === 'QuotaExceededError'
      ? t('historyStorageFull')
      : e instanceof Error ? e.message : String(e)
  }

  function describeReferences(request: GenerationRequest): GenerationReferenceDiagnostic[] {
    return request.referenceDiagnostics ?? request.inputImages.map((image, index) => ({
      ...getReferenceDiagnostic(image), reference: index + 1,
      currentBytes: referenceBytes(image.base64), mimeType: image.mimeType,
    }))
  }

  async function saveToHistory(request: GenerationRequest, result: { imageBase64: string; imageMimeType: string; textResponse?: string; usage?: UsageInfo; interactionId?: string }, identity: ImageIdentity, perImageTiming?: Record<string, number | string>) {
    const references = describeReferences(request)
    const { provider, model, imageSize, aspectRatio, thinkingLevel, googleSearch, googleImageSearch, batchSize, imageBackground } = request.config
    const report: GenerationDiagnosticReport = {
      version: 'generation-history-network-v2-jpeg95',
      settings: { provider, model, imageSize, aspectRatio, thinkingLevel, googleSearch, googleImageSearch, batchSize, imageBackground },
      references, referenceTotalBytes: references.reduce((sum, image) => sum + image.currentBytes, 0),
      timing: { ...generationTiming.value, ...perImageTiming, outcome: 'image received; saving' },
      outputBytes: referenceBytes(result.imageBase64), outputMimeType: result.imageMimeType,
      usage: result.usage ? { ...result.usage } : undefined,
    }
    const historyStart = performance.now()
    const entry = {
      ...identity,
      prompt: request.prompt,
      config: { ...request.config },
      imageBase64: result.imageBase64,
      imageMimeType: result.imageMimeType,
      inputImages: request.inputImages.map(({ base64, mimeType }) => ({ base64, mimeType })),
      textResponse: result.textResponse,
      diagnostics: report,
      ...(result.interactionId ? { interactionId: result.interactionId } : {}),
    }
    historyWrites.value++
    try {
      await historyStore.addEntry(entry)
      const savedAt = Date.now()
      const start = report.timing.startedAtEpochMs
      const finalReport = { ...report, timing: { ...report.timing, historySaveMs: Math.round(performance.now() - historyStart), ...(typeof start === 'number' ? { totalWallMs: Math.max(0, savedAt - start) } : {}), historySavedAtEpochMs: savedAt, outcome: 'completed' } }
      try { await historyStore.attachDiagnostics(identity.id, finalReport) } catch { toast('Image saved, but final diagnostic persistence failed. Export the visible report before reloading.', 'info') }
      return true
    } catch (e: unknown) {
      unsavedHistory.value = [...unsavedHistory.value, entry]
      lastSaveError.value = describeSaveError(e)
      return false
    } finally {
      historyWrites.value--
    }
  }

  /** Retry persistence only; generated images must never trigger another paid API call. */
  async function retrySaveHistory() {
    if (loading.value || unsavedHistory.value.length === 0) return
    historyWrites.value++
    try {
      for (const entry of unsavedHistory.value) {
        try {
          const retryStart = performance.now()
          await historyStore.addEntry(entry)
          if (entry.diagnostics) {
            const start = entry.diagnostics.timing.startedAtEpochMs
            const savedAt = Date.now()
            await historyStore.attachDiagnostics(entry.id, { ...entry.diagnostics, timing: { ...entry.diagnostics.timing, historyRetrySaveMs: Math.round(performance.now() - retryStart), historySavedAtEpochMs: savedAt, ...(typeof start === 'number' ? { totalWallMs: Math.max(0, savedAt - start) } : {}), outcome: 'completed after history retry' } }).catch(() => undefined)
          }
          // Multi-output jobs are removed only after every output is persisted.
          const jobs = await listBackgroundJobs().catch(() => [])
          for (const job of jobs) {
            if (job.outputCount && outputIds(job.id, job.outputCount).every(id => historyStore.entries.some(e => e.id === id))) {
              await removeBackgroundJob(job.id).catch(() => undefined)
              clearAcceptedClock(job.id)
            }
          }
          unsavedHistory.value = unsavedHistory.value.filter((pending) => pending !== entry)
        } catch (e: unknown) {
          lastSaveError.value = describeSaveError(e)
        }
      }
      toast(historySaveError.value ?? t('historySaveSuccess'), historySaveError.value ? 'error' : 'success')
    } finally {
      historyWrites.value--
    }
  }

  async function generate(request: GenerationRequest) {
    clearResult()
    userCancelled = false
    request = { ...request, referenceDiagnostics: describeReferences(request) }
    generationTiming.value = {
      startedAtEpochMs: Date.now(), model: request.config.model, provider: request.config.provider,
      referenceCount: request.inputImages.length,
      referenceBase64Chars: request.inputImages.reduce((sum, img) => sum + img.base64.length, 0),
      outcome: 'starting',
    }
    const batchSize = request.config.batchSize ?? 1
    try {
      if (batchSize <= 1 && request.config.provider === 'gemini' && request.config.model === GEMINI_NANO_BANANA_3_MODEL) {
        await runBackground(request)
      } else if (batchSize <= 1) await runSingle(request)
      else await runBatch(request, batchSize)
    } finally {
      if (userCancelled && generationTiming.value.outcome !== 'completed') measure('outcome', 'cancelled or detached locally')
      stopTimer()
    }
  }

  function outputIds(jobId: string, count: number) {
    return Array.from({ length: count }, (_, i) => count === 1 ? jobId : jobId + ':output:' + (i + 1))
  }

  // Stable output identities survive repeated GET recovery without duplicate history entries.
  async function persistOutputs(request: GenerationRequest, result: GenerationResult, timestamp: number, batchId: string, elapsedMs: number, recovered = false) {
    const outputs = result.images?.length ? result.images : [result]
    const ids = outputIds(batchId, outputs.length)
    resultImage.value = undefined
    resultIdentity.value = undefined
    resultMimeType.value = undefined
    resultInteractionId.value = undefined
    batchResults.value = []
    resultText.value = result.textResponse
    resultUsage.value = result.usage ? { ...result.usage, elapsedMs } : {
      promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, totalTokenCount: 0, elapsedMs,
    }
    let allSaved = true
    for (const [index, image] of outputs.entries()) {
      const identity = { id: ids[index]!, timestamp,
        batch: { id: batchId, timestamp, sequence: index + 1 },
        downloadName: getImageDownloadName(request.config, timestamp, index + 1) }
      const anchor = outputs.length === 1 ? result.interactionId : undefined
      if (outputs.length === 1) {
        resultImage.value = image.imageBase64
        resultMimeType.value = image.imageMimeType
        resultIdentity.value = identity
        resultInteractionId.value = anchor
      } else {
        batchResults.value = [...batchResults.value, { identity, imageBase64: image.imageBase64, imageMimeType: image.imageMimeType,
          textResponse: result.textResponse, usage: index === 0 ? result.usage : undefined, sharedUsage: index > 0 }]
      }
      if (recovered && historyStore.entries.some(entry => entry.id === identity.id)) continue
      const saved = await saveToHistory(request, { imageBase64: image.imageBase64, imageMimeType: image.imageMimeType,
        textResponse: result.textResponse, usage: index === 0 ? result.usage : undefined, interactionId: anchor }, identity)
      if (!saved) allSaved = false
    }
    return allSaved
  }

  async function finishBackground(job: BackgroundJob, key: string, signal: AbortSignal) {
    if (!job.interactionId) throw new Error('Task ID missing')
    const retrievalStart = performance.now()
    const result = await providers.gemini.resumeBackgroundImage(job.interactionId, job.config, key, signal, () => {
      backgroundStatus.value = 'Connection interrupted — reconnecting to the saved task…'
    })
    measure('retrievalWallMs', performance.now() - retrievalStart)
    measure('imageReceivedMs', Math.max(0, Date.now() - job.timestamp))
    const count = result.images?.length || 1
    // Persist the output count before writing images, so partial saves can be recovered by GET.
    job = { ...job, outputCount: count }
    await putBackgroundJob(job)
    const historyStart = performance.now()
    const saved = await persistOutputs(job, result, job.timestamp, job.id, Math.max(0, Date.now() - job.timestamp), true)
    measure('historySaveMs', performance.now() - historyStart)
    measure('totalWallMs', Date.now() - job.timestamp)
    measure('outcome', saved ? 'completed' : 'history save failed')
    if (saved) {
      await removeBackgroundJob(job.id)
      clearAcceptedClock(job.id)
      backgroundStatus.value = 'Generation completed — saved to History.'
      toast(backgroundStatus.value, 'success')
      try { notify(true) } catch { /* Notification must not affect saved result. */ }
    } else {
      backgroundStatus.value = 'Image received. History save failed; saved task retained for recovery.'
    }
  }

  async function runBackground(request: GenerationRequest) {
    singleRunning.value = true
    const controller = new AbortController()
    backgroundController = controller
    const key = apiKeyStore.geminiKey
    activeKey = key
    let job: BackgroundJob | undefined
    let submitted = false
    let idPersisted = false
    const startup = performance.now()
    generationTiming.value = { ...generationTiming.value, route: 'Interactions API (background)', model: request.config.model, referenceCount: request.inputImages.length, referenceBase64Chars: request.inputImages.reduce((sum, img) => sum + img.base64.length, 0), outcome: 'submitting' }
    try {
      if (!/^[\x21-\x7E]+$/.test(key)) throw new BackgroundCreateRejected('Invalid Gemini API key. No request sent.')
      const prepareStart = performance.now()
      job = {
        id: crypto.randomUUID(), timestamp: Number(generationTiming.value.startedAtEpochMs), prompt: request.prompt,
        config: { ...request.config }, inputImages: request.inputImages.map(image => ({ ...image })),
        referenceDiagnostics: request.referenceDiagnostics,
        keyFingerprint: await fingerprintKey(key), phase: 'submitting',
      }
      measure('prepareJobMs', performance.now() - prepareStart)
      activeBackground = job
      backgroundStatus.value = 'Submitting generation — keep Chrome open until the task ID is saved…'
      const persistStart = performance.now()
      await putBackgroundJob(job)
      measure('persistInputsMs', performance.now() - persistStart)
      if (controller.signal.aborted) { await removeBackgroundJob(job.id); return }
      submitted = true
      const id = await providers.gemini.createBackgroundImage(job.inputImages, job.prompt, job.config, key, controller.signal, measure)
      job = { ...job, interactionId: id, phase: 'accepted', timing: { ...generationTiming.value } }
      activeBackground = job
      const idSaveStart = performance.now()
      await putBackgroundJob(job)
      measure('persistAcceptedJobMs', performance.now() - idSaveStart)
      measure('readyToMinimizeMs', performance.now() - startup)
      measure('outcome', 'accepted')
      idPersisted = true
      saveAcceptedClock(job.id)
      backgroundStatus.value = 'Generation created — task ID saved. You can minimize Chrome.'
      toast(backgroundStatus.value, 'success')
      await finishBackground(job, key, controller.signal)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      measure('outcome', idPersisted ? 'retrieval interrupted or failed' : 'creation interrupted or failed')
      measure('wallUntilErrorMs', performance.now() - startup)
      if (job && (error instanceof BackgroundTerminalError || error instanceof BackgroundCreateRejected || !submitted)) {
        await removeBackgroundJob(job.id).catch(() => undefined)
      } else if (job && !job.interactionId) {
        await putBackgroundJob({ ...job, phase: 'unknown' }).catch(() => undefined)
      }
      if (!userCancelled) {
        backgroundStatus.value = job?.interactionId && !(error instanceof BackgroundTerminalError)
          ? idPersisted ? 'Task saved — will check again when Chrome returns online or becomes visible.' : 'Google returned task ID ' + job.interactionId + ', but local saving failed. Keep Chrome open; automatic recovery is not confirmed.'
          : submitted && !job?.interactionId && !(error instanceof BackgroundCreateRejected)
            ? 'Submission outcome unknown — no automatic retry. Check billing before starting again.'
            : message
        errorMessage.value = message
        toast(backgroundStatus.value, 'error')
      }
    } finally {
      activeBackground = undefined
      activeKey = ''
      backgroundController = undefined
      singleRunning.value = false
    }
  }

  async function recoverBackgroundJobs() {
    if (recovering || loading.value || !/^[\x21-\x7E]+$/.test(apiKeyStore.geminiKey) || document.visibilityState === 'hidden') return
    recovering = true
    singleRunning.value = true
    userCancelled = false
    const controller = new AbortController()
    backgroundController = controller
    const key = apiKeyStore.geminiKey
    activeKey = key
    try {
      const fingerprint = await fingerprintKey(key)
      const jobs = (await timeUiPhase('background.listSavedJobs', listBackgroundJobs)).filter(job => job.keyFingerprint === fingerprint)
      if (!jobs.length) return
      await historyStore.init()
      for (const job of jobs) {
        if (controller.signal.aborted) break
        if (job.outputCount && outputIds(job.id, job.outputCount).every(id => historyStore.entries.some(entry => entry.id === id))) {
          await removeBackgroundJob(job.id)
          clearAcceptedClock(job.id)
          continue
        }
        if (!job.interactionId) {
          backgroundStatus.value = 'A previous submission has no confirmed task ID. It was not retried automatically.'
          continue
        }
        activeBackground = job
        generationTiming.value = { ...(job.timing ?? {}), ...loadAcceptedClock(job.id), startedAtEpochMs: job.timestamp, route: 'Interactions API (recovered)', model: job.config.model, referenceCount: job.inputImages.length, referenceBase64Chars: job.inputImages.reduce((sum, img) => sum + img.base64.length, 0), outcome: 'recovering' }
        backgroundStatus.value = 'Recovering saved generation…'
        errorMessage.value = null
        try {
          await finishBackground(job, key, controller.signal)
        } catch (error) {
          if (error instanceof BackgroundTerminalError) {
            await removeBackgroundJob(job.id).catch(() => undefined)
            backgroundStatus.value = error.message
            toast(error.message, 'error')
          } else if (!controller.signal.aborted) {
            backgroundStatus.value = 'Saved generation could not be retrieved yet. Will check again on return.'
          }
          measure('outcome', error instanceof BackgroundTerminalError ? 'terminal error' : 'retrieval interrupted')
        } finally {
          stopTimer()
        }
      }
    } catch {
      if (!controller.signal.aborted) backgroundStatus.value = 'Could not read saved background tasks.'
    } finally {
      activeBackground = undefined
      activeKey = ''
      backgroundController = undefined
      singleRunning.value = false
      recovering = false
    }
  }

  async function runSingle(request: GenerationRequest) {
    singleRunning.value = true
    measure('route', 'single request')
    measure('outcome', 'running')
    const api = providers[request.config.provider]
    try {
      const startTime = performance.now()
      const result = request.inputImages.length > 0
        ? await api.editImage(request.inputImages, request.prompt, request.config)
        : await api.generateImage(request.prompt, request.config)
      const elapsedMs = Math.round(performance.now() - startTime)
      measure('apiWallMs', elapsedMs)
      measure('imageReceivedMs', Math.max(0, Date.now() - Number(generationTiming.value.startedAtEpochMs)))

      const timestamp = Date.now()
      const saveStart = performance.now()
      const saved = await persistOutputs(request, result, timestamp, crypto.randomUUID(), elapsedMs)
      measure('historySaveMs', performance.now() - saveStart)
      measure('outcome', saved ? 'completed' : 'history save failed')

      if (userCancelled) return
      toast(historySaveError.value ?? t('imageGenerated'), historySaveError.value ? 'info' : 'success')
      notify(true)
    } catch (e: unknown) {
      if (userCancelled) return
      measure('outcome', 'error')
      const msg = e instanceof Error ? e.message : String(e)
      errorMessage.value = msg
      toast(msg, 'error')
      notify(false)
    } finally {
      singleRunning.value = false
    }
  }

  async function runBatch(request: GenerationRequest, batchSize: number) {
    const api = providers[request.config.provider]
    batchLoading.value = true
    measure('route', 'batch request')
    measure('outcome', 'running')
    batchProgress.value = { current: 0, total: batchSize }
    batchControllers = []
    const startTime = performance.now()
    const batchTimestamp = Date.now()
    const batchId = crypto.randomUUID()
    try {
      const runOne = async (_: unknown, index: number) => {
        const oneStart = performance.now()
        const ac = new AbortController()
        batchControllers.push(ac)
        try {
          const result = request.inputImages.length > 0
            ? await api.editImage(request.inputImages, request.prompt, request.config, ac.signal)
            : await api.generateImage(request.prompt, request.config, ac.signal)

          const outputs = result.images?.length ? result.images : [result]
          for (const [outputIndex, image] of outputs.entries()) {
            const sequence = outputIndex === 0 ? index + 1 : batchSize + index * 1000 + outputIndex
            const identity = {
              id: crypto.randomUUID(), timestamp: Date.now(),
              batch: { id: batchId, timestamp: batchTimestamp, sequence },
              downloadName: getImageDownloadName(request.config, batchTimestamp, sequence),
            }
            const imageResult = { imageBase64: image.imageBase64, imageMimeType: image.imageMimeType,
              textResponse: result.textResponse, usage: outputIndex === 0 ? result.usage : undefined }
            batchResults.value = [...batchResults.value, { identity, ...imageResult, sharedUsage: outputIndex > 0 }]
            await saveToHistory(request, imageResult, identity, { apiWallMs: Math.round(performance.now() - oneStart), imageReceivedMs: Math.max(0, Date.now() - Number(generationTiming.value.startedAtEpochMs)), batchSequence: sequence })
          }
        } catch (e: unknown) {
          const msg = e instanceof Error ? e.message : String(e)
          batchResults.value = [...batchResults.value, { error: msg }]
        } finally {
          if (batchProgress.value) {
            batchProgress.value = { ...batchProgress.value, current: batchProgress.value.current + 1 }
          }
        }
      }

      await Promise.allSettled(Array.from({ length: batchSize }, runOne))

      resultUsage.value = aggregateUsage(batchResults.value, Math.round(performance.now() - startTime))

      if (userCancelled) return

      const successCount = batchResults.value.filter((r) => r.imageBase64 && !r.sharedUsage).length
      measure('successfulImages', successCount)
      measure('outcome', historySaveError.value ? 'history save failed' : successCount === batchSize ? 'completed' : successCount > 0 ? 'partial' : 'error')
      const message = t('batchComplete').replace('{success}', String(successCount)).replace('{total}', String(batchSize))
      if (historySaveError.value) toast(historySaveError.value, 'error')
      if (successCount === batchSize) {
        toast(message, 'success')
        notify(true)
      } else if (successCount > 0) {
        toast(message, 'info')
        notify(true)
      } else {
        toast(message, 'error')
        notify(false)
      }
    } finally {
      batchLoading.value = false
      batchControllers = []
    }
  }

  /** Display one history entry as a single result, or several as a batch gallery. */
  function showHistoryEntries(entries: HistoryEntry[]) {
    clearResult()
    let selected = entries
    if (entries.some((entry) => !entry.downloadName && !entry.batch)) {
      // Use the whole history even when selecting just one image from an old batch.
      const allEntries = new Map(historyStore.entries.map((entry) => [entry.id, entry]))
      for (const entry of entries) if (!allEntries.has(entry.id)) allEntries.set(entry.id, entry)
      const restored = new Map(backfillHistoryDownloadNames([...allEntries.values()]).map((entry) => [entry.id, entry]))
      selected = entries.map((entry) => restored.get(entry.id)!)
    }
    if (selected.length === 1) {
      const [entry] = selected
      resultImage.value = entry.imageBase64
      resultInteractionId.value = entry.interactionId
      resultIdentity.value = getHistoryImageIdentity(entry)
      resultMimeType.value = entry.imageMimeType
      resultText.value = entry.textResponse
      return
    }
    batchResults.value = selected.map((e) => ({
      identity: getHistoryImageIdentity(e),
      imageBase64: e.imageBase64,
      imageMimeType: e.imageMimeType,
      textResponse: e.textResponse,
    }))
  }

  return {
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
    historySaveError,
    savingHistory,
    retrySaveHistory,
    batchResults,
    batchProgress,
    generate,
    cancel,
    clearResult,
    showHistoryEntries,
  }
}

function aggregateUsage(results: BatchResultItem[], elapsedMs: number): UsageInfo {
  const usage: UsageInfo = { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 0, totalTokenCount: 0, estimatedCost: 0, elapsedMs }
  for (const r of results) {
    if (r.sharedUsage) continue
    if (r.usage) {
      usage.promptTokenCount += r.usage.promptTokenCount
      usage.candidatesTokenCount += r.usage.candidatesTokenCount
      usage.thoughtsTokenCount += r.usage.thoughtsTokenCount
      usage.totalTokenCount += r.usage.totalTokenCount
      usage.estimatedCost = usage.estimatedCost != null && r.usage.estimatedCost != null
        ? usage.estimatedCost + r.usage.estimatedCost
        : undefined
    } else if (r.imageBase64) {
      usage.estimatedCost = undefined
    }
  }
  return usage
}

import { toRaw } from 'vue'
import type { InputImage } from './types'

export interface ReferencePreview { width: number; height: number; thumbnail: string }
type Job = { file: File; autoResizePng?: boolean } | { base64: string; mimeType: string; optimizeMax?: number }
type Reply = { importedBlob?: Blob; id: number; base64?: string; preview: ReferencePreview; error?: string; originalWidth?: number; originalHeight?: number; outputBytes?: number; outputMimeType?: string; timings?: Record<string, number> }
export interface ReferenceDiagnostic {
  originalWidth?: number
  originalHeight?: number
  width: number
  height: number
  originalBytes: number
  outputBytes: number
  mimeType: string
  totalMs: number
  autoResize: boolean
  path: 'worker' | 'fallback'
  stages?: Record<string, number>
}
export function referenceBytes(base64: string): number {
  return Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
}
const diagnostics = new WeakMap<InputImage, ReferenceDiagnostic>()
export function getReferenceDiagnostic(image: InputImage) { return diagnostics.get(toRaw(image)) }
const previews = new WeakMap<InputImage, Promise<ReferencePreview>>()
let worker: Worker | undefined
let sequence = 0
let queue: Promise<unknown> = Promise.resolve()

function runWorker(job: Job): Promise<Reply> {
  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      reject(new Error('Worker image processing unavailable')); return
    }
    const active = worker ??= new Worker(new URL('./referenceUpload.worker.js', import.meta.url), { type: 'module' })
    const id = ++sequence
    const cleanup = () => {
      clearTimeout(timer)
      active.onmessage = active.onerror = active.onmessageerror = null
    }
    const fail = (error: unknown) => {
      cleanup()
      active.terminate()
      if (worker === active) worker = undefined
      reject(error)
    }
    const timer = setTimeout(() => fail(new Error('Image worker timed out')), 30000)
    active.onerror = active.onmessageerror = () => fail(new Error('Image worker failed'))
    active.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.id !== id) return
      if (data.error) { fail(new Error(data.error)); return }
      cleanup()
      if ('file' in job) {
        active.terminate()
        if (worker === active) worker = undefined
      }
      resolve(data)
    }
    try { active.postMessage({ id, ...job }) } catch (error) { fail(error) }
  })
}

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error('Image read failed'))
    reader.readAsDataURL(blob)
  })
}

// Compatibility fallback: optionally resize the local PNG, otherwise retain the original bytes.
async function fallback(job: Job): Promise<Reply> {
  const file = 'file' in job ? job.file : undefined
  const url = file ? URL.createObjectURL(file) : 'base64' in job ? `data:${job.mimeType};base64,${job.base64}` : ''
  const source = new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      source.onload = () => resolve()
      source.onerror = () => reject(new Error('Image decode failed'))
      source.src = url
    })
    const originalWidth = source.naturalWidth, originalHeight = source.naturalHeight
    let width = originalWidth, height = originalHeight
    let payload: Blob | undefined = file
    let display: CanvasImageSource = source
    if ('file' in job && job.autoResizePng && job.file.type === 'image/png' && Math.max(width, height) > 1600) {
      const ratio = 1600 / Math.max(width, height)
      width = Math.max(1, Math.floor(width * ratio))
      height = Math.max(1, Math.floor(height * ratio))
      const resized = document.createElement('canvas')
      resized.width = width
      resized.height = height
      const context = resized.getContext('2d')
      if (!context) throw new Error('Resize canvas unavailable')
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'
      context.drawImage(source, 0, 0, width, height)
      source.src = ''
      let opaque = true
      for (let y = 0; opaque && y < height; y += 64) {
        const rgba = context.getImageData(0, y, width, Math.min(64, height - y)).data
        for (let i = 3; i < rgba.length; i += 4) {
          if (rgba[i] !== 255) { opaque = false; break }
        }
      }
      if (opaque) {
        const jpeg = await new Promise<Blob | null>(resolve => resized.toBlob(resolve, 'image/jpeg', 0.95))
        if (jpeg?.type === 'image/jpeg' && jpeg.size < job.file.size) payload = jpeg
      }
      if (payload === file) {
        payload = await new Promise<Blob>((resolve, reject) => resized.toBlob(blob => blob?.type === 'image/png' ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'))
      }
      display = resized
    }
    const scale = Math.min(1, 160 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Thumbnail canvas unavailable')
    ctx.drawImage(display, 0, 0, canvas.width, canvas.height)
    if (display instanceof HTMLCanvasElement) display.width = display.height = 0
    const thumbnail = canvas.toDataURL('image/png')
    canvas.width = canvas.height = 0
    const original = payload ? await readDataUrl(payload) : undefined
    return { id: 0, base64: original?.slice(original.indexOf(',') + 1), preview: { width, height, thumbnail }, originalWidth, originalHeight, outputBytes: payload?.size, outputMimeType: payload?.type }
  } finally {
    source.onload = source.onerror = null
    source.src = ''
    if (file) URL.revokeObjectURL(url)
  }
}

// Bound the main-thread path as well. One stalled decoder must not block later imports.
function withDeadline<T>(task: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Reference processing timed out')), 30000)
    task.then(value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) })
  })
}

// Some Android document providers return an empty or generic MIME type.
async function identifyImage(file: File): Promise<File> {
  if (!file.size) throw new Error('Empty file')
  if (file.type.startsWith('image/') && file.type !== 'image/*') return file
  const bytes = new Uint8Array(await withDeadline(file.slice(0, 12).arrayBuffer()))
  const sig = String.fromCharCode(...bytes)
  let type = ''
  if (sig.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png'
  else if (sig.startsWith('\xff\xd8\xff')) type = 'image/jpeg'
  else if (sig.startsWith('RIFF') && sig.slice(8) === 'WEBP') type = 'image/webp'
  else if (/^GIF8[79]a/.test(sig)) type = 'image/gif'
  else if (/^....ftypavi[fs]/s.test(sig)) type = 'image/avif'
  if (!type) throw new Error('Unknown image format')
  return new File([file], file.name, { type, lastModified: file.lastModified })
}

function prepare(job: Job) {
  const result = queue.then(async () => {
    try { return await runWorker(job) } catch { return withDeadline(fallback(job)) }
  })
  queue = result.catch(() => undefined)
  return result
}

export async function prepareReferenceFile(file: File, autoResizePng = false): Promise<InputImage> {
  const start = performance.now()
  file = await identifyImage(file)
  const reply = await prepare({ file, autoResizePng })
  if (reply.importedBlob) {
    const startRead = performance.now()
    const raw = await withDeadline(readDataUrl(reply.importedBlob))
    reply.base64 = raw.slice(raw.indexOf(',') + 1)
    if (reply.timings) reply.timings.readMs = Math.round(performance.now() - startRead)
  }
  if (!reply.base64) throw new Error('Image read failed')
  const image = { id: crypto.randomUUID(), base64: reply.base64, mimeType: reply.outputMimeType || file.type }
  previews.set(image, Promise.resolve(reply.preview))
  diagnostics.set(image, { originalWidth: reply.originalWidth, originalHeight: reply.originalHeight, width: reply.preview.width, height: reply.preview.height, originalBytes: file.size, outputBytes: reply.outputBytes ?? referenceBytes(image.base64), mimeType: image.mimeType, totalMs: Math.round(performance.now() - start), autoResize: autoResizePng, path: reply.id === 0 ? 'fallback' : 'worker', stages: reply.timings })
  return image
}

export function getReferencePreview(image: InputImage): Promise<ReferencePreview> {
  const key = toRaw(image)
  const cached = previews.get(key)
  if (cached) return cached
  const pending = prepare({ base64: key.base64, mimeType: key.mimeType }).then(result => result.preview)
  void pending.catch(() => { if (previews.get(key) === pending) previews.delete(key) })
  previews.set(key, pending)
  return pending
}

// A timeout also allows imports in background tabs, where animation frames may be paused.
export function allowFeedbackPaint(): Promise<void> {
  return new Promise(resolve => {
    let first = 0, second = 0
    const finish = () => {
      clearTimeout(timer)
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
      resolve()
    }
    const timer = setTimeout(finish, 100)
    first = requestAnimationFrame(() => { second = requestAnimationFrame(finish) })
  })
}

export type ReferenceQuality = 'original' | 'detail' | 'smart'
export type RegionReferenceQuality = ReferenceQuality | 'compact4k'
const requestCopies = new WeakMap<InputImage, Map<number, Promise<InputImage>>>()

/** Explicit request copies; the workspace continues to hold original bytes. */
export function optimizeReferenceForRequest(image: InputImage, quality: RegionReferenceQuality): Promise<InputImage> {
  const key = toRaw(image)
  if (quality === 'original' || !['image/png', 'image/jpeg', 'image/webp'].includes(key.mimeType)) return Promise.resolve(key)
  const max = quality === 'compact4k' ? 4096 : quality === 'detail' ? 2048 : 1600
  let entries = requestCopies.get(key)
  if (!entries) { entries = new Map(); requestCopies.set(key, entries) }
  const cached = entries.get(max)
  if (cached) return cached
  // Do not fall back to a heavy main-thread conversion on mobile. Failure is explicit.
  const job = queue.then(() => runWorker({ base64: key.base64, mimeType: key.mimeType, optimizeMax: max }))
  queue = job.catch(() => undefined)
  const pending = job.then(reply => {
    if (!reply.base64 || !reply.outputMimeType) return key
    const copy = { ...key, base64: reply.base64, mimeType: reply.outputMimeType }
    previews.set(copy, Promise.resolve(reply.preview))
    diagnostics.set(copy, {
      originalWidth: reply.originalWidth, originalHeight: reply.originalHeight,
      width: reply.preview.width, height: reply.preview.height,
      originalBytes: referenceBytes(key.base64), outputBytes: referenceBytes(copy.base64),
      mimeType: copy.mimeType, totalMs: Math.round(Object.values(reply.timings ?? {}).reduce((a,b) => a+b, 0)),
      autoResize: true, path: 'worker', stages: reply.timings,
    })
    return copy
  }).catch(error => { entries!.delete(max); throw error })
  entries.set(max, pending)
  return pending
}

import { toRaw } from 'vue'
import type { InputImage } from './types'

export interface ReferencePreview { width: number; height: number; thumbnail: string }
type Job = { file: File } | { base64: string; mimeType: string }
type Reply = { id: number; base64?: string; preview: ReferencePreview; error?: string }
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

// Compatibility fallback: only the tiny preview canvas is encoded. The original bytes are retained.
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
    const width = source.naturalWidth, height = source.naturalHeight
    const scale = Math.min(1, 160 / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Thumbnail canvas unavailable')
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
    const thumbnail = canvas.toDataURL('image/png')
    canvas.width = canvas.height = 0
    const original = file ? await readDataUrl(file) : undefined
    return { id: 0, base64: original?.slice(original.indexOf(',') + 1), preview: { width, height, thumbnail } }
  } finally {
    source.onload = source.onerror = null
    source.src = ''
    if (file) URL.revokeObjectURL(url)
  }
}

function prepare(job: Job) {
  const result = queue.then(async () => {
    try { return await runWorker(job) } catch { return fallback(job) }
  })
  queue = result.catch(() => undefined)
  return result
}

export async function prepareReferenceFile(file: File): Promise<InputImage> {
  const reply = await prepare({ file })
  if (!reply.base64) throw new Error('Image read failed')
  const image = { id: crypto.randomUUID(), base64: reply.base64, mimeType: file.type }
  previews.set(image, Promise.resolve(reply.preview))
  return image
}

export function getReferencePreview(image: InputImage): Promise<ReferencePreview> {
  const key = toRaw(image)
  const cached = previews.get(key)
  if (cached) return cached
  const pending = prepare({ base64: key.base64, mimeType: key.mimeType }).then(result => result.preview)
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

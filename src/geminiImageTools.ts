import type { GenerationConfig, InputImage, GeneratedImage } from './types'
import { GEMINI_NANO_BANANA_3_MODEL } from './config/models'

/** Opt-in native background controls; Auto retains the existing request route. */
export function usesNativeBackground(config: GenerationConfig): boolean {
  return config.provider === 'gemini' && config.model === GEMINI_NANO_BANANA_3_MODEL &&
    (config.imageBackground === 'transparent' || config.imageBackground === 'opaque')
}

export function isNativeStudio(config: GenerationConfig): boolean {
  return config.provider === 'gemini' && config.model === GEMINI_NANO_BANANA_3_MODEL &&
    Boolean(config.nativePng || config.nativeSession || config.nativeTask)
}

/** History settings must never silently resume a paid/stored server interaction. */
export function withoutNativeStudio(config: GenerationConfig): GenerationConfig {
  const { nativePng: _png, nativeSession: _session, previousInteractionId: _parent,
    nativeTask: _task, nativeOutputSize: _size, ...rest } = config
  return rest
}

export function interactionImageFormat(config: GenerationConfig) {
  if (isNativeStudio(config) && config.nativeTask === 'upscale') return {
    type: 'image' as const, mime_type: 'image/png', image_size: config.nativeOutputSize ?? '2K',
  }
  if (isNativeStudio(config) && config.nativeTask === 'mask') return {
    type: 'image' as const, mime_type: 'image/png', image_size: '2K',
  }
  if (isNativeStudio(config) && config.nativeTask === 'perception') return {
    type: 'image' as const, mime_type: 'image/png', image_size: '2K',
  }
  return {
    type: 'image' as const,
    aspect_ratio: config.aspectRatio ?? '1:1',
    image_size: config.imageSize ?? '1K',
    ...(isNativeStudio(config) && (config.nativePng || config.nativeTask) ? { mime_type: 'image/png' } : {}),
    ...(usesNativeBackground(config) ? {
      background: config.imageBackground,
      ...(config.imageBackground === 'transparent' ? { mime_type: 'image/png' } : {}),
    } : {}),
  }
}

/** Use the existing v1beta REST route to avoid an SDK upgrade. No automatic fallback. */
export function buildInteractionRequest(images: InputImage[], prompt: string, config: GenerationConfig) {
  const native = isNativeStudio(config)
  const task = native ? config.nativeTask : undefined
  const session = native && config.nativeSession === true
  if (native && (config.batchSize ?? 1) !== 1) throw new Error('Native Studio uses one request at a time.')
  if (session && task) throw new Error('Run native tools separately from a stored session.')
  if (config.previousInteractionId && !session) throw new Error('Previous interaction requires an explicit session.')
  if (session && config.previousInteractionId && images.length) throw new Error('Continue with text only; start a new session to change references.')
  if (task && (config.googleSearch || config.googleImageSearch)) throw new Error('Native tools require search OFF.')
  if (task === 'mask') {
    if (images.length !== 2 || images.some(i => i.mimeType !== 'image/png')) throw new Error('Hard mask requires exactly two matching PNGs.')
    const base = readPngHeader(images[0]!.base64), mask = readPngHeader(images[1]!.base64)
    if (!base || !mask || base.width !== mask.width || base.height !== mask.height || Math.min(base.width, base.height) < 512 || Math.max(base.width, base.height) > 2048) {
      throw new Error('Hard mask requires matching PNG dimensions, each side 512–2048 pixels in this editor.')
    }
  }
  if ((task === 'upscale' || task === 'decompose' || task === 'perception') && images.length !== 1) throw new Error('Select exactly one source image.')
  if (task !== 'upscale' && !prompt.trim()) throw new Error('Enter an instruction.')
  const searchTypes = [
    ...(config.googleSearch ? ['web_search'] : []),
    ...(config.googleImageSearch ? ['image_search'] : []),
  ]
  const imageBlocks = images.map(img => ({ type: 'image', mime_type: img.mimeType, data: img.base64 }))
  // Gemini Developer API v1beta uses flat image blocks with annotations.
  const input = task === 'mask' ? [
    ...imageBlocks.map((img, i) => ({ ...img, annotations: [{ type: 'image_metadata', reference_type: i === 0 ? 'base_image' : 'mask' }] })),
    { type: 'text', text: prompt },
  ] : task === 'upscale' ? imageBlocks
    : task === 'decompose' || task === 'perception' ? [...imageBlocks, { type: 'text', text: prompt }]
    : [{ type: 'text', text: prompt }, ...imageBlocks]
  const generationConfig = {
    ...(config.thinkingLevel && task !== 'upscale' ? { thinking_level: config.thinkingLevel.toLowerCase() } : {}),
    ...(task === 'upscale' ? { image_config: { task: 'upscale' } } : {}),
  }
  return {
    model: config.model, input,
    ...(task === 'mask' ? { response_modalities: ['text', 'image'] } : {}),
    ...(searchTypes.length ? { tools: [{ type: 'google_search', search_types: searchTypes }] } : {}),
    response_format: interactionImageFormat(config),
    ...(Object.keys(generationConfig).length ? { generation_config: generationConfig } : {}),
    store: session,
    ...(session && config.previousInteractionId ? { previous_interaction_id: config.previousInteractionId } : {}),
  }
}

/** Preserve final model output blocks, never intermediate thought images. */
export function collectInteractionImages(steps: unknown): GeneratedImage[] {
  if (!Array.isArray(steps)) return []
  const outputs: GeneratedImage[] = []
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue
    for (const block of step.content) {
      if (block?.type === 'image' && typeof block.data === 'string' && block.data) {
        // Trust explicit MIME only if present; inspect signatures for unlabeled PNG/JPEG.
        const mime = typeof block.mime_type === 'string' && block.mime_type
          ? block.mime_type : block.data.startsWith('iVBORw0KGgo') ? 'image/png'
          : block.data.startsWith('/9j/') ? 'image/jpeg' : 'application/octet-stream'
        outputs.push({ imageBase64: block.data, imageMimeType: mime })
      }
    }
  }
  return outputs
}

/** Inspect the actual PNG header instead of trusting the response MIME label. */
export function readPngHeader(base64: string) {
  try {
    const bytes = Uint8Array.from(atob(base64.slice(0, 44)), c => c.charCodeAt(0))
    if (bytes.length < 33 || ![137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return null
    const view = new DataView(bytes.buffer)
    if (view.getUint32(8) !== 13 || String.fromCharCode(...bytes.slice(12,16)) !== 'IHDR') return null
    const width = view.getUint32(16), height = view.getUint32(20)
    if (!width || !height) return null
    return { width, height, bitDepth: bytes[24], colorType: bytes[25] }
  } catch { return null }
}

/** Check decoded alpha pixels without altering the original output. */
export async function transparencyDiagnostics(base64: string, mimeType: string): Promise<string[]> {
  const header = readPngHeader(base64)
  if (!header) return ['Transparency validation: FAILED — output is not a recognizable PNG. Original output retained.']
  const notes = [
    'PNG header: ' + header.width + ' × ' + header.height + ', color type ' + header.colorType + ', bit depth ' + header.bitDepth,
    'Reported MIME: ' + mimeType,
  ]
  if (header.colorType !== 6) notes.push('RGBA validation: non-RGBA PNG (color type is not 6).')
  if (mimeType !== 'image/png') notes.push('MIME mismatch: PNG bytes with a different reported MIME.')
  let bitmap: ImageBitmap | undefined
  let canvas: HTMLCanvasElement | undefined
  try {
    if (header.width * header.height > 32_000_000) return [...notes, 'Alpha pixel validation skipped: image exceeds safety limit.']
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = Math.min(64, bitmap.height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('Canvas unavailable')
    let transparent = false, visible = false
    for (let y = 0; y < bitmap.height && !(transparent && visible); y += canvas.height) {
      const h = Math.min(canvas.height, bitmap.height - y)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bitmap, 0, y, bitmap.width, h, 0, 0, bitmap.width, h)
      const pixels = ctx.getImageData(0, 0, bitmap.width, h).data
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] < 255) transparent = true
        if (pixels[i] > 0) visible = true
        if (transparent && visible) break
      }
    }
    notes.push(transparent && visible && header.colorType === 6 && mimeType === 'image/png'
      ? 'Transparency validation: PASS — RGBA PNG with non-opaque and visible pixels.'
      : 'Transparency validation: FAILED — expected RGBA PNG with both non-opaque and visible pixels. Original output retained.')
  } catch {
    notes.push('Transparency validation: not confirmed — browser could not decode or inspect pixels. Original output retained.')
  } finally {
    bitmap?.close()
    if (canvas) canvas.width = canvas.height = 0
  }
  return notes
}

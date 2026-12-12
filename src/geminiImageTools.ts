import type { GenerationConfig } from './types'
import { GEMINI_NANO_BANANA_3_MODEL } from './config/models'

/** Opt-in native background controls; Auto retains the existing request route. */
export function usesNativeBackground(config: GenerationConfig): boolean {
  return config.provider === 'gemini' && config.model === GEMINI_NANO_BANANA_3_MODEL &&
    (config.imageBackground === 'transparent' || config.imageBackground === 'opaque')
}

export function interactionImageFormat(config: GenerationConfig) {
  return {
    type: 'image' as const,
    aspect_ratio: config.aspectRatio ?? '1:1',
    image_size: config.imageSize ?? '1K',
    ...(usesNativeBackground(config) ? {
      background: config.imageBackground,
      ...(config.imageBackground === 'transparent' ? { mime_type: 'image/png' } : {}),
    } : {}),
  }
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

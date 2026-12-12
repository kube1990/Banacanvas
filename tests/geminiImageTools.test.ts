import { describe, expect, it } from 'vitest'
import { interactionImageFormat, usesNativeBackground, readPngHeader } from '../src/geminiImageTools'
import type { GenerationConfig } from '../src/types'

const config: GenerationConfig = { provider: 'gemini', model: 'gemini-nano-banana-3', aspectRatio: '4:3', imageSize: '2K' }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X4ioAAAAASUVORK5CYII='

describe('Nano Banana 3 image tools', () => {
  it('keeps the existing route for auto and unset backgrounds', () => {
    for (const imageBackground of [undefined, 'auto'] as const) {
      const c = { ...config, imageBackground }
      expect(usesNativeBackground(c)).toBe(false)
      expect(interactionImageFormat(c)).toEqual({ type: 'image', aspect_ratio: '4:3', image_size: '2K' })
    }
  })
  it('requests native transparent PNG for the direct Gemini model', () => {
    const c = { ...config, imageBackground: 'transparent' as const }
    expect(usesNativeBackground(c)).toBe(true)
    expect(interactionImageFormat(c)).toEqual({ type: 'image', aspect_ratio: '4:3', image_size: '2K', background: 'transparent', mime_type: 'image/png' })
  })
  it('supports opaque background without forcing an output MIME type', () => {
    const c = { ...config, imageBackground: 'opaque' as const }
    expect(usesNativeBackground(c)).toBe(true)
    expect(interactionImageFormat(c)).toEqual({ type: 'image', aspect_ratio: '4:3', image_size: '2K', background: 'opaque' })
  })
  it('does not send these options to Nano Banana 2.1 or another provider', () => {
    for (const c of [
      { ...config, model: 'gemini-nano-banana-2.1', imageBackground: 'transparent' as const },
      { ...config, provider: 'openrouter' as const, imageBackground: 'transparent' as const },
    ]) {
      expect(usesNativeBackground(c)).toBe(false)
      expect(interactionImageFormat(c)).not.toHaveProperty('background')
    }
  })
  it('reads PNG metadata but does not claim that an alpha channel means transparent pixels', () => {
    expect(readPngHeader(png)).toEqual({ width: 1, height: 1, bitDepth: 8, colorType: 4 })
    expect(readPngHeader('invalid')).toBeNull()
    expect(readPngHeader('')).toBeNull()
  })
})

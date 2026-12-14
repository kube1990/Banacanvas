import { describe, expect, it } from 'vitest'
import { interactionImageFormat, usesNativeBackground, readPngHeader, buildInteractionRequest, collectInteractionImages, withoutNativeStudio } from '../src/geminiImageTools'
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

describe('native studio request contracts (no live API)', () => {
  const source = { id: 'source', base64: png, mimeType: 'image/png' }
  it('does not store ordinary requests or send a previous interaction ID', () => {
    const req = buildInteractionRequest([source], 'Edit', config)
    expect(req.store).toBe(false)
    expect(req).not.toHaveProperty('previous_interaction_id')
    expect(req.response_format).not.toHaveProperty('mime_type')
  })
  it('starts and continues a stored session explicitly, with no image re-upload on continuation', () => {
    const root = buildInteractionRequest([source], 'Start', { ...config, nativeSession: true, nativePng: true })
    expect(root.store).toBe(true)
    expect(root.input).toHaveLength(2)
    const next = buildInteractionRequest([], 'Next edit', { ...config, nativeSession: true, previousInteractionId: 'parent' })
    expect(next.store).toBe(true)
    expect(next.previous_interaction_id).toBe('parent')
    expect(next.input).toEqual([{ type: 'text', text: 'Next edit' }])
    expect(() => buildInteractionRequest([source], 'Next', { ...config, nativeSession: true, previousInteractionId: 'parent' })).toThrow()
    expect(() => buildInteractionRequest([], 'Next', { ...config, previousInteractionId: 'parent' })).toThrow()
    expect(withoutNativeStudio({ ...config, nativeSession: true, previousInteractionId: 'parent' })).toEqual(config)
  })
  it('sends a true binary mask role and does not force an output aspect ratio', () => {
    // Header-only fixture for dimension checks; no live API or image decoding.
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    view.setUint32(16, 512); view.setUint32(20, 512)
    const maskPng = btoa(String.fromCharCode(...bytes))
    const base = { ...source, base64: maskPng }
    const req = buildInteractionRequest([base, { ...base, id: 'mask' }], 'Edit area', { ...config, nativeTask: 'mask' })
    expect(req.input).toEqual([
      { type: 'image', mime_type: 'image/png', data: maskPng, annotations: [{ type: 'image_metadata', reference_type: 'base_image' }] },
      { type: 'image', mime_type: 'image/png', data: maskPng, annotations: [{ type: 'image_metadata', reference_type: 'mask' }] },
      { type: 'text', text: 'Edit area' },
    ])
    expect(req.response_modalities).toEqual(['text', 'image'])
    expect(req.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '2K' })
    expect(() => buildInteractionRequest([source], 'Edit', { ...config, nativeTask: 'mask' })).toThrow()
    expect(() => buildInteractionRequest([source, { ...source, base64: 'invalid' }], 'Edit', { ...config, nativeTask: 'mask' })).toThrow()
  })
  it('upscales via native task with image only, not a text prompt', () => {
    const req = buildInteractionRequest([source], '', { ...config, nativeTask: 'upscale', nativeOutputSize: '8K' })
    expect(req.input).toEqual([{ type: 'image', mime_type: 'image/png', data: png }])
    expect(req.generation_config).toEqual({ image_config: { task: 'upscale' } })
    expect(req.response_format).toEqual({ type: 'image', image_size: '8K', mime_type: 'image/png' })
  })
  it('requests dense perception PNG without forcing the active generation aspect ratio', () => {
    const req = buildInteractionRequest([source], 'Estimate depth', { ...config, nativeTask: 'perception', thinkingLevel: 'HIGH' })
    expect(req.input).toEqual([{ type: 'image', mime_type: 'image/png', data: png }, { type: 'text', text: 'Estimate depth' }])
    expect(req.response_format).toEqual({ type: 'image', mime_type: 'image/png', image_size: '2K' })
    expect(req.generation_config).toEqual({ thinking_level: 'high' })
  })
  it('requests PNG decomposition with no forced transparent background and keeps every final output in order', () => {
    const req = buildInteractionRequest([source], 'Separate layers', { ...config, nativeTask: 'decompose', imageBackground: 'auto', thinkingLevel: 'HIGH' })
    expect(req.response_format).toMatchObject({ type: 'image', mime_type: 'image/png' })
    expect(req.response_format).not.toHaveProperty('background')
    expect(req.generation_config).toEqual({ thinking_level: 'high' })
    const outputs = collectInteractionImages([
      { type: 'thought', content: [{ type: 'image', data: 'ignored' }] },
      { type: 'model_output', content: [{ type: 'image', data: 'first', mime_type: 'image/png' }, { type: 'text', text: 'label' }] },
      { type: 'model_output', content: [{ type: 'image', data: 'second', mime_type: 'image/png' }] },
    ])
    expect(outputs.map(o => o.imageBase64)).toEqual(['first', 'second'])
  })
})

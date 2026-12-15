import { describe, expect, it } from 'vitest'
import { repeatRequestFromHistory, snapshotIndependentRequest } from '../src/regeneration'
import type { GenerationRequest } from '../src/composables/useImageGeneration'
import type { HistoryEntry } from '../src/types'

function example(): GenerationRequest {
  return { prompt: 'original', config: { provider: 'gemini', model: 'gemini-nano-banana-3', nativeSession: true, imageSize: '2K', thinkingLevel: 'MEDIUM', googleImageSearch: true, batchSize: 1 },
    inputImages: [{ id: 'a', base64: 'aaa', mimeType: 'image/png' }, { id: 'b', base64: 'bbb', mimeType: 'image/jpeg' }] }
}
describe('independent regeneration', () => {
  it('keeps the exact submitted prompt, configuration and ordered input bytes despite workspace edits', () => {
    const source = example()
    const expected = example()
    const snapshot = snapshotIndependentRequest(source)!
    source.prompt = 'changed'
    source.config.imageSize = '4K'
    source.config.googleImageSearch = false
    source.inputImages[0]!.base64 = 'new'
    source.inputImages.reverse()
    expect(snapshot).toEqual(expected)
    expect(snapshot.config.previousInteractionId).toBeUndefined()
  })
  it('never restores a continuation or native tool as an independent request', () => {
    const source = example()
    expect(snapshotIndependentRequest({ ...source, config: { ...source.config, previousInteractionId: 'parent' } })).toBeNull()
    expect(snapshotIndependentRequest({ ...source, config: { ...source.config, nativeTask: 'mask' } })).toBeNull()
    expect(snapshotIndependentRequest({ ...source, prompt: '  ' })).toBeNull()
  })
  it('reconstructs an independent historical request from saved input bytes', () => {
    const source = example()
    const entry: HistoryEntry = { id: 'history', timestamp: 1, prompt: source.prompt, config: source.config, imageBase64: 'output', imageMimeType: 'image/png', inputImages: source.inputImages.map(({base64, mimeType}) => ({base64, mimeType})) }
    const restored = repeatRequestFromHistory(entry)!
    expect(restored.prompt).toBe(source.prompt)
    expect(restored.config).toEqual(source.config)
    expect(restored.inputImages.map(i => i.base64)).toEqual(['aaa', 'bbb'])
    expect(repeatRequestFromHistory({ ...entry, config: { ...entry.config, previousInteractionId: 'parent' } })).toBeNull()
  })
})

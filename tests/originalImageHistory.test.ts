import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import { useHistoryStore } from '../src/stores/history'
import type { GenerationConfig } from '../src/types'

const config: GenerationConfig = {
  provider: 'openrouter', model: 'google/gemini-3.1-flash-image', imageSize: '2K',
}
// A small PNG fixture, not an API request.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X4ioAAAAASUVORK5CYII='

describe('original generated image history', () => {
  it('preserves the original PNG bytes through storage, reload and ZIP export', async () => {
    setActivePinia(createPinia())
    const store = useHistoryStore()
    await store.clearAll()
    const saved = await store.addEntry({
      id: 'original-png-test', timestamp: 123, prompt: 'fixture', config,
      imageBase64: png, imageMimeType: 'image/png', inputImages: [],
    })
    expect(saved.imageBase64).toBe(png)
    expect(saved.imageMimeType).toBe('image/png')

    setActivePinia(createPinia())
    const restored = useHistoryStore()
    await restored.init()
    const entry = restored.entries.find((item) => item.id === saved.id)
    expect(entry?.imageBase64).toBe(png)
    expect(entry?.imageMimeType).toBe('image/png')

    const blob = await restored.exportZip()
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    expect(await zip.file('images/original-png-test.png')?.async('base64')).toBe(png)
    await restored.clearAll()
  })
  it('keeps Nano Banana 3 PNG input bytes when restoring and exporting history', async () => {
    setActivePinia(createPinia())
    const store = useHistoryStore()
    await store.clearAll()
    const saved = await store.addEntry({
      id: 'native-png-reference-test', timestamp: 124, prompt: 'fixture',
      config: { provider: 'gemini', model: 'gemini-nano-banana-3', imageBackground: 'transparent' },
      imageBase64: png, imageMimeType: 'image/png',
      inputImages: [{ base64: png, mimeType: 'image/png' }],
    })
    expect(saved.inputImages).toEqual([{ base64: png, mimeType: 'image/png' }])
    setActivePinia(createPinia())
    const restored = useHistoryStore()
    await restored.init()
    expect(restored.entries.find(item => item.id === saved.id)?.inputImages).toEqual(saved.inputImages)
    await restored.clearAll()
  })
})

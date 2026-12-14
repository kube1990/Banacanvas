import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useGemini, BackgroundCreateRejected, BackgroundTerminalError } from './useGemini'
import type { GenerationConfig } from '../types'

// The creation transport itself is tested in networkDiagnostics.test.ts.
// Keep these tests focused on the API contract and no-retry policy.
vi.mock('../networkDiagnostics', () => ({
  measuredJsonPost: async (url: string, key: string, body: string, signal: AbortSignal) => {
    const response = await fetch(url, { method: 'POST', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' }, body, signal })
    return { status: response.status, statusText: response.statusText, text: await response.text() }
  },
}))

const config: GenerationConfig = {
  provider: 'gemini', model: 'gemini-nano-banana-3', imageSize: '2K',
  aspectRatio: '9:16', thinkingLevel: 'MINIMAL', googleImageSearch: true, googleSearch: false,
}
const key = 'fake-local-test-key'
const signal = () => new AbortController().signal
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

describe('background generation transport (mocked; no paid calls)', () => {
  beforeEach(() => { setActivePinia(createPinia()) })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('creates exactly one job preserving reference bytes and grounding options', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ id: 'task-a', status: 'in_progress' }))
    vi.stubGlobal('fetch', fetchMock)
    const api = useGemini()
    await expect(api.createBackgroundImage([{ id: 'r1', base64: 'YWJj', mimeType: 'image/png' }], 'test', config, key, signal())).resolves.toBe('task-a')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body).toMatchObject({
      background: true, store: true, model: config.model,
      input: [{ type: 'text', text: 'test' }, { type: 'image', mime_type: 'image/png', data: 'YWJj' }],
      tools: [{ type: 'google_search', search_types: ['image_search'] }],
      response_format: { type: 'image', aspect_ratio: '9:16', image_size: '2K' },
    })
  })

  it('continues a stored native session in background without reuploading references', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ id: 'next-turn', status: 'in_progress' }))
    vi.stubGlobal('fetch', fetchMock)
    const api = useGemini()
    await api.createBackgroundImage([], 'continue', { ...config, nativeSession: true, nativePng: true, previousInteractionId: 'parent' }, key, signal())
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      background: true, store: true, previous_interaction_id: 'parent',
      input: [{ type: 'text', text: 'continue' }], response_format: { mime_type: 'image/png' },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('recovers all final images in order from a completed background task', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ id: 'task-a', status: 'completed', steps: [
      { type: 'model_output', content: [
        { type: 'image', mime_type: 'image/png', data: 'YWJj' },
        { type: 'image', mime_type: 'image/png', data: 'ZGVm' },
      ] },
    ] }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await useGemini().resumeBackgroundImage('task-a', { ...config, nativeSession: true }, key, signal(), () => {})
    expect(result.images?.map(i => i.imageBase64)).toEqual(['YWJj', 'ZGVm'])
    expect(result.interactionId).toBe('task-a')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('never repeats a creation POST after a network error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(useGemini().createBackgroundImage([], 'test', config, key, signal())).rejects.toThrow('Failed to fetch')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not send an invalid key; does not fallback after rejection', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: { message: 'unsupported' } }, 400))
    vi.stubGlobal('fetch', fetchMock)
    const api = useGemini()
    await expect(api.createBackgroundImage([], 'test', config, 'bad\u200bkey', signal())).rejects.toBeInstanceOf(BackgroundCreateRejected)
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(api.createBackgroundImage([], 'test', config, key, signal())).rejects.toBeInstanceOf(BackgroundCreateRejected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('recovers a completed task by GET only and retains its original output', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: 'YWJj' }] }] }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await useGemini().resumeBackgroundImage('task-a', config, key, signal(), () => {})
    expect(result.imageBase64).toBe('YWJj')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/interactions\/task-a$/)
    expect(fetchMock.mock.calls[0][1].method).toBeUndefined()
  })

  it('retries retrieval after a disconnection without creating a new generation', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json({ status: 'in_progress' }))
      .mockResolvedValueOnce(json({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', data: 'YWJj' }] }] }))
    vi.stubGlobal('fetch', fetchMock)
    const onReconnect = vi.fn()
    const pending = useGemini().resumeBackgroundImage('task-a', config, key, signal(), onReconnect)
    await vi.advanceTimersByTimeAsync(7000)
    await expect(pending).resolves.toMatchObject({ imageBase64: 'YWJj' })
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls.every(call => call[1].method === undefined)).toBe(true)
  })

  it('reports a server-side failure without resubmitting', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ status: 'failed', errors: [{ code: 'RESOURCE_EXHAUSTED' }] }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(useGemini().resumeBackgroundImage('task-a', config, key, signal(), () => {})).rejects.toBeInstanceOf(BackgroundTerminalError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

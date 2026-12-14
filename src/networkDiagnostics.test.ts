import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { measuredJsonPost } from './networkDiagnostics'

class FakeXHR {
  static instances: FakeXHR[] = []
  upload: { onloadstart?: (() => void) | null; onprogress?: ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null; onload?: ((e: { loaded: number }) => void) | null } = {}
  onreadystatechange: (() => void) | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  ontimeout: (() => void) | null = null
  readyState = 0
  status = 0
  statusText = ''
  responseText = ''
  body = ''
  sendCount = 0
  constructor() { FakeXHR.instances.push(this) }
  open() { this.readyState = 1 }
  requestHeaders: Record<string, string> = {}
  setRequestHeader(name: string, value: string) { this.requestHeaders[name] = value }
  send(body: string) { this.body = body; this.sendCount++; this.upload.onloadstart?.() }
  abort() { this.onabort?.() }
  headers(status = 200) { this.status = status; this.readyState = 2; this.onreadystatechange?.() }
  complete(text = '{"id":"task-a"}') { this.responseText = text; this.onload?.() }
}
describe('network diagnostics (mock transport)', () => {
  beforeEach(() => { FakeXHR.instances = []; vi.stubGlobal('XMLHttpRequest', FakeXHR); vi.useFakeTimers({ toFake: ['performance'] }) })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })
  it('records upload and response milestones with one send', async () => {
    const values: Record<string, number> = {}
    const pending = measuredJsonPost('https://example.invalid', 'fake', '{"x":1}', new AbortController().signal, (k, v) => { values[k] = v })
    const xhr = FakeXHR.instances[0]!
    vi.advanceTimersByTime(500)
    xhr.upload.onprogress?.({ loaded: 7, total: 7, lengthComputable: true })
    xhr.upload.onload?.({ loaded: 7 })
    vi.advanceTimersByTime(1200)
    xhr.headers()
    vi.advanceTimersByTime(50)
    xhr.complete()
    await expect(pending).resolves.toMatchObject({ status: 200 })
    expect(values).toMatchObject({ requestBodyBytes: 7, uploadReportedBytes: 7, uploadCompleteMs: 500, afterUploadUntilHeadersMs: 1200, createPostUntilHeadersMs: 1700, createResponseDownloadMs: 50 })
    expect(xhr.sendCount).toBe(1)
    expect(xhr.requestHeaders).toEqual({ 'x-goog-api-key': 'fake', 'Content-Type': 'application/json' })
  })
  it('does not invent upload completion when browser does not report it', async () => {
    const values: Record<string, number> = {}
    const pending = measuredJsonPost('https://example.invalid', 'fake', '{}', new AbortController().signal, (k, v) => { values[k] = v })
    const xhr = FakeXHR.instances[0]!
    xhr.headers(400)
    xhr.complete('{"error":{"message":"bad request"}}')
    await expect(pending).resolves.toMatchObject({ status: 400 })
    expect(values.uploadCompleteMs).toBeUndefined()
    expect(values.afterUploadUntilHeadersMs).toBeUndefined()
    expect(xhr.sendCount).toBe(1)
  })
  it('rejects transport failure without a second send', async () => {
    const pending = measuredJsonPost('https://example.invalid', 'fake', '{}', new AbortController().signal)
    FakeXHR.instances[0]!.onerror?.()
    await expect(pending).rejects.toThrow('Network error')
    expect(FakeXHR.instances).toHaveLength(1)
    expect(FakeXHR.instances[0]!.sendCount).toBe(1)
  })
  it('aborts active POST and never sends a pre-aborted request', async () => {
    const controller = new AbortController()
    const pending = measuredJsonPost('https://example.invalid', 'fake', '{}', controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await expect(measuredJsonPost('https://example.invalid', 'fake', '{}', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(FakeXHR.instances).toHaveLength(1)
  })
})

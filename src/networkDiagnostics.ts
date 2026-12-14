export type NetworkMeasure = (name: string, value: number) => void
export interface MeasuredPostResponse {
  status: number
  statusText: string
  text: string
}

// XHR upload events report browser-side transmission, not server-confirmed bytes.
// No retry or fetch fallback after send(): the remote operation may have been accepted.
export function measuredJsonPost(
  url: string, key: string, body: string, signal: AbortSignal, measure?: NetworkMeasure,
): Promise<MeasuredPostResponse> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const xhr = new XMLHttpRequest()
    const bytes = new Blob([body]).size
    measure?.('requestBodyBytes', bytes)
    let sentAt = 0
    let uploadedAt: number | undefined
    let headersAt: number | undefined
    let reportedAt = 0
    let loaded = 0
    let settled = false
    const elapsed = () => Math.round(performance.now() - sentAt)
    const cleanup = () => {
      signal.removeEventListener('abort', abort)
      xhr.onreadystatechange = xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null
      xhr.upload.onprogress = xhr.upload.onload = xhr.upload.onloadstart = null
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      measure?.('createTransportFailureMs', elapsed())
      cleanup()
      reject(error)
    }
    const abort = () => {
      xhr.abort()
      fail(new DOMException('Aborted', 'AbortError'))
    }
    // Attach before open for browser compatibility.
    xhr.upload.onloadstart = () => { measure?.('uploadStartDelayMs', elapsed()) }
    xhr.upload.onprogress = event => {
      loaded = Math.max(loaded, event.loaded)
      const now = performance.now()
      if (now - reportedAt >= 200 || (event.lengthComputable && event.loaded === event.total)) {
        reportedAt = now
        measure?.('uploadReportedBytes', loaded)
        if (event.lengthComputable) measure?.('uploadReportedTotalBytes', event.total)
        measure?.('uploadProgressElapsedMs', elapsed())
      }
    }
    xhr.upload.onload = event => {
      uploadedAt = performance.now()
      measure?.('uploadReportedBytes', Math.max(loaded, event.loaded))
      measure?.('uploadCompleteMs', elapsed())
    }
    xhr.onreadystatechange = () => {
      if (xhr.readyState >= 2 && xhr.status !== 0 && headersAt === undefined) {
        headersAt = performance.now()
        measure?.('createPostUntilHeadersMs', elapsed())
        measure?.('createHttpStatus', xhr.status)
        if (uploadedAt !== undefined) measure?.('afterUploadUntilHeadersMs', Math.max(0, Math.round(headersAt - uploadedAt)))
      }
    }
    xhr.onload = () => {
      if (settled) return
      if (!xhr.status) { fail(new Error('Network error during task creation')); return }
      settled = true
      if (headersAt === undefined) {
        // No precise headers event: keep total response time, do not invent a split.
        measure?.('createHttpStatus', xhr.status)
      } else {
        measure?.('createResponseDownloadMs', Math.max(0, Math.round(performance.now() - headersAt)))
      }
      measure?.('createPostUntilCompleteMs', elapsed())
      const response = { status: xhr.status, statusText: xhr.statusText, text: xhr.responseText }
      cleanup()
      resolve(response)
    }
    xhr.onerror = () => fail(new Error('Network error during task creation'))
    xhr.onabort = () => fail(new DOMException('Aborted', 'AbortError'))
    xhr.ontimeout = () => fail(new Error('Task creation timed out; submission outcome unknown'))
    try {
      xhr.open('POST', url, true)
      xhr.setRequestHeader('x-goog-api-key', key)
      xhr.setRequestHeader('Content-Type', 'application/json')
      // Keep the browser transport on the previously working CORS header set.
      // An explicit Api-Revision header may be rejected by cross-origin preflight.
      signal.addEventListener('abort', abort, { once: true })
      sentAt = performance.now()
      if (signal.aborted) { abort(); return }
      xhr.send(body)
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Task creation transport failed'))
    }
  })
}

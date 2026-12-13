function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error('Image read failed'))
    reader.readAsDataURL(blob)
  })
}

self.onmessage = async ({ data }) => {
  const { id, file, base64, mimeType, autoResizePng } = data
  const timings = {}
  try {
    let start = performance.now()
    const original = file || await (await fetch(`data:${mimeType};base64,${base64}`)).blob()
    const bitmap = await createImageBitmap(original)
    timings.decodeMs = performance.now() - start
    try {
      const originalWidth = bitmap.width, originalHeight = bitmap.height
      let width = originalWidth, height = originalHeight, payload = original
      let display = bitmap
      start = performance.now()
      if (file && autoResizePng && file.type === 'image/png' && Math.max(width, height) > 1600) {
        const scale = 1600 / Math.max(width, height)
        width = Math.max(1, Math.floor(width * scale))
        height = Math.max(1, Math.floor(height * scale))
        const resized = new OffscreenCanvas(width, height)
        const ctx = resized.getContext('2d')
        if (!ctx) throw new Error('Resize canvas unavailable')
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, width, height)
        // Inspect actual alpha, not just the PNG color type. Preserve transparent assets.
        const rgba = ctx.getImageData(0, 0, width, height).data
        let opaque = true
        for (let i = 3; i < rgba.length; i += 4) {
          if (rgba[i] !== 255) { opaque = false; break }
        }
        if (opaque) {
          const jpeg = await resized.convertToBlob({ type: 'image/jpeg', quality: 0.95 })
          if (jpeg.type === 'image/jpeg' && jpeg.size < original.size) payload = jpeg
        }
        if (payload === original) {
          payload = await resized.convertToBlob({ type: 'image/png' })
          if (payload.type !== 'image/png') throw new Error('PNG encoding unavailable')
        }
        display = resized
      }
      timings.resizeMs = performance.now() - start
      start = performance.now()
      const raw = file ? await readDataUrl(payload) : undefined
      timings.readMs = performance.now() - start
      start = performance.now()
      const scale = Math.min(1, 160 / Math.max(width, height))
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Thumbnail canvas unavailable')
      ctx.drawImage(display, 0, 0, canvas.width, canvas.height)
      const thumbnail = await readDataUrl(await canvas.convertToBlob({ type: 'image/png' }))
      timings.thumbnailMs = performance.now() - start
      self.postMessage({ id, base64: raw?.slice(raw.indexOf(',') + 1), preview: { width, height, thumbnail }, timings, originalWidth, originalHeight, outputBytes: payload.size, outputMimeType: payload.type })
    } finally { bitmap.close() }
  } catch (error) { self.postMessage({ id, error: String(error) }) }
}

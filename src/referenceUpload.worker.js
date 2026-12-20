function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = reader.onabort = () => reject(new Error('Image read failed'))
    reader.readAsDataURL(blob)
  })
}

self.onmessage = async ({ data }) => {
  const { id, file, base64, mimeType, autoResizePng, optimizeMax } = data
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
        bitmap.close()
        // Inspect actual alpha, not just the PNG color type. Preserve transparent assets.
        let opaque = true
        for (let y = 0; opaque && y < height; y += 64) {
          const rgba = ctx.getImageData(0, y, width, Math.min(64, height - y)).data
          for (let i = 3; i < rgba.length; i += 4) {
            if (rgba[i] !== 255) { opaque = false; break }
          }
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
      // Request-only copy. Never replace or mutate the original reference.
      if (optimizeMax && ['image/png', 'image/jpeg', 'image/webp'].includes(original.type)) {
        const scale = Math.min(1, optimizeMax / Math.max(originalWidth, originalHeight))
        const w = Math.max(1, Math.floor(originalWidth * scale))
        const h = Math.max(1, Math.floor(originalHeight * scale))
        const candidate = new OffscreenCanvas(w, h)
        const ctx = candidate.getContext('2d', { willReadFrequently: true })
        if (!ctx) throw new Error('Optimization canvas unavailable')
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bitmap, 0, 0, w, h)
        // Retain alpha for PNG/WebP. JPEG is intrinsically opaque.
        let opaque = original.type === 'image/jpeg'
        if (!opaque) {
          opaque = true
          // Check source alpha at full resolution in small strips; downsampling can hide alpha.
          const strip = new OffscreenCanvas(originalWidth, Math.min(64, originalHeight))
          const alpha = strip.getContext('2d', { willReadFrequently: true })
          if (!alpha) throw new Error('Alpha inspection unavailable')
          for (let y = 0; y < originalHeight && opaque; y += strip.height) {
            const rows = Math.min(strip.height, originalHeight - y)
            alpha.clearRect(0, 0, strip.width, strip.height)
            alpha.drawImage(bitmap, 0, y, originalWidth, rows, 0, 0, originalWidth, rows)
            const rgba = alpha.getImageData(0, 0, originalWidth, rows).data
            for (let i = 3; i < rgba.length; i += 4) {
              if (rgba[i] !== 255) { opaque = false; break }
            }
          }
          strip.width = strip.height = 1
        }
        const format = opaque ? 'image/jpeg' : 'image/png'
        // Keep small JPEGs or transparent PNGs untouched when no resize is needed.
        if (scale < 1 || original.type !== format || (optimizeMax === 4096 && opaque && original.size > 4_000_000)) {
          const encoded = await candidate.convertToBlob({ type: format, quality: 0.95 })
          if (encoded.type === format && encoded.size < original.size) {
            payload = encoded; width = w; height = h; display = candidate
          }
        }
      }
      timings.resizeMs = performance.now() - start
      start = performance.now()
      const scale = Math.min(1, 160 / Math.max(width, height))
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('Thumbnail canvas unavailable')
      ctx.drawImage(display, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      if (display !== bitmap) display.width = display.height = 0
      const thumbnail = await readDataUrl(await canvas.convertToBlob({ type: 'image/png' }))
      timings.thumbnailMs = performance.now() - start
      canvas.width = canvas.height = 0
      start = performance.now()
      const raw = !file && optimizeMax && payload !== original ? await readDataUrl(payload) : undefined
      timings.readMs = performance.now() - start
      self.postMessage({ id, importedBlob: file ? payload : undefined, base64: raw?.slice(raw.indexOf(',') + 1), preview: { width, height, thumbnail }, timings, originalWidth, originalHeight, outputBytes: payload.size, outputMimeType: payload.type })
    } finally { bitmap.close() }
  } catch (error) { self.postMessage({ id, error: String(error) }) }
}

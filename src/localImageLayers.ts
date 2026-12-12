/** Remove only low-alpha pixels. Stronger pixels remain byte-identical. */
export function cleanAlpha(data: Uint8ClampedArray, threshold: number): number {
  const cutoff = Math.max(0, Math.min(254, Math.round(threshold)))
  let removed = 0
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! > 0 && data[i]! <= cutoff) {
      data[i] = 0
      removed++
    }
  }
  return removed
}

/** Bounds of the visible layer after cleanup; null for an empty layer. */
export function alphaBounds(data: Uint8ClampedArray, width: number, height: number) {
  let left = width, top = height, right = -1, bottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

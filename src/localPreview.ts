export interface PreviewPoint { x: number; y: number }
export interface PreviewSize { width: number; height: number }

export function fitPreview(view: PreviewSize, aspect: number): PreviewSize {
  const width = Math.max(0, Math.min(view.width, view.height * aspect))
  return { width, height: width / aspect }
}

export function clampPreviewPan(pan: PreviewPoint, view: PreviewSize, fit: PreviewSize, zoom: number): PreviewPoint {
  const limitX = Math.max(0, (fit.width * zoom - view.width) / 2)
  const limitY = Math.max(0, (fit.height * zoom - view.height) / 2)
  return { x: Math.max(-limitX, Math.min(limitX, pan.x)), y: Math.max(-limitY, Math.min(limitY, pan.y)) }
}

/** Keep the image point under the gesture midpoint fixed while zooming. Coordinates are viewport-centred. */
export function anchoredPreviewPan(pan: PreviewPoint, start: PreviewPoint, end: PreviewPoint, ratio: number): PreviewPoint {
  return { x: end.x - (start.x - pan.x) * ratio, y: end.y - (start.y - pan.y) * ratio }
}

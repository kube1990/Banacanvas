// Local, bounded timing samples. No prompts, image data, credentials or network calls.
export interface UiPhaseSample {
  name: string
  startMs: number
  durationMs: number
}
const capacity = 100
const samples: UiPhaseSample[] = []

export function recordUiPhase(name: string, start: number, end = performance.now()) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return
  samples.push({ name, startMs: Math.round(start), durationMs: Math.round(end - start) })
  if (samples.length > capacity) samples.shift()
}

export async function timeUiPhase<T>(name: string, operation: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try { return await operation() }
  finally { recordUiPhase(name, start) }
}

export function getUiPhaseSamples(): UiPhaseSample[] {
  return samples.map(sample => ({ ...sample }))
}

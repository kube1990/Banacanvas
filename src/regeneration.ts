import type { GenerationRequest } from './composables/useImageGeneration'
import type { HistoryEntry } from './types'
import { getHistoryInputImages } from './historyImages'

/** Keep the exact prepared input bytes and settings, without a server session parent.
 * Strings are immutable; copy containers, not image payloads. */
export function snapshotIndependentRequest(request: GenerationRequest): GenerationRequest | null {
  if (!request.prompt.trim() || request.config.previousInteractionId || request.config.nativeTask) return null
  return {
    prompt: request.prompt,
    config: { ...request.config },
    inputImages: request.inputImages.map(image => ({ ...image })),
    ...(request.referenceDiagnostics ? {
      referenceDiagnostics: request.referenceDiagnostics.map(row => ({
        ...row, ...(row.stages ? { stages: { ...row.stages } } : {}),
      })),
    } : {}),
  }
}

/** A history selection can repeat an independent request using the stored reference bytes.
 * Older/non-NB3 entries may contain compressed references. Never replay a continuation. */
export function repeatRequestFromHistory(entry: HistoryEntry): GenerationRequest | null {
  return snapshotIndependentRequest({
    prompt: entry.prompt,
    config: entry.config,
    inputImages: getHistoryInputImages(entry).map((image, i) => ({
      ...image, id: 'history-repeat-' + entry.id + '-' + i,
    })),
  })
}

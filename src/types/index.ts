export type Provider = 'gemini' | 'openrouter' | 'vercel'

export type DownloadFormat = 'png' | 'jpg' | 'webp'
export type ToastType = 'success' | 'error' | 'info'
export type ImageQuality = 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface ModelOption {
  id: string
  name: string
  description: string
  provider: Provider
}

export interface ModelGroup {
  id: string
  name: string
  models: ModelOption[]
}

export interface InputImage {
  id: string
  base64: string
  mimeType: string
}

export interface ReferenceImageResizeRequest {
  id: string
  width: number
  height: number
  targetWidth: number
  targetHeight: number
}

export interface GenerationConfig {
  provider: Provider
  model: string
  aspectRatio?: string
  imageSize?: '512' | '1K' | '1.5K' | '2K' | '4K'
  imageQuality?: ImageQuality
  imageBackground?: 'auto' | 'opaque' | 'transparent'
  seed?: number
  /** Legacy history only; unsupported by the Gemini Developer API. */
  personGeneration?: 'ALLOW_ALL' | 'ALLOW_ADULT' | 'ALLOW_NONE'
  thinkingLevel?: 'MINIMAL' | 'MEDIUM' | 'HIGH'
  googleSearch?: boolean
  googleImageSearch?: boolean
  webGrounding?: boolean
  batchSize?: number
}

export interface GenerationBatch {
  id: string
  timestamp: number
  sequence: number
}

export interface ImageIdentity {
  id: string
  timestamp: number
  /** Fixed filename stem, preserved across history saves and format conversions. */
  downloadName?: string
  batch?: GenerationBatch
}

export interface HistoryEntry extends ImageIdentity {
  prompt: string
  config: GenerationConfig
  imageBase64: string
  imageMimeType: string
  inputImages?: Omit<InputImage, 'id'>[]
  inputImageBase64?: string
  inputImageMimeType?: string
  textResponse?: string
}

export type HistoryViewMode = 'grid' | 'waterfall' | 'list'

/** Lightweight catalog record: original image and references stay in IndexedDB. */
export type HistorySummary = Omit<HistoryEntry, 'imageBase64' | 'inputImages' | 'inputImageBase64' | 'inputImageMimeType'> & {
  legacyGroup?: string
}
export type HistoryRecord = HistoryEntry | HistorySummary
export interface HistoryGroup<T extends HistoryRecord = HistoryEntry> {
  key: string
  entries: T[]
  ordered: T[]
  representative: T
}

export interface UsageInfo {
  promptTokenCount: number
  candidatesTokenCount: number
  thoughtsTokenCount: number
  totalTokenCount: number
  estimatedCost?: number
  /** True when the provider returned the completed job's exact billed cost. */
  costIsExact?: boolean
  elapsedMs?: number
}

export interface GenerationResult {
  imageBase64: string
  imageMimeType: string
  textResponse?: string
  raiFilteredReason?: string
  usage?: UsageInfo
}

export interface BatchResultItem {
  identity?: ImageIdentity
  imageBase64?: string
  imageMimeType?: string
  textResponse?: string
  usage?: UsageInfo
  error?: string
}

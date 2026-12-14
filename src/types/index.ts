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
  /** Explicit opt-in to NB3 native REST tools; ordinary generations are unchanged. */
  nativePng?: boolean
  nativeSession?: boolean
  previousInteractionId?: string
  nativeTask?: 'decompose' | 'mask' | 'upscale' | 'perception'
  nativeOutputSize?: '2K' | '4K' | '8K'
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

export interface GenerationReferenceDiagnostic {
  reference: number
  currentBytes: number
  mimeType: string
  originalWidth?: number
  originalHeight?: number
  width?: number
  height?: number
  originalBytes?: number
  outputBytes?: number
  totalMs?: number
  autoResize?: boolean
  path?: 'worker' | 'fallback'
  stages?: Record<string, number>
}

export interface GenerationDiagnosticReport {
  version: string
  settings: Pick<GenerationConfig, 'provider' | 'model' | 'imageSize' | 'aspectRatio' | 'thinkingLevel' | 'googleSearch' | 'googleImageSearch' | 'batchSize' | 'imageBackground'>
  references: GenerationReferenceDiagnostic[]
  referenceTotalBytes: number
  timing: Record<string, number | string>
  outputBytes: number
  outputMimeType: string
  usage?: UsageInfo
}

export interface HistoryEntry extends ImageIdentity {
  diagnostics?: GenerationDiagnosticReport
  interactionId?: string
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

export interface HistoryGroup {
  key: string
  entries: HistoryEntry[]
  ordered: HistoryEntry[]
  representative: HistoryEntry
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

export interface GeneratedImage {
  imageBase64: string
  imageMimeType: string
}

export interface GenerationResult {
  images?: GeneratedImage[]
  interactionId?: string
  imageBase64: string
  imageMimeType: string
  textResponse?: string
  raiFilteredReason?: string
  usage?: UsageInfo
}

export interface BatchResultItem {
  sharedUsage?: boolean
  identity?: ImageIdentity
  imageBase64?: string
  imageMimeType?: string
  textResponse?: string
  usage?: UsageInfo
  error?: string
}

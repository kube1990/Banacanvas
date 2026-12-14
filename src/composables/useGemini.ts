import { ref } from 'vue'
import { measuredJsonPost } from '../networkDiagnostics'
import type { GoogleGenAI } from '@google/genai'
import { useApiKeyStore } from '../stores/apiKey'
import type { GenerationConfig, GenerationResult, InputImage, UsageInfo } from '../types'
import { GEMINI_NANO_BANANA_3_MODEL, supportsExplicitImageSearch, MODEL_PRICING } from '../config/models'
import { useI18n } from './useI18n'
import { isAbortError } from '../abort'
import { geminiCostBreakdown, formatGeminiCost } from '../geminiCost'
import { usesNativeBackground, isNativeStudio, buildInteractionRequest, collectInteractionImages, transparencyDiagnostics, readPngHeader } from '../geminiImageTools'

function requestSettings(config: GenerationConfig, route: string): string[] {
  return ['Request route: ' + route,
    'Requested thinking: ' + (config.thinkingLevel ?? 'API default'),
    'Requested size: ' + (config.imageSize ?? 'API default'),
    'Requested aspect ratio: ' + (config.aspectRatio ?? 'API default'),
    'Requested web search: ' + (config.googleSearch ? 'ON' : 'OFF'),
    'Requested image search: ' + (config.googleImageSearch ? 'ON' : 'OFF')]
}

export class BackgroundTerminalError extends Error {}
export class BackgroundCreateRejected extends Error {}

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions'

function waitForPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return }
    const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, 3000)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function useGemini() {
  const apiKeyStore = useApiKeyStore()
  const loading = ref(false)
  const error = ref<string | null>(null)
  let abortController: AbortController | null = null
  let client: GoogleGenAI | null = null
  let clientKey = ''
  const { t } = useI18n()

  // The SDK is loaded on first use to keep it out of the initial bundle.
  async function getClient(): Promise<GoogleGenAI> {
    const key = apiKeyStore.geminiKey
    if (!client || clientKey !== key) {
      const { GoogleGenAI } = await import('@google/genai')
      client = new GoogleGenAI({ apiKey: key })
      clientKey = key
    }
    return client
  }

  function cancel() {
    abortController?.abort()
    abortController = null
    loading.value = false
  }

  function buildApiConfig(config: GenerationConfig) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const apiConfig: Record<string, any> = {
      responseModalities: ['IMAGE', 'TEXT'],
    }

    // Thinking config
    if (config.thinkingLevel) {
      apiConfig.thinkingConfig = {
        thinkingLevel: config.thinkingLevel,
      }
    }

    // Image config
    const imageConfig: Record<string, string> = {}
    if (config.aspectRatio) imageConfig.aspectRatio = config.aspectRatio
    if (config.imageSize) imageConfig.imageSize = config.imageSize
    // Developer API rejects personGeneration, including values from legacy history.
    if (Object.keys(imageConfig).length > 0) {
      apiConfig.imageConfig = imageConfig
    }

    // Google Search grounding
    if (config.googleSearch) {
      apiConfig.tools = [{ googleSearch: {} }]
    }

    return apiConfig
  }


  // Use the same explicit Interactions API search route verified in Colab.
  // No fallback retry: each request may incur charges.
  function usesInteractions(config: GenerationConfig) {
    return isNativeStudio(config) || usesNativeBackground(config) || (supportsExplicitImageSearch(config.model) &&
      (config.googleSearch || config.googleImageSearch))
  }

  function interactionBody(images: InputImage[], prompt: string, config: GenerationConfig, background: boolean) {
    const body = buildInteractionRequest(images, prompt, config)
    return background ? { ...body, store: true, background: true } : body
  }

  async function generateWithSearch(
    images: InputImage[], prompt: string, config: GenerationConfig, signal: AbortSignal,
  ): Promise<GenerationResult> {
    const response = await fetch(INTERACTIONS_URL, {
      method: 'POST',
      headers: { 'x-goog-api-key': apiKeyStore.geminiKey, 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20' },
      signal,
      body: JSON.stringify(interactionBody(images, prompt, config, false)),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new Error('Gemini Interactions HTTP ' + response.status + ': ' +
        (body?.error?.message ?? response.statusText))
    }
    return parseInteraction(await response.json(), config, 'Interactions API')
  }

  // Exactly one creation POST. Ambiguous transport failures must never cause an automatic second POST.
  async function createBackgroundImage(images: InputImage[], prompt: string, config: GenerationConfig, key: string, signal: AbortSignal, measure?: (name: string, value: number) => void): Promise<string> {
    if (!/^[\x21-\x7E]+$/.test(key)) throw new BackgroundCreateRejected('Invalid Gemini API key. No request sent.')
    const start = performance.now()
    let body: string
    try { body = JSON.stringify(interactionBody(images, prompt, config, true)) }
    catch (error) { throw new BackgroundCreateRejected(error instanceof Error ? error.message : String(error)) }
    measure?.('requestJsonMs', Math.round(performance.now() - start))
    // Use XHR only for the single creation POST; GET recovery remains unchanged.
    const response = await measuredJsonPost(INTERACTIONS_URL, key, body, signal, measure)
    const read = performance.now()
    let result: any
    try { result = JSON.parse(response.text) } catch { result = null }
    measure?.('createResponseReadMs', Math.round(performance.now() - read))
    if (response.status < 200 || response.status >= 300) {
      const message = 'Background creation HTTP ' + response.status + ': ' + (result?.error?.message ?? response.statusText)
      if ([400,401,403,404,413,422,429].includes(response.status)) throw new BackgroundCreateRejected(message)
      throw new Error(message)
    }
    if (typeof result?.id !== 'string' || !result.id) throw new Error('Google did not return a task ID.')
    return result.id
  }

  async function resumeBackgroundImage(id: string, config: GenerationConfig, key: string, signal: AbortSignal, onReconnect: () => void): Promise<GenerationResult> {
    let failures = 0
    while (!signal.aborted) {
      let result: any
      try {
        const response = await fetch(INTERACTIONS_URL + '/' + encodeURIComponent(id), {
          headers: { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' }, signal, cache: 'no-store',
        })
        if (!response.ok) {
          if (response.status === 404) throw new BackgroundTerminalError('Google no longer has this task (404).')
          throw new Error('Task lookup HTTP ' + response.status)
        }
        result = await response.json()
        failures = 0
      } catch (error) {
        if (signal.aborted || error instanceof BackgroundTerminalError) throw error
        onReconnect()
        if (++failures >= 3) throw new Error('Connection lost. The saved task will be checked again automatically.')
        await waitForPoll(signal)
        continue
      }
      if (result.status === 'completed') return parseInteraction({ ...result, id: result.id ?? id }, config, 'Interactions API (background)')
      if (['failed', 'cancelled', 'incomplete', 'requires_action'].includes(result.status)) {
        throw new BackgroundTerminalError('Google task status: ' + result.status + (result.errors ? ' — ' + JSON.stringify(result.errors) : ''))
      }
      if (!['queued', 'in_progress', 'pending'].includes(result.status)) throw new Error('Unknown task status: ' + String(result.status))
      await waitForPoll(signal)
    }
    throw new DOMException('Aborted', 'AbortError')
  }

  async function cancelBackgroundImage(id: string, key: string) {
    const response = await fetch(INTERACTIONS_URL + '/' + encodeURIComponent(id) + '/cancel', {
      method: 'POST', headers: { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' },
    })
    if (!response.ok) throw new Error('Cancellation not confirmed (HTTP ' + response.status + ').')
  }

  async function parseInteraction(result: any, config: GenerationConfig, route: string): Promise<GenerationResult> {
    const searchTypes = [
      ...(config.googleSearch ? ['web_search'] : []),
      ...(config.googleImageSearch ? ['image_search'] : []),
    ]
    const outputText: string[] = []
    const steps = Array.isArray(result.steps) ? result.steps : []
    const outputs = collectInteractionImages(steps)
    const returnedImageCount = outputs.length
    const primary = outputs.at(-1)
    const imageBase64 = primary?.imageBase64 ?? ''
    const imageMimeType = primary?.imageMimeType ?? ''
    for (const step of steps) {
      if (step.type !== 'model_output') continue
      for (const block of step.content ?? []) {
        if (block.type === 'text' && block.text) {
          outputText.push(block.text)
        }
      }
    }
    const diagnostics: string[] = ['Search diagnostics (API):']
    if (config.model === GEMINI_NANO_BANANA_3_MODEL) {
      diagnostics.unshift('Requested model: ' + config.model,
        'Returned model: ' + (result.model ?? 'not reported'),
        'Returned model version: ' + (result.model_version ?? result.modelVersion ?? 'not reported'),
        ...requestSettings(config, route))
    }
    for (const searchType of searchTypes) {
      const calls = steps.filter((s: any) => s.type === 'google_search_call' && s.search_type === searchType)
      const completed = calls.filter((call: any) => steps.some((s: any) =>
        s.type === 'google_search_result' && s.call_id === call.id && s.is_error === false))
      diagnostics.push(searchType + ': ' + (completed.length > 0
        ? 'completed (' + completed.length + ')' : calls.length > 0 ? 'called; success not confirmed' : 'not confirmed'))
      for (const call of calls) {
        if (Array.isArray(call.arguments?.queries)) {
          for (const query of call.arguments.queries) diagnostics.push('• ' + String(query))
        }
      }
    }
    if (!imageBase64) throw new Error(t('noImageGenerated') + '\n' + diagnostics.join('\n'))
    diagnostics.push('Returned image blocks: ' + returnedImageCount)
    if (isNativeStudio(config)) {
      diagnostics.push('Native tool: ' + (config.nativeTask ?? (config.nativeSession ? 'session' : 'PNG')))
      if (config.nativePng || config.nativeTask) for (const [i, image] of outputs.entries()) {
        const header = readPngHeader(image.imageBase64)
        diagnostics.push('Output ' + (i + 1) + ': ' + image.imageMimeType + (header ? ', ' + header.width + ' x ' + header.height : ', PNG not verified'))
      }
      if (config.nativeTask === 'decompose') {
        const headers = outputs.map(image => readPngHeader(image.imageBase64))
        const first = headers[0]
        const registered = Boolean(first && headers.every(h => h && h.width === first.width && h.height === first.height))
        diagnostics.push('Decomposition count: ' + returnedImageCount + ' (expected 3–6). Matching PNG canvas dimensions: ' + (registered ? 'yes' : 'not confirmed'))
        for (let i = 1; i < outputs.length; i++) {
          const image = outputs[i]!
          diagnostics.push('Foreground layer ' + i + ':', ...await transparencyDiagnostics(image.imageBase64, image.imageMimeType))
        }
        if (returnedImageCount < 3 || returnedImageCount > 6 || !registered) diagnostics.push('Decomposition validation incomplete. All returned files retained; inspect them before compositing.')
      }
      if (config.nativeTask === 'upscale') diagnostics.push('Upscale requested: ' + (config.nativeOutputSize ?? '2K') + '. Inspect returned PNG dimensions and compare to source; sharpness is not guaranteed.')
      if (config.nativeTask === 'perception') diagnostics.push('Dense perception output is a model estimate; verify registration and geometry. PNG is requested to retain RGB codes.')
    }
    if (usesNativeBackground(config)) {
      diagnostics.push('Requested background: ' + config.imageBackground)
      if (config.imageBackground === 'transparent') diagnostics.push(...await transparencyDiagnostics(imageBase64, imageMimeType))
    }
    const interactionId = isNativeStudio(config) && config.nativeSession && typeof result.id === 'string' && result.id ? result.id : undefined
    if (config.nativeSession && !interactionId) diagnostics.push('Session continuation unavailable: no interaction ID returned.')
    let usage: UsageInfo | undefined
    const u = result.usage
    if (u) {
      const promptTokens = u.total_input_tokens ?? 0
      const outputTokens = u.total_output_tokens ?? 0
      const thoughtTokens = u.total_thought_tokens ?? 0
      const imageTokens = (u.output_tokens_by_modality ?? [])
        .filter((m: any) => m.modality === 'image')
        .reduce((sum: number, m: any) => sum + (m.tokens ?? 0), 0)
      const toolTokens = u.total_tool_use_tokens ?? 0
      const searchCount = u.grounding_tool_count?.find((m: any) => m.type === 'google_search')?.count
      const cost = imageTokens > 0 ? geminiCostBreakdown(MODEL_PRICING[config.model], { input: promptTokens, toolInput: toolTokens, output: outputTokens, image: imageTokens, thoughts: thoughtTokens, searchCount }) : undefined
      const estimatedCost = cost?.tokenTotal
      usage = { promptTokenCount: promptTokens, candidatesTokenCount: outputTokens,
        thoughtsTokenCount: thoughtTokens, totalTokenCount: u.total_tokens ?? promptTokens + toolTokens + outputTokens + thoughtTokens,
        estimatedCost }
      diagnostics.push('Search queries reported: ' + (searchCount ?? 'not reported'))
      if (cost) diagnostics.push(...formatGeminiCost(cost))
      else diagnostics.push('Cost breakdown unavailable: image output token count not reported.')
    } else diagnostics.push('Cost breakdown unavailable: API did not return usage.')
    return { imageBase64, imageMimeType, images: outputs, interactionId, textResponse: [...outputText, ...diagnostics].join('\n'), usage }
  }

  async function generateImage(
    prompt: string,
    config: GenerationConfig,
    externalSignal?: AbortSignal,
  ): Promise<GenerationResult> {
    if (!apiKeyStore.geminiKey) throw new Error(t('apiKeyNotSet'))
    if (!/^[\x21-\x7E]+$/.test(apiKeyStore.geminiKey)) {
      throw new Error('Gemini API key contains invalid characters or whitespace. Open API Key settings and paste the key again from Google AI Studio. No request was sent.')
    }

    const managed = !externalSignal
    if (managed) {
      loading.value = true
      error.value = null
      abortController = new AbortController()
    }
    const signal = externalSignal ?? abortController!.signal

    try {
      if (usesInteractions(config)) return await generateWithSearch([], prompt, config, signal)
      const apiConfig = buildApiConfig(config)
      apiConfig.abortSignal = signal

      const contents = [
        {
          role: 'user' as const,
          parts: [{ text: prompt }],
        },
      ]

      const client = await getClient()
      const response = await client.models.generateContentStream({
        model: config.model,
        config: apiConfig,
        contents,
      })

      return await collectStreamResult(response, config)
    } catch (e: unknown) {
      if (isAbortError(e, signal)) {
        throw new Error(t('generationCancelled'))
      }
      const msg = e instanceof Error ? e.message : String(e)
      if (managed) error.value = msg
      throw new Error(msg)
    } finally {
      if (managed) {
        loading.value = false
        abortController = null
      }
    }
  }

  async function editImage(
    images: InputImage[],
    prompt: string,
    config: GenerationConfig,
    externalSignal?: AbortSignal,
  ): Promise<GenerationResult> {
    if (!apiKeyStore.geminiKey) throw new Error(t('apiKeyNotSet'))
    if (!/^[\x21-\x7E]+$/.test(apiKeyStore.geminiKey)) {
      throw new Error('Gemini API key contains invalid characters or whitespace. Open API Key settings and paste the key again from Google AI Studio. No request was sent.')
    }

    const managed = !externalSignal
    if (managed) {
      loading.value = true
      error.value = null
      abortController = new AbortController()
    }
    const signal = externalSignal ?? abortController!.signal

    try {
      if (usesInteractions(config)) return await generateWithSearch(images, prompt, config, signal)
      const apiConfig = buildApiConfig(config)
      apiConfig.abortSignal = signal

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parts: any[] = images.map((img) => ({
        inlineData: {
          mimeType: img.mimeType,
          data: img.base64,
        },
      }))
      parts.push({ text: prompt })

      const contents = [
        {
          role: 'user' as const,
          parts,
        },
      ]

      const client = await getClient()
      const response = await client.models.generateContentStream({
        model: config.model,
        config: apiConfig,
        contents,
      })

      return await collectStreamResult(response, config)
    } catch (e: unknown) {
      if (isAbortError(e, signal)) {
        throw new Error(t('generationCancelled'))
      }
      const msg = e instanceof Error ? e.message : String(e)
      if (managed) error.value = msg
      throw new Error(msg)
    } finally {
      if (managed) {
        loading.value = false
        abortController = null
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function collectStreamResult(response: any, config: GenerationConfig): Promise<GenerationResult> {
    const modelId = config.model
    let imageBase64 = ''
    let imageMimeType = ''
    let textResponse = ''
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let lastUsageMetadata: any = null
    let returnedModelVersion: string | undefined

    for await (const chunk of response) {
      if (typeof chunk.modelVersion === 'string') returnedModelVersion = chunk.modelVersion
      // Capture usage metadata from each chunk (last one has the totals)
      if (chunk.usageMetadata) {
        lastUsageMetadata = chunk.usageMetadata
      }

      if (!chunk.candidates?.[0]?.content?.parts) {
        continue
      }

      for (const part of chunk.candidates[0].content.parts) {
        if (part.inlineData) {
          imageBase64 = part.inlineData.data ?? ''
          imageMimeType = part.inlineData.mimeType ?? 'image/png'
        } else if (part.text) {
          textResponse += part.text
        }
      }
    }

    if (!imageBase64) {
      throw new Error(t('noImageGenerated'))
    }

    // Build usage info
    let usage: UsageInfo | undefined
    const costDiagnostics: string[] = []
    if (lastUsageMetadata) {
      const promptTokens = lastUsageMetadata.promptTokenCount ?? 0
      const candidateTokens = lastUsageMetadata.candidatesTokenCount ?? 0
      const thoughtTokens = lastUsageMetadata.thoughtsTokenCount ?? 0
      const totalTokens = lastUsageMetadata.totalTokenCount ?? 0

      // Calculate cost
      const pricing = MODEL_PRICING[modelId]
      let estimatedCost: number | undefined
      if (pricing) {
        // Determine image output tokens vs text output tokens from details
        let imageOutputTokens = 0
        const candidateDetails = lastUsageMetadata.candidatesTokensDetails
        if (Array.isArray(candidateDetails)) {
          for (const detail of candidateDetails) {
            if (detail.modality === 'IMAGE') {
              imageOutputTokens += detail.tokenCount ?? 0
            }
          }
        } else {
          // Fallback: if no detail breakdown, treat all candidate tokens as image
          imageOutputTokens = candidateTokens
        }

        const cost = geminiCostBreakdown(pricing, { input: promptTokens, toolInput: lastUsageMetadata.toolUsePromptTokenCount ?? 0, output: candidateTokens, image: imageOutputTokens, thoughts: thoughtTokens })
        estimatedCost = cost?.tokenTotal
        if (cost) costDiagnostics.push(...formatGeminiCost(cost), ...(Array.isArray(candidateDetails) ? [] : ['Image token split not reported; all candidate output tokens treated as images.']))
      }

      usage = {
        promptTokenCount: promptTokens,
        candidatesTokenCount: candidateTokens,
        thoughtsTokenCount: thoughtTokens,
        totalTokenCount: totalTokens,
        estimatedCost,
      }
    }

    return {
      imageBase64,
      imageMimeType,
      textResponse: supportsExplicitImageSearch(modelId)
        ? [textResponse, 'Requested model: ' + modelId,
            'Returned model version: ' + (returnedModelVersion ?? 'not reported'), ...requestSettings(config, 'generateContentStream'), ...costDiagnostics].filter(Boolean).join('\n')
        : textResponse || undefined,
      usage,
    }
  }

  return { loading, error, generateImage, editImage, cancel, createBackgroundImage, resumeBackgroundImage, cancelBackgroundImage }
}

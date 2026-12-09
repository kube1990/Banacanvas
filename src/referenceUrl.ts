import type { InputImage } from './types'

const MAX_BYTES = 4_000_000
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const PROXY_HOSTS = new Set(['jj-ccr.com','www.jj-ccr.com','waterproof.eu','www.waterproof.eu','rebreathersusa.com','www.rebreathersusa.com','rebreathers.com.au','www.rebreathers.com.au','scubapro.com','www.scubapro.com','santi.com','www.santi.com','ursuit.com','www.ursuit.com','divesoft.com','www.divesoft.com','shearwater.com','www.shearwater.com','apdiving.com','www.apdiving.com'])

export function parseReferenceUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw.trim()) } catch { throw new Error('Enter a direct HTTPS image URL.') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !url.hostname.includes('.') || /^(\d|\[)/.test(url.hostname) || /\.(local|localhost|internal|test|invalid)$/.test(url.hostname)) {
    throw new Error('Use a public HTTPS image URL without credentials or a custom port.')
  }
  url.hash = ''
  return url
}

export async function readReferenceBlob(blob: Blob): Promise<InputImage> {
  if (!ALLOWED_TYPES.has(blob.type)) throw new Error('Only JPEG, PNG and WebP reference images are supported.')
  if (!blob.size || blob.size > MAX_BYTES) throw new Error('Image must be smaller than 4 MB.')
  const head = new Uint8Array(await blob.slice(0,12).arrayBuffer())
  const isJpeg = head[0] === 255 && head[1] === 216 && head[2] === 255
  const isPng = [137,80,78,71,13,10,26,10].every((v,i)=>head[i]===v)
  const isWebp = String.fromCharCode(...head.slice(0,4))==='RIFF' && String.fromCharCode(...head.slice(8,12))==='WEBP'
  if (!(blob.type === 'image/jpeg' && isJpeg || blob.type === 'image/png' && isPng || blob.type === 'image/webp' && isWebp)) throw new Error('The file is not a valid supported image.')
  const data = await new Promise<string>((resolve,reject)=>{
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('Unable to read image.'))
    reader.readAsDataURL(blob)
  })
  if (!data) throw new Error('Empty image.')
  return { id: crypto.randomUUID(), mimeType: blob.type, base64: data }
}

async function fetchReference(url: string, signal: AbortSignal, proxy = false): Promise<InputImage> {
  let response: Response
  try {
    response = await fetch(url,{signal,credentials:proxy?'same-origin':'omit',referrerPolicy:'no-referrer',redirect:'error'})
  } catch (e) {
    if (signal.aborted) throw e
    throw new Error(proxy ? 'Import server unreachable (network or Vercel preview authentication).' : 'Source blocked the browser download or redirected the request.')
  }
  if (!response.ok) {
    const detail = proxy ? await response.json().catch(()=>null) : null
    throw new Error((proxy ? 'Import server' : 'Image source')+' HTTP '+response.status+(detail?.error ? ': '+detail.error : '.'))
  }
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!ALLOWED_TYPES.has(type)) throw new Error('The URL must point directly to a JPEG, PNG or WebP image, not a webpage.')
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('Image exceeds 4 MB.')
  const reader = response.body?.getReader()
  if (!reader) throw new Error('No image data returned.')
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  try {
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_BYTES) { await reader.cancel(); throw new Error('Image exceeds 4 MB.') }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  return readReferenceBlob(new Blob(chunks,{type}))
}

export async function importReferenceUrl(raw: string, signal: AbortSignal): Promise<InputImage> {
  const url = parseReferenceUrl(raw)
  // Known sources use the same-origin endpoint first; preview authentication stays on our origin.
  if (PROXY_HOSTS.has(url.hostname)) {
    try { return await fetchReference('/api/reference-image?url='+encodeURIComponent(url.href),signal,true) }
    catch (proxyError) {
      if (signal.aborted) throw proxyError
      try { return await fetchReference(url.href,signal) }
      catch (directError) {
        if (signal.aborted) throw directError
        throw new Error(String(proxyError instanceof Error ? proxyError.message : proxyError)+' Browser fallback: '+String(directError instanceof Error ? directError.message : directError)+' Download and upload manually if needed.')
      }
    }
  }
  return fetchReference(url.href,signal)
}

import type { GenerationConfig, InputImage, GenerationReferenceDiagnostic } from './types'

export interface BackgroundJob {
  id: string
  timestamp: number
  prompt: string
  config: GenerationConfig
  inputImages: InputImage[]
  keyFingerprint: string
  interactionId?: string
  outputCount?: number
  timing?: Record<string, number | string>
  referenceDiagnostics?: GenerationReferenceDiagnostic[]
  phase: 'submitting' | 'accepted' | 'unknown'
}

const DB = 'banacanvas-background-jobs'
const STORE = 'jobs'
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error ?? req.error ?? new Error('Background storage failed'))
    })
  } finally { db.close() }
}
export async function putBackgroundJob(job: BackgroundJob) {
  await transaction('readwrite', store => store.put(job))
}
export async function removeBackgroundJob(id: string) {
  await transaction('readwrite', store => store.delete(id))
}
export async function listBackgroundJobs(): Promise<BackgroundJob[]> {
  return transaction('readonly', store => store.getAll())
}
export async function fingerprintKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

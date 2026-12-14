import type { GenerationDiagnosticReport } from './types'

// Small independent database: no second write of the large image/reference blobs,
// and no schema upgrade of the existing history database.
type Row = { id: string; report: GenerationDiagnosticReport }
const DB = 'banacanvas-history-diagnostics'
const STORE = 'reports'
async function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error ?? req.error ?? new Error('Diagnostics storage failed'))
    })
  } finally { db.close() }
}
export async function putHistoryDiagnostics(id: string, report: GenerationDiagnosticReport) {
  await transaction('readwrite', store => store.put({ id, report }))
}
export async function readHistoryDiagnostics(): Promise<Map<string, GenerationDiagnosticReport>> {
  const rows = await transaction<Row[]>('readonly', store => store.getAll())
  return new Map(rows.map(row => [row.id, row.report]))
}
export async function deleteHistoryDiagnostics(ids: readonly string[]) {
  for (const id of ids) await transaction('readwrite', store => store.delete(id))
}
export async function clearHistoryDiagnostics() {
  await transaction('readwrite', store => store.clear())
}

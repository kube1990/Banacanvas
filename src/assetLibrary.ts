export interface AssetInfo {
  id: string
  name: string
  category: string
  mimeType: string
  width: number
  height: number
  size: number
  createdAt: number
  thumbnail: string
}
export type AssetDraft = Omit<AssetInfo, 'id' | 'createdAt' | 'size'>
const DB_NAME = 'banacanvas-assets'
const STORES = ['metadata', 'images']
export const ASSET_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

function open(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const request = indexedDB.open(DB_NAME,1)
    request.onupgradeneeded = () => {
      for (const name of STORES) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Asset storage unavailable'))
    request.onblocked = () => reject(new Error('Asset storage is blocked by another tab'))
  })
}
async function read<T>(store: string, get: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve,reject) => {
      const request = get(db.transaction(store,'readonly').objectStore(store))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally { db.close() }
}
async function write(action: (tx: IDBTransaction) => void) {
  const db = await open()
  try {
    await new Promise<void>((resolve,reject) => {
      const tx = db.transaction(STORES,'readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new Error('Asset transaction aborted'))
      try { action(tx) } catch(e) { tx.abort(); reject(e) }
    })
  } finally { db.close() }
}
export async function listAssets(): Promise<AssetInfo[]> {
  const items = await read<AssetInfo[]>('metadata', s => s.getAll())
  return items.sort((a,b) => b.createdAt-a.createdAt)
}
export async function saveAsset(draft: AssetDraft, bytes: ArrayBuffer): Promise<AssetInfo> {
  const name = draft.name.trim()
  if (!name) throw new Error('Enter an asset name')
  if (!(ASSET_TYPES as readonly string[]).includes(draft.mimeType)) throw new Error('Use PNG, JPEG or WebP')
  if (!bytes.byteLength || bytes.byteLength > 40*1024*1024) throw new Error('Asset size must be between 1 byte and 40 MB')
  if (!Number.isInteger(draft.width) || !Number.isInteger(draft.height) || draft.width<1 || draft.height<1 || draft.width*draft.height>32_000_000) throw new Error('Asset dimensions exceed the 32 MP limit')
  const asset: AssetInfo = { ...draft, name: name.slice(0,120), category: draft.category.trim().slice(0,60), id: crypto.randomUUID(), createdAt: Date.now(), size: bytes.byteLength }
  await write(tx => {
    tx.objectStore('metadata').add(asset,asset.id)
    tx.objectStore('images').add(bytes,asset.id)
  })
  return asset
}
export async function loadAsset(id: string): Promise<Blob> {
  const info = await read<AssetInfo | undefined>('metadata', s => s.get(id))
  const bytes = await read<ArrayBuffer | undefined>('images', s => s.get(id))
  if (!info || !bytes) throw new Error('Asset no longer exists')
  return new Blob([bytes], {type:info.mimeType})
}
export async function removeAsset(id: string): Promise<void> {
  await write(tx => { tx.objectStore('metadata').delete(id); tx.objectStore('images').delete(id) })
}
export async function renameAsset(id: string, name: string, category: string): Promise<void> {
  if (!name.trim()) throw new Error('Enter an asset name')
  await write(tx => {
    const store = tx.objectStore('metadata')
    const request = store.get(id)
    request.onsuccess = () => {
      const item = request.result as AssetInfo | undefined
      if (!item) { tx.abort(); return }
      store.put({...item,name:name.trim().slice(0,120),category:category.trim().slice(0,60)},id)
    }
  })
}
export async function makeAssetDraft(blob: Blob, name: string, category: string): Promise<AssetDraft> {
  if (!(ASSET_TYPES as readonly string[]).includes(blob.type)) throw new Error('Use PNG, JPEG or WebP')
  if (blob.size > 40*1024*1024) throw new Error('Asset exceeds 40 MB')
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  try {
    const width = bitmap.width, height = bitmap.height
    if (!width || !height || width*height>32_000_000) throw new Error('Asset exceeds 32 MP')
    const scale = Math.min(1,180/Math.max(width,height))
    canvas.width = Math.max(1,Math.round(width*scale))
    canvas.height = Math.max(1,Math.round(height*scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
    return {name,category,mimeType:blob.type,width,height,thumbnail:canvas.toDataURL('image/png')}
  } finally {bitmap.close();canvas.width=canvas.height=0}
}

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { watch } from 'vue'
import { IDBDatabase, IDBFactory, IDBObjectStore, IDBIndex } from 'fake-indexeddb'
import JSZip from 'jszip'
import { useHistoryStore } from '../../src/stores/history'
import type { HistoryEntry } from '../../src/types'

const b64 = (text: string) => btoa(text)

function newEntry(n: number, extra: Partial<HistoryEntry> = {}): Omit<HistoryEntry, 'id' | 'timestamp'> {
  return {
    prompt: `prompt ${n}`,
    config: { provider: 'gemini', model: 'gemini-3.1-flash-image', aspectRatio: '1:1' },
    imageBase64: b64(`image ${n}`),
    imageMimeType: 'image/png',
    ...extra,
  }
}

/** A store backed by the current (per-test) IndexedDB, as after a page reload. */
async function freshStore() {
  setActivePinia(createPinia())
  const store = useHistoryStore()
  await store.init()
  return store
}

async function originals(store: ReturnType<typeof useHistoryStore>): Promise<HistoryEntry[]> {
  return Promise.all(store.entries.map(entry => store.getEntry(entry.id)))
}
let now = 1_000
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  // No canvas in tests: WebP re-encoding falls back to the original image.
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('unsupported')))
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 1_000))
  localStorage.removeItem('banacanvas-history')
})

describe('persistence', () => {
  it('preserves generation identity across saving and reloading', async () => {
    const store = await freshStore()
    const identity = {
      id: 'generated-image', timestamp: 123, downloadName: 'banacanvas-gemini-3.1-flash-2K-20261116-173530123-1',
      batch: { id: 'original-batch', timestamp: 100, sequence: 3 },
    }

    const saved = await store.addEntry({ ...newEntry(1), ...identity })

    expect(saved).toMatchObject(identity)
    expect((await freshStore()).entries[0]).toMatchObject(identity)
  })

  it('persists repaired old batch names across reloads, deletion and export/import', async () => {
    const legacy = [1, 2, 3].map((n) => ({
      ...newEntry(n), id: `legacy-${n}`, prompt: 'same batch', timestamp: n * 10_000, inputImages: [],
    }))
    localStorage.setItem('banacanvas-history', JSON.stringify(legacy))
    const store = await freshStore()
    expect(store.entries.map((entry) => entry.batch?.sequence)).toEqual([3, 2, 1])
    expect(store.entries.every((entry) => entry.batch?.timestamp === 10_000)).toBe(true)
    expect(store.entries.map((entry) => entry.downloadName?.replace(/-\d+$/, ''))[0])
      .toBe(store.entries[2]!.downloadName?.replace(/-\d+$/, ''))
    const originalNames = store.entries.slice(0, 2).map((entry) => entry.downloadName)
    await store.removeEntry('legacy-1')
    const reloaded = await freshStore()
    expect(reloaded.entries.map((entry) => entry.downloadName)).toEqual(originalNames)
    expect(reloaded.entries.map((entry) => entry.batch?.sequence)).toEqual([3, 2])
    const file = new File([await reloaded.exportZip()], 'history.zip')
    vi.stubGlobal('indexedDB', new IDBFactory())
    const imported = await freshStore()
    await imported.importZip(file, 'overwrite')
    expect(imported.entries).toEqual(reloaded.entries)
  })

  it('still loads images when optional old batch naming migration cannot be saved', async () => {
    const initial = await freshStore()
    await initial.addEntry({ ...newEntry(1), prompt: 'same batch' })
    await initial.addEntry({ ...newEntry(2), prompt: 'same batch' })
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    const store = await freshStore()
    expect(store.ready).toBe(true)
    expect(store.initError).toBeNull()
    expect(store.entries.map((entry) => entry.batch?.sequence)).toEqual([2, 1])
    put.mockRestore()
    expect((await freshStore()).entries).toEqual(store.entries)
  })

  it('adds entries newest first and keeps them across reloads', async () => {
    const store = await freshStore()

    const first = await store.addEntry(newEntry(1))
    const second = await store.addEntry(newEntry(2))

    expect(first.id).toEqual(expect.any(String))
    expect(second.timestamp).toBeGreaterThan(first.timestamp)
    expect(store.entries.map((e) => e.prompt)).toEqual(['prompt 2', 'prompt 1'])

    const reloaded = await freshStore()
    expect(reloaded.entries).toEqual(store.entries)
  })

  it('keeps the original image when WebP re-encoding is unavailable', async () => {
    const store = await freshStore()

    const entry = await store.addEntry(newEntry(1))

    expect(entry.imageBase64).toBe(b64('image 1'))
    expect(entry.imageMimeType).toBe('image/png')
  })

  it('stores reference images and upgrades the legacy single-image fields', async () => {
    const store = await freshStore()

    const entry = await store.addEntry(newEntry(1, { inputImageBase64: b64('ref'), inputImageMimeType: 'image/jpeg' }))

    expect(entry.inputImages).toEqual([{ base64: b64('ref'), mimeType: 'image/jpeg' }])
    expect(entry).not.toHaveProperty('inputImageBase64')
    expect(entry).not.toHaveProperty('inputImageMimeType')
  })

  it('migrates legacy localStorage history once', async () => {
    const legacy: HistoryEntry[] = [
      { ...newEntry(1), id: 'old-1', timestamp: 10 },
      { ...newEntry(2), id: 'old-2', timestamp: 20 },
    ]
    localStorage.setItem('banacanvas-history', JSON.stringify(legacy))

    const store = await freshStore()

    expect(store.entries.map((e) => e.id)).toEqual(['old-2', 'old-1'])
    expect(localStorage.getItem('banacanvas-history')).toBeNull()
    expect((await freshStore()).entries).toHaveLength(2)
  })
})

describe('removal', () => {
  it('removes selected entries from memory and storage', async () => {
    const store = await freshStore()
    const a = await store.addEntry(newEntry(1))
    const b = await store.addEntry(newEntry(2))
    const c = await store.addEntry(newEntry(3))

    await store.removeEntries([a.id, c.id])

    expect(store.entries.map((e) => e.id)).toEqual([b.id])
    expect((await freshStore()).entries.map((e) => e.id)).toEqual([b.id])
  })

  it('deletes a batch in one transaction and updates the list once after commit, keeping concurrent additions', async () => {
    const store = await freshStore()
    const a = await store.addEntry(newEntry(1))
    const b = await store.addEntry(newEntry(2))
    const c = await store.addEntry(newEntry(3))
    const transactions = new Set<IDBTransaction>()
    const original = IDBObjectStore.prototype.delete
    const del = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
      transactions.add(this.transaction)
      return original.call(this, key)
    })
    const updates: string[][] = []
    const stop = watch(() => store.entries.map((e) => e.id), (ids) => updates.push(ids), { flush: 'sync' })

    const deletion = store.removeEntries([a.id, b.id, a.id])
    expect(store.entries.map((e) => e.id)).toEqual([c.id, b.id, a.id])
    const added = { ...store.entries[0]!, id: 'added-during-deletion' }
    store.entries = [added, ...store.entries]
    await deletion
    stop()

    expect(del).toHaveBeenCalledTimes(2)
    expect(transactions.size).toBe(1)
    expect(updates).toEqual([[added.id, c.id, b.id, a.id], [added.id, c.id]])
    expect((await freshStore()).entries.map((e) => e.id)).toEqual([c.id])
  })

  it('keeps every entry when a batch deletion aborts', async () => {
    const store = await freshStore()
    const a = await store.addEntry(newEntry(1))
    const b = await store.addEntry(newEntry(2))
    const before = store.entries
    const original = IDBObjectStore.prototype.delete
    const del = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (this: IDBObjectStore, key) {
      const req = original.call(this, key)
      if (key === a.id) this.transaction.abort()
      return req
    })

    await expect(store.removeEntries([b.id, a.id])).rejects.toBeDefined()

    expect(store.entries).toBe(before)
    del.mockRestore()
    expect((await freshStore()).entries.map((e) => e.id)).toEqual([b.id, a.id])
  })

  it('does not open a transaction for an empty removal', async () => {
    const store = await freshStore()
    await store.addEntry(newEntry(1))
    const before = store.entries
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')

    await store.removeEntries([])

    expect(transaction).not.toHaveBeenCalled()
    expect(store.entries).toBe(before)
  })

  it('removes a single entry', async () => {
    const store = await freshStore()
    const a = await store.addEntry(newEntry(1))

    await store.removeEntry(a.id)

    expect(store.entries).toEqual([])
  })

  it('clears everything', async () => {
    const store = await freshStore()
    await store.addEntry(newEntry(1))
    await store.addEntry(newEntry(2))

    await store.clearAll()

    expect(store.entries).toEqual([])
    expect((await freshStore()).entries).toEqual([])
  })
})

describe('export and import', () => {
  async function exportedArchive() {
    const store = await freshStore()
    await store.addEntry(newEntry(1, { textResponse: 'hello', downloadName: 'banacanvas-model-2K-20261116-173530123-1' }))
    await store.addEntry(newEntry(2, {
      inputImages: [
        { base64: b64('ref a'), mimeType: 'image/png' },
        { base64: b64('ref b'), mimeType: 'image/jpeg' },
      ],
    }))
    const snapshot = await originals(store)
    expect(store.entries.every(e => !('imageBase64' in e) && !('inputImages' in e))).toBe(true)
    const file = new File([await store.exportZip()], 'history.zip')
    return { file, snapshot }
  }

  it('round-trips entries, images and references', async () => {
    const { file, snapshot } = await exportedArchive()
    vi.stubGlobal('indexedDB', new IDBFactory())
    const target = await freshStore()

    const count = await target.importZip(file, 'overwrite')

    expect(count).toBe(2)
    expect(await originals(target)).toEqual(snapshot)
    expect(await originals(await freshStore())).toEqual(snapshot)
  })

  it('exports only selected records with full original bytes and leaves the database unchanged', async () => {
    const store = await freshStore()
    const first = await store.addEntry(newEntry(1, { inputImages: [{ base64: b64('ref'), mimeType: 'image/png' }] }))
    await store.addEntry(newEntry(2))
    const zip = await JSZip.loadAsync(await store.exportZip([first.id]))
    const metadata = JSON.parse(await zip.file('metadata.json')!.async('string'))
    expect(metadata.map((e: { id: string }) => e.id)).toEqual([first.id])
    expect(await zip.file('images/' + first.id + '.png')!.async('base64')).toBe(first.imageBase64)
    expect(await zip.file('images/' + first.id + '_input_0.png')!.async('base64')).toBe(b64('ref'))
    expect(store.entries).toHaveLength(2)
    expect(await store.getEntry(first.id)).toEqual(first)
  })

  it('writes metadata.json and an images folder', async () => {
    const { file, snapshot } = await exportedArchive()

    const zip = await JSZip.loadAsync(file)
    const metadata = JSON.parse(await zip.file('metadata.json')!.async('string'))

    const withRefs = snapshot.find((e) => e.inputImages?.length)!
    const meta = metadata.find((m: { id: string }) => m.id === withRefs.id)
    expect(meta).not.toHaveProperty('imageBase64')
    expect(meta.imageFile).toBe(`${withRefs.id}.png`)
    expect(meta.inputImageFiles).toEqual([`${withRefs.id}_input_0.png`, `${withRefs.id}_input_1.jpeg`])
    expect(zip.file(`images/${withRefs.id}_input_1.jpeg`)).not.toBeNull()
  })

  it('merges without duplicating existing entries', async () => {
    const { file, snapshot } = await exportedArchive()
    const store = await freshStore()
    const extra = await store.addEntry(newEntry(3))

    const count = await store.importZip(file, 'merge')

    expect(count).toBe(0)
    expect(store.entries.map((e) => e.id)).toEqual([extra.id, ...snapshot.map((e) => e.id)])
  })

  it('overwrite replaces existing entries', async () => {
    const { file, snapshot } = await exportedArchive()
    vi.stubGlobal('indexedDB', new IDBFactory())
    const store = await freshStore()
    await store.addEntry(newEntry(9))

    await store.importZip(file, 'overwrite')

    expect(store.entries.map((e) => e.id)).toEqual(snapshot.map((e) => e.id))
    expect((await freshStore()).entries).toHaveLength(2)
  })

  it('imports legacy archives with a single inputImageFile and .jpg names', async () => {
    const zip = new JSZip()
    zip.file('metadata.json', JSON.stringify([{
      id: 'legacy',
      timestamp: 5,
      prompt: 'old',
      config: { model: 'gemini-3.1-flash-image' },
      imageFile: 'legacy.jpg',
      inputImageFile: 'legacy_input.webp',
    }]))
    zip.file('images/legacy.jpg', b64('main'), { base64: true })
    zip.file('images/legacy_input.webp', b64('ref'), { base64: true })
    const store = await freshStore()

    await store.importZip(new File([await zip.generateAsync({ type: 'blob' })], 'old.zip'), 'merge')

    expect(await originals(store)).toEqual([{
      id: 'legacy',
      timestamp: 5,
      prompt: 'old',
      config: { model: 'gemini-3.1-flash-image' },
      imageBase64: b64('main'),
      imageMimeType: 'image/jpeg',
      inputImages: [{ base64: b64('ref'), mimeType: 'image/webp' }],
    }])
  })

  it('rejects archives without metadata.json', async () => {
    const zip = new JSZip()
    zip.file('readme.txt', 'nope')
    const store = await freshStore()

    await expect(store.importZip(new File([await zip.generateAsync({ type: 'blob' })], 'bad.zip'), 'merge'))
      .rejects.toThrow('metadata.json not found')
  })

  it('rejects archives with missing images and leaves history untouched', async () => {
    const zip = new JSZip()
    zip.file('metadata.json', JSON.stringify([{ id: 'x', timestamp: 1, prompt: 'p', config: {}, imageFile: 'x.png' }]))
    const store = await freshStore()
    const kept = await store.addEntry(newEntry(1))

    await expect(store.importZip(new File([await zip.generateAsync({ type: 'blob' })], 'bad.zip'), 'overwrite'))
      .rejects.toThrow('image x.png not found')
    expect(store.entries.map((e) => e.id)).toEqual([kept.id])
    expect((await freshStore()).entries.map((e) => e.id)).toEqual([kept.id])
  })
})

describe('initialization and transaction failures', () => {
  it('shares initialization, waits before saving and does not reload initialized state', async () => {
    const open = vi.spyOn(indexedDB, 'open')
    setActivePinia(createPinia())
    const store = useHistoryStore()
    const first = store.init()
    const second = store.init()
    expect(store.initializing).toBe(true)
    const saving = store.addEntry(newEntry(1))
    await Promise.all([first, second, saving])
    expect(open).toHaveBeenCalledTimes(1)
    expect(store.ready).toBe(true)
    expect(store.initializing).toBe(false)
    expect(store.initError).toBeNull()
    await store.init()
    expect(open).toHaveBeenCalledTimes(1)
    expect(store.entries).toHaveLength(1)
    expect((await freshStore()).entries).toEqual(store.entries)
  })

  it('exposes initialization errors, rejects writes and allows retry', async () => {
    setActivePinia(createPinia())
    const store = useHistoryStore()
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError')
    })
    await expect(store.addEntry(newEntry(1))).rejects.toThrow('Storage unavailable')
    expect(store.ready).toBe(false)
    expect(store.initializing).toBe(false)
    expect(store.initError).toBe('Storage unavailable')
    expect(store.entries).toEqual([])
    open.mockRestore()
    await store.addEntry(newEntry(1))
    expect(store.ready).toBe(true)
    expect(store.initError).toBeNull()
    expect((await freshStore()).entries).toHaveLength(1)
  })

  it('closes a connection when reading history fails and retries cleanly', async () => {
    const loaded = await freshStore()
    await loaded.addEntry(newEntry(1))
    const read = vi.spyOn(IDBIndex.prototype, 'openCursor').mockImplementationOnce(() => {
      throw new Error('Read failed')
    })
    setActivePinia(createPinia())
    const store = useHistoryStore()
    await expect(store.init()).rejects.toThrow('Read failed')
    expect(store.ready).toBe(false)
    expect(store.entries).toEqual([])
    read.mockRestore()
    await store.init()
    expect(store.entries).toEqual(loaded.entries)
  })

  it('keeps legacy history when migration fails and migrates it on retry', async () => {
    const legacy = [{ ...newEntry(1), id: 'legacy', timestamp: 1 }]
    const raw = JSON.stringify(legacy)
    localStorage.setItem('banacanvas-history', raw)
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    setActivePinia(createPinia())
    const store = useHistoryStore()
    await expect(store.init()).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(localStorage.getItem('banacanvas-history')).toBe(raw)
    expect(store.ready).toBe(false)
    put.mockRestore()
    await store.init()
    expect(await originals(store)).toEqual(legacy)
    expect(localStorage.getItem('banacanvas-history')).toBeNull()
  })

  it('does not add phantom entries when storage quota is exceeded', async () => {
    const store = await freshStore()
    const kept = await store.addEntry(newEntry(1))
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    await expect(store.addEntry(newEntry(2))).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await originals(store)).toEqual([kept])
    put.mockRestore()
    expect(await originals(await freshStore())).toEqual([kept])
  })

  it.each(['put', 'clear', 'delete'] as const)('rejects aborted %s transactions without changing memory or storage', async (method) => {
    const store = await freshStore()
    const kept = await store.addEntry(newEntry(1))
    const original = IDBObjectStore.prototype[method]
    const operation = vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
      const req = (original as (...args: unknown[]) => IDBRequest).apply(this, args)
      this.transaction.abort()
      return req
    })
    const action = method === 'put' ? store.addEntry(newEntry(2))
      : method === 'clear' ? store.clearAll() : store.removeEntry(kept.id)
    await expect(action).rejects.toBeDefined()
    expect(await originals(store)).toEqual([kept])
    operation.mockRestore()
    expect(await originals(await freshStore())).toEqual([kept])
  })

  it('rejects asynchronous request errors with the transaction failure reason', async () => {
    const store = await freshStore()
    const kept = await store.addEntry(newEntry(1))
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore) {
      return this.add({ ...kept })
    })
    await expect(store.addEntry(newEntry(2))).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await originals(store)).toEqual([kept])
    put.mockRestore()
    expect(await originals(await freshStore())).toEqual([kept])
  })

  it('rolls back overwrite import if writing fails after clearing', async () => {
    const zip = new JSZip()
    zip.file('metadata.json', JSON.stringify([{ id: 'new', timestamp: 1, prompt: 'p', config: {}, imageFile: 'new.png' }]))
    zip.file('images/new.png', b64('new'), { base64: true })
    const file = new File([await zip.generateAsync({ type: 'blob' })], 'history.zip')
    const store = await freshStore()
    const kept = await store.addEntry(newEntry(1))
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new DOMException('Full', 'QuotaExceededError')
    })
    await expect(store.importZip(file, 'overwrite')).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await originals(store)).toEqual([kept])
    put.mockRestore()
    expect(await originals(await freshStore())).toEqual([kept])
  })

  it('resolves encoding fallback when FileReader fails instead of hanging', async () => {
    const store = await freshStore()
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1, height: 1, close: vi.fn() }))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => callback(new Blob(['webp'], { type: 'image/webp' })))
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      this.dispatchEvent(new ProgressEvent('error'))
    })
    const entry = await store.addEntry(newEntry(1))
    expect(entry.imageBase64).toBe(b64('image 1'))
    expect(entry.imageMimeType).toBe('image/png')
  })

  it('exports existing data even when called before initialization', async () => {
    const initial = await freshStore()
    await initial.addEntry(newEntry(1))
    setActivePinia(createPinia())
    const store = useHistoryStore()
    const zip = await JSZip.loadAsync(await store.exportZip())
    expect(JSON.parse(await zip.file('metadata.json')!.async('string'))).toHaveLength(1)
  })
})

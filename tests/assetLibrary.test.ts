import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { saveAsset, listAssets, loadAsset, renameAsset, removeAsset } from '../src/assetLibrary'

describe('asset library', () => {
  it('stores independent image bytes with metadata, supports rename and removal', async () => {
    const bytes = Uint8Array.from([137,80,78,71,13,10,26,10]).buffer
    const asset = await saveAsset({name:'JJ-CCR test',category:'Equipment',mimeType:'image/png',width:1,height:1,thumbnail:''},bytes)
    try {
      expect((await listAssets()).find(a=>a.id===asset.id)?.size).toBe(8)
      const blob = await loadAsset(asset.id)
      expect(blob.type).toBe('image/png')
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(bytes))
      await renameAsset(asset.id,'DSV test','CCR')
      expect((await listAssets()).find(a=>a.id===asset.id)).toMatchObject({name:'DSV test',category:'CCR'})
    } finally { await removeAsset(asset.id) }
    expect((await listAssets()).some(a=>a.id===asset.id)).toBe(false)
    await expect(loadAsset(asset.id)).rejects.toThrow('Asset no longer exists')
  })
  it('rejects unnamed or unsupported assets before writing', async () => {
    const draft = {name:' ',category:'',mimeType:'image/png',width:1,height:1,thumbnail:''}
    await expect(saveAsset(draft,new Uint8Array([1]).buffer)).rejects.toThrow('name')
    await expect(saveAsset({...draft,name:'Test',mimeType:'text/html'},new Uint8Array([1]).buffer)).rejects.toThrow('PNG')
  })
})

import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { exportProject, importProject, saveLastProject, readLastProject, validateSettings, type WorkspaceProject } from '../src/workspaceProject'

const settings = {x:50.7,y:19.8,width:43,heightStretch:1.2,rotation:-0.4,opacity:95,cutoff:8,crop:true}
const bytes = Uint8Array.from([137,80,78,71,13,10,26,10])
const project:WorkspaceProject={version:1,savedAt:123,base:new Blob([bytes],{type:'image/png'}),overlay:new Blob([bytes],{type:'image/png'}),settings}
describe('workspace project',()=>{
  it('roundtrips image bytes and transforms through project ZIP',async()=>{
    const restored=await importProject(await exportProject(project))
    expect(restored.settings).toEqual(settings)
    expect(restored.base?.type).toBe('image/png')
    expect(new Uint8Array(await restored.overlay!.arrayBuffer())).toEqual(bytes)
  })
  it('persists a complete last workspace and replaces it with a newer snapshot',async()=>{
    await saveLastProject(project)
    const next={...project,savedAt:456,settings:{...settings,width:51.4}}
    await saveLastProject(next)
    const restored=await readLastProject()
    expect(restored?.savedAt).toBe(456)
    expect(restored?.settings.width).toBe(51.4)
    expect(new Uint8Array(await restored!.base!.arrayBuffer())).toEqual(bytes)
  })
  it('rejects malformed settings and non-project archives',async()=>{
    expect(()=>validateSettings({...settings,width:-1})).toThrow('width')
    expect(()=>validateSettings({...settings,crop:'yes'})).toThrow('crop')
    await expect(importProject(new Blob(['not a ZIP']))).rejects.toThrow()
  })
})

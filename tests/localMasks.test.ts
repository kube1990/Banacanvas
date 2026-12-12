import {describe,expect,it} from 'vitest'
import {validateStrokes,type MaskStroke} from '../src/localMasks'
import {exportProject,importProject,type WorkspaceProject} from '../src/workspaceProject'
const stroke:MaskStroke={mode:'paint',size:0.04,hardness:0.8,points:[{x:0.2,y:0.5},{x:0.3,y:0.6}]}
describe('local retouch masks',()=>{
  it('accepts normalized brush coordinates and creates independent copies',()=>{
    const result=validateStrokes([stroke])
    expect(result).toEqual([stroke])
    expect(result[0]?.points).not.toBe(stroke.points)
  })
  it('rejects out-of-image points and invalid brush parameters',()=>{
    expect(()=>validateStrokes([{...stroke,points:[{x:-0.1,y:0.5}]}])).toThrow()
    expect(()=>validateStrokes([{...stroke,size:1}])).toThrow()
    expect(()=>validateStrokes([{...stroke,hardness:2}])).toThrow()
  })
  it('keeps brush edits and image bytes in a project archive',async()=>{
    const project:WorkspaceProject={version:1,savedAt:123,base:new Blob([new Uint8Array([1,2])],{type:'image/png'}),overlay:null,settings:{x:50,y:50,width:70,heightStretch:1,rotation:0,opacity:100,cutoff:8,crop:false},baseMask:[stroke]}
    const restored=await importProject(await exportProject(project))
    expect(restored.baseMask).toEqual([stroke])
    expect(restored.overlayMask).toEqual([])
    expect(new Uint8Array(await restored.base!.arrayBuffer())).toEqual(new Uint8Array([1,2]))
  })
  it('allows old projects without mask properties',()=>{
    expect(validateStrokes(undefined)).toEqual([])
  })
})

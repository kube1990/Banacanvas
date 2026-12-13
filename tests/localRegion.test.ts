import {describe,it,expect} from 'vitest'
import {pixelRegion,regionOutputSize} from '../src/localRegion'
describe('Extract Region',()=>{
  it('maps reverse drag to original pixel rectangle',()=>{
    expect(pixelRegion({x:800,y:900},{x:200,y:100},1530,2720)).toEqual({x:200,y:100,width:600,height:800})
  })
  it('clamps selection to image edges',()=>{
    expect(pixelRegion({x:-50,y:-10},{x:1000,y:2000},600,800)).toEqual({x:0,y:0,width:600,height:800})
  })
  it('preserves exact dimensions at 1x and scales both axes',()=>{
    const r={x:200,y:100,width:600,height:800}
    expect(regionOutputSize(r,1)).toEqual({width:600,height:800})
    expect(regionOutputSize(r,4)).toEqual({width:2400,height:3200})
  })
  it('rejects empty crops and oversized outputs',()=>{
    expect(()=>regionOutputSize({x:0,y:0,width:0,height:800},1)).toThrow()
    expect(()=>regionOutputSize({x:0,y:0,width:4000,height:4000},4)).toThrow()
  })
})

import { describe, expect, it } from 'vitest'
import { blendLockedPixels } from '../src/pixelLock'
const source=new Uint8ClampedArray([10,20,30,255,40,50,60,255,100,100,100,255])
const edit=new Uint8ClampedArray([250,240,230,255,70,80,90,255,200,200,200,255])
const mask=new Uint8ClampedArray([0,0,0,0,0,0,0,255,0,0,0,128])
describe('region Pixel Lock',()=>{
  it('copies protected source pixels exactly, replaces fully selected pixels and blends only within mask',()=>{
    const result=blendLockedPixels(source,edit,mask)
    expect(Array.from(result.output)).toEqual([10,20,30,255,70,80,90,255,150,150,150,255])
    expect(result.protectedPixels).toBe(1)
    expect(result.totalPixels).toBe(3)
    expect(Array.from(source)).toEqual([10,20,30,255,40,50,60,255,100,100,100,255])
  })
  it('rejects transparent sources and results',()=>{
    const bad=source.slice();bad[3]=0
    expect(()=>blendLockedPixels(bad,edit,mask)).toThrow('opaque')
    expect(()=>blendLockedPixels(source,bad,mask)).toThrow('opaque')
  })
  it('rejects incompatible sizes, empty masks and fully selected masks',()=>{
    expect(()=>blendLockedPixels(source,edit,new Uint8ClampedArray(4))).toThrow('size')
    expect(()=>blendLockedPixels(source,edit,new Uint8ClampedArray(12))).toThrow('Mask')
    expect(()=>blendLockedPixels(source,edit,new Uint8ClampedArray(12).fill(255))).toThrow('Mask')
  })
})

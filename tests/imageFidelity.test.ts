import { describe, expect, it } from 'vitest'
import { differenceHeatmap, featherInsideMask, measureFidelity } from '../src/imageFidelity'
function rgb(values:number[]) {return new Uint8ClampedArray(values.flatMap(v=>[v,v,v,255]))}
function mask(values:number[]) {return new Uint8ClampedArray(values.flatMap(v=>[0,0,0,v]))}
describe('precision fidelity',()=>{
  it('separates intended edits from protected drift',()=>{
    const r=measureFidelity(rgb([0,10,20]),rgb([0,30,80]),mask([0,0,255]))
    expect(r.all.mae).toBeCloseTo(80/3)
    expect(r.protected.mae).toBe(10)
    expect(r.protected.exact).toBe(1)
    expect(r.protected.changedAbove10).toBe(1)
    expect(r.editable.mae).toBe(60)
    expect(r.protected.psnr).toBeCloseTo(10*Math.log10(255*255/200))
  })
  it('handles exact and empty regions without NaN',()=>{
    const r=measureFidelity(rgb([10]),rgb([10]),mask([0]))
    expect(r.protected.mae).toBe(0)
    expect(r.protected.psnr).toBeNull()
    expect(r.editable.mae).toBeNull()
  })
  it('feathers strictly inside the original editable boundary',()=>{
    const m=mask([0,255,255,255,255,255,0])
    const output=featherInsideMask(m,7,1,2)
    expect(Array.from(output).filter((_,i)=>i%4===3)).toEqual([0,85,170,255,170,85,0])
    expect(m[7]).toBe(255)
    expect(featherInsideMask(m,7,1,0)).toBe(m)
  })
  it('protects holes and retains existing antialiasing',()=>{
    const m=mask([255,50,255,0,255,255,255,255,255])
    const out=featherInsideMask(m,3,3,1)
    expect(out[15]).toBe(0)
    expect(out[7]).toBe(50)
    expect(out[3]).toBe(128)
    expect(out[19]).toBe(128)
  })
  it('rejects invalid dimensions and feather radius',()=>{
    expect(()=>featherInsideMask(mask([0]),2,1,1)).toThrow('size')
    expect(()=>featherInsideMask(mask([0]),1,1,65)).toThrow('Feather')
    expect(()=>measureFidelity(rgb([0]),rgb([0,1]),mask([0]))).toThrow('mismatch')
  })
  it('uses a fixed difference scale and preserves sparse peaks when reducing',()=>{
    const raw=differenceHeatmap(rgb([0,0,0,0]),rgb([0,0,0,40]),4,1,2)
    expect(raw.width).toBe(2)
    expect(Array.from(raw.rgba)).toEqual([0,0,0,255,255,220,0,255])
  })
})

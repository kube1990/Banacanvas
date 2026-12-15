import {describe,expect,it} from 'vitest'
import {refineMaskAlpha} from '../src/maskRefine'
function mask(v:number[]){return new Uint8ClampedArray(v.flatMap(a=>[0,0,0,a]))}
function alpha(v:Uint8ClampedArray){return Array.from(v).filter((_,i)=>i%4===3)}
describe('mask refinement',()=>{
  it('expands by Manhattan distance without mutating input',()=>{
    const e=mask([0,0,255,0,0]),p=mask([0,0,0,0,0])
    expect(alpha(refineMaskAlpha(e,p,5,1,1))).toEqual([0,255,255,255,0])
    expect(alpha(e)).toEqual([0,0,255,0,0])
  })
  it('explicit protection wins over selection and expansion',()=>{
    expect(alpha(refineMaskAlpha(mask([0,255,0,0]),mask([0,1,255,0]),4,1,2))).toEqual([255,0,0,255])
  })
  it('preserves soft alpha without expansion',()=>{
    expect(alpha(refineMaskAlpha(mask([0,50,255]),mask([0,0,1]),3,1,0))).toEqual([0,50,0])
  })
  it('handles two-dimensional boundaries',()=>{
    expect(alpha(refineMaskAlpha(mask([0,0,0,0,255,0,0,0,0]),mask(Array(9).fill(0)),3,3,1))).toEqual([0,255,0,255,255,255,0,255,0])
  })
  it('contracts a 3x3 solid mask to its center',()=>{
    expect(alpha(refineMaskAlpha(mask(Array(9).fill(255)),mask(Array(9).fill(0)),3,3,-1))).toEqual([0,0,0,0,255,0,0,0,0])
  })
  it('contracts around a hole and preserves explicit protection',()=>{
    const a=Array(25).fill(255);a[12]=0
    const p=Array(25).fill(0);p[6]=255
    const out=alpha(refineMaskAlpha(mask(a),mask(p),5,5,-1))
    expect(out.filter(Boolean).length).toBe(3)
  })
  it('rejects invalid grid and expansion',()=>{
    expect(()=>refineMaskAlpha(mask([0]),mask([0]),2,1,0)).toThrow('size')
    expect(()=>refineMaskAlpha(mask([0]),mask([0]),1,1,129)).toThrow('Expansion')
  })
})

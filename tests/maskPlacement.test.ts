import {describe,expect,it} from 'vitest'
import {compositeToSource,type MaskPlacement} from '../src/maskPlacement'
const placement:MaskPlacement={x:.5,y:.25,width:.4,height:.2,rotation:0,opacity:1,crop:{x:.1,y:.2,width:.8,height:.5}}
describe('contextual retouch placement',()=>{
  it('maps the composite center to the cropped source center',()=>{
    const p=compositeToSource({x:.5,y:.25},400,800,placement)
    expect(p.x).toBeCloseTo(.5);expect(p.y).toBeCloseTo(.45)
  })
  it('maps stretched overlay edges to original source crop',()=>{
    const p=compositeToSource({x:.3,y:.15},400,800,placement)
    expect(p.x).toBeCloseTo(.1);expect(p.y).toBeCloseTo(.2)
  })
  it('reverses rotation in image pixel coordinates',()=>{
    const p=compositeToSource({x:.5,y:.35},400,800,{...placement,rotation:90})
    expect(p.x).toBeCloseTo(.9);expect(p.y).toBeCloseTo(.45)
  })
})

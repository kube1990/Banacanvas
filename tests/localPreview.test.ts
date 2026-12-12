import { describe, expect, it } from 'vitest'
import { fitPreview, clampPreviewPan, anchoredPreviewPan } from '../src/localPreview'

describe('fullscreen preview geometry', () => {
  it('fits portrait and landscape images without distortion', () => {
    expect(fitPreview({width:400,height:800},0.5)).toEqual({width:400,height:800})
    expect(fitPreview({width:400,height:800},2)).toEqual({width:400,height:200})
  })
  it('limits panning to image edges and recenters at fit', () => {
    const view = {width:400,height:800}, fit = {width:400,height:800}
    expect(clampPreviewPan({x:500,y:-600},view,fit,2)).toEqual({x:200,y:-400})
    expect(clampPreviewPan({x:500,y:-600},view,fit,1)).toEqual({x:0,y:0})
  })
  it('keeps the pinch anchor stable when the midpoint moves', () => {
    expect(anchoredPreviewPan({x:0,y:0},{x:40,y:80},{x:50,y:100},2)).toEqual({x:-30,y:-60})
    expect(anchoredPreviewPan({x:10,y:20},{x:40,y:80},{x:50,y:100},1)).toEqual({x:20,y:40})
  })
})

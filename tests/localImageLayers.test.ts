import { describe, expect, it } from 'vitest'
import { cleanAlpha, alphaBounds } from '../src/localImageLayers'

describe('local image layers', () => {
  it('removes only weak alpha and keeps RGB and stronger alpha untouched', () => {
    const pixels = new Uint8ClampedArray([11,22,33,0, 44,55,66,8, 77,88,99,9, 100,110,120,255])
    expect(cleanAlpha(pixels, 8)).toBe(1)
    expect([...pixels]).toEqual([11,22,33,0, 44,55,66,0, 77,88,99,9, 100,110,120,255])
    expect(cleanAlpha(pixels, 0)).toBe(0)
  })
  it('finds visible bounds and handles an empty layer', () => {
    const pixels = new Uint8ClampedArray(4 * 4 * 3)
    pixels[(1*4+1)*4+3] = 255
    pixels[(2*4+2)*4+3] = 10
    expect(alphaBounds(pixels,4,3)).toEqual({ x:1,y:1,width:2,height:2 })
    expect(alphaBounds(new Uint8ClampedArray(16),2,2)).toBeNull()
  })
})

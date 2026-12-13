import type { MaskPoint } from './localMasks'
export interface MaskPlacement {x:number;y:number;width:number;height:number;rotation:number;opacity:number;crop:{x:number;y:number;width:number;height:number}}
/** Placement and crop are normalized to their respective image dimensions. */
export function compositeToSource(p:MaskPoint,viewWidth:number,viewHeight:number,t:MaskPlacement):MaskPoint {
  const dx=(p.x-t.x)*viewWidth,dy=(p.y-t.y)*viewHeight
  const angle=t.rotation*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle)
  return {x:t.crop.x+((dx*c+dy*s)/(t.width*viewWidth)+0.5)*t.crop.width,
    y:t.crop.y+((-dx*s+dy*c)/(t.height*viewHeight)+0.5)*t.crop.height}
}
export function drawPlacedLayer(ctx:CanvasRenderingContext2D,source:CanvasImageSource,sourceWidth:number,sourceHeight:number,w:number,h:number,t:MaskPlacement) {
  const dw=t.width*w,dh=t.height*h
  ctx.save()
  ctx.translate(t.x*w,t.y*h);ctx.rotate(t.rotation*Math.PI/180);ctx.globalAlpha=t.opacity
  ctx.drawImage(source,t.crop.x*sourceWidth,t.crop.y*sourceHeight,t.crop.width*sourceWidth,t.crop.height*sourceHeight,-dw/2,-dh/2,dw,dh)
  ctx.restore()
}

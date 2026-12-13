export interface PixelRegion { x:number; y:number; width:number; height:number }
export function pixelRegion(a:{x:number;y:number},b:{x:number;y:number},w:number,h:number):PixelRegion {
  const clamp=(n:number,max:number)=>Math.min(max,Math.max(0,n))
  const x=Math.round(clamp(Math.min(a.x,b.x),w)),y=Math.round(clamp(Math.min(a.y,b.y),h))
  const right=Math.round(clamp(Math.max(a.x,b.x),w)),bottom=Math.round(clamp(Math.max(a.y,b.y),h))
  return {x,y,width:right-x,height:bottom-y}
}
export function regionOutputSize(r:PixelRegion,factor:number){
  if(![1,2,3,4].includes(factor)||r.width<1||r.height<1||!Number.isSafeInteger(r.width)||!Number.isSafeInteger(r.height))throw new Error('Select a valid region')
  const width=r.width*factor,height=r.height*factor
  if(width*height>32_000_000||width>8192||height>8192)throw new Error('Output exceeds local limit (32 MP / 8192 px per side). Select a smaller region or scale.')
  return {width,height}
}
export function cropRegion(image:HTMLImageElement,r:PixelRegion,factor:number):HTMLCanvasElement {
  const {width,height}=regionOutputSize(r,factor)
  if(r.x<0||r.y<0||r.x+r.width>image.naturalWidth||r.y+r.height>image.naturalHeight)throw new Error('Region outside image')
  const c=document.createElement('canvas');c.width=width;c.height=height
  const ctx=c.getContext('2d')
  if(!ctx)throw new Error('Canvas unavailable')
  ctx.imageSmoothingEnabled=factor>1;ctx.imageSmoothingQuality='high'
  ctx.drawImage(image,r.x,r.y,r.width,r.height,0,0,width,height)
  return c
}

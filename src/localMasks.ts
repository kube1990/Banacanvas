export interface MaskPoint {x:number;y:number}
export interface MaskStroke { mode:'paint'|'restore'; size:number; hardness:number; points:MaskPoint[] }
export const MAX_STROKES=200
export const MAX_POINTS=600

export function validateStrokes(value:unknown):MaskStroke[] {
  if(value===undefined)return []
  if(!Array.isArray(value)||value.length>MAX_STROKES)throw new Error('Invalid mask strokes')
  return value.map((s:MaskStroke)=>{
    if(!s || !['paint','restore'].includes(s.mode) || !Number.isFinite(s.size)||s.size<0.002||s.size>0.3 ||
       !Number.isFinite(s.hardness)||s.hardness<0||s.hardness>1||!Array.isArray(s.points)||!s.points.length||s.points.length>MAX_POINTS)
      throw new Error('Invalid mask stroke')
    const points=s.points.map(p=>{
      if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>1||p.y<0||p.y>1)throw new Error('Invalid mask point')
      return {x:p.x,y:p.y}
    })
    return {mode:s.mode,size:s.size,hardness:s.hardness,points}
  })
}

/** Brush diameter is relative to the shorter original image side. */
export function paintStroke(ctx:CanvasRenderingContext2D,stroke:MaskStroke,w:number,h:number) {
  const radius=Math.max(0.5,stroke.size*Math.min(w,h)/2)
  ctx.save()
  ctx.globalCompositeOperation=stroke.mode==='paint'?'source-over':'destination-out'
  const stamp=(x:number,y:number)=>{
    if(stroke.hardness>=0.999)ctx.fillStyle='white'
    else {
      const gradient=ctx.createRadialGradient(x,y,radius*stroke.hardness,x,y,radius)
      gradient.addColorStop(0,'rgba(255,255,255,1)');gradient.addColorStop(1,'rgba(255,255,255,0)')
      ctx.fillStyle=gradient
    }
    ctx.beginPath();ctx.arc(x,y,radius,0,2*Math.PI);ctx.fill()
  }
  const first=stroke.points[0]
  if(first)stamp(first.x*w,first.y*h)
  for(let i=1;i<stroke.points.length;i++){
    const a=stroke.points[i-1]!,b=stroke.points[i]!
    const dx=(b.x-a.x)*w,dy=(b.y-a.y)*h
    const steps=Math.max(1,Math.ceil(Math.hypot(dx,dy)/Math.max(1,radius*0.35)))
    for(let j=1;j<=steps;j++)stamp(a.x*w+dx*j/steps,a.y*h+dy*j/steps)
  }
  ctx.restore()
}
export function maskCanvas(w:number,h:number,strokes:readonly MaskStroke[]):HTMLCanvasElement {
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
  const ctx=canvas.getContext('2d')
  if(!ctx)throw new Error('Mask canvas unavailable')
  for(const stroke of strokes)paintStroke(ctx,stroke,w,h)
  return canvas
}
/** White = edit, black = protect. Never erase the base photograph itself. */
export function exportEditMask(w:number,h:number,strokes:readonly MaskStroke[]):HTMLCanvasElement {
  const c=maskCanvas(w,h,strokes),ctx=c.getContext('2d')!
  ctx.globalCompositeOperation='destination-over';ctx.fillStyle='black';ctx.fillRect(0,0,w,h)
  ctx.globalCompositeOperation='source-over'
  return c
}

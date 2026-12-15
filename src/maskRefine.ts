// Signed Manhattan morphology; explicit protection wins.
export function refineMaskAlpha(edit:Uint8ClampedArray,protect:Uint8ClampedArray,w:number,h:number,radius:number) {
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||edit.length!==w*h*4||protect.length!==edit.length) throw new Error('Mask size mismatch')
  if(!Number.isInteger(radius)||radius< -128||radius>128) throw new Error('Expansion must be within -128 to 128 mask pixels')
  const out=new Uint8ClampedArray(edit.length)
  const d=new Uint8Array(w*h),cap=Math.abs(radius)+1
  if(radius){
    for(let p=0;p<d.length;p++) d[p]=radius>0?(edit[p*4+3]!>=128?0:cap):(edit[p*4+3]!<128?0:Math.min(cap,1+p%w,w-p%w,1+Math.floor(p/w),h-Math.floor(p/w)))
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){
      const p=y*w+x
      if(x) d[p]=Math.min(d[p]!,d[p-1]!+1)
      if(y) d[p]=Math.min(d[p]!,d[p-w]!+1)
    }
    for(let y=h-1;y>=0;y--) for(let x=w-1;x>=0;x--){
      const p=y*w+x
      if(x<w-1) d[p]=Math.min(d[p]!,d[p+1]!+1)
      if(y<h-1) d[p]=Math.min(d[p]!,d[p+w]!+1)
    }
  }
  for(let p=0;p<d.length;p++){
    const i=p*4
    out[i]=240;out[i+1]=0;out[i+2]=184
    out[i+3]=protect[i+3]!>0?0:radius<0?(d[p]!<=-radius?0:edit[i+3]!):Math.max(edit[i+3]!,radius&&d[p]!<=radius?255:0)
  }
  return out
}

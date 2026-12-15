export type Fidelity = { pixels:number; exact:number; mae:number|null; psnr:number|null; max:number; changedAbove10:number }
type Acc = {pixels:number;exact:number;abs:number;squared:number;max:number;changedAbove10:number}
function accumulator():Acc { return {pixels:0,exact:0,abs:0,squared:0,max:0,changedAbove10:0} }
function add(a:Acc,r:number,g:number,b:number) {
  a.pixels++; const max=Math.max(r,g,b)
  if(!max) a.exact++
  if(max>10) a.changedAbove10++
  a.abs+=r+g+b; a.squared+=r*r+g*g+b*b; a.max=Math.max(a.max,max)
}
function finish(a:Acc):Fidelity {
  return {pixels:a.pixels,exact:a.exact,mae:a.pixels?a.abs/(3*a.pixels):null,
    psnr:a.pixels&&a.squared?10*Math.log10(255*255*3*a.pixels/a.squared):null,max:a.max,changedAbove10:a.changedAbove10}
}
// Compare browser-decoded RGB on the same source-sized grid, not encoded file bytes.
// The protected region is the original mask's alpha=0; the feather never expands it.
export function measureFidelity(source:Uint8ClampedArray, other:Uint8ClampedArray, mask:Uint8ClampedArray) {
  if(source.length!==other.length||source.length!==mask.length||source.length%4) throw new Error('Fidelity buffer mismatch.')
  const all=accumulator(), protectedArea=accumulator(), editable=accumulator()
  for(let i=0;i<source.length;i+=4) {
    const r=Math.abs(source[i]!-other[i]!),g=Math.abs(source[i+1]!-other[i+1]!),b=Math.abs(source[i+2]!-other[i+2]!)
    add(all,r,g,b);add(mask[i+3]===0?protectedArea:editable,r,g,b)
  }
  return {all:finish(all),protected:finish(protectedArea),editable:finish(editable)}
}
// Two-pass Manhattan distance to the closest protected pixel; strictly inward feather.
// At distance 1 the blend is 1/(radius+1), at radius+1 it is fully opaque.
// Existing brush antialiasing is retained as an upper bound.
export function featherInsideMask(mask:Uint8ClampedArray,w:number,h:number,radius:number) {
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||mask.length!==w*h*4) throw new Error('Mask size mismatch.')
  if(!Number.isInteger(radius)||radius<0||radius>64) throw new Error('Feather must be 0–64 source pixels.')
  if(radius===0) return mask
  const cap=radius+1, d=new Uint8Array(w*h)
  for(let p=0;p<d.length;p++) d[p]=mask[p*4+3]===0?0:cap
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const p=y*w+x
    if(x) d[p]=Math.min(d[p]!,d[p-1]!+1)
    if(y) d[p]=Math.min(d[p]!,d[p-w]!+1)
  }
  for(let y=h-1;y>=0;y--) for(let x=w-1;x>=0;x--) {
    const p=y*w+x
    if(x<w-1) d[p]=Math.min(d[p]!,d[p+1]!+1)
    if(y<h-1) d[p]=Math.min(d[p]!,d[p+w]!+1)
  }
  const out=new Uint8ClampedArray(mask)
  for(let p=0;p<d.length;p++) out[p*4+3]=Math.min(mask[p*4+3]!,Math.round(255*d[p]!/cap))
  return out
}
// Max-pool per-channel error into a bounded map, so small high-error pixels aren't averaged away.
export function differenceHeatmap(source:Uint8ClampedArray,other:Uint8ClampedArray,w:number,h:number,maxSide=768) {
  if(w<1||h<1||source.length!==w*h*4||other.length!==source.length) throw new Error('Heatmap size mismatch.')
  const scale=Math.min(1,maxSide/Math.max(w,h)),width=Math.max(1,Math.round(w*scale)),height=Math.max(1,Math.round(h*scale))
  const maxima=new Uint8Array(width*height)
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){
    const i=(y*w+x)*4,p=Math.floor(y*height/h)*width+Math.floor(x*width/w)
    maxima[p]=Math.max(maxima[p]!,Math.abs(source[i]!-other[i]!),Math.abs(source[i+1]!-other[i+1]!),Math.abs(source[i+2]!-other[i+2]!))
  }
  const rgba=new Uint8ClampedArray(width*height*4)
  for(let p=0;p<maxima.length;p++){
    const n=maxima[p]!,i=p*4
    // Fixed scale: zero black, 1–31 blue to red, >=32 yellow; not normalized per image.
    if(n>=32){rgba[i]=255;rgba[i+1]=220;rgba[i+2]=0}
    else if(n>0){const t=(n-1)/30;rgba[i]=Math.round(45+210*t);rgba[i+1]=Math.round(85*(1-t));rgba[i+2]=Math.round(220*(1-t))}
    rgba[i+3]=255
  }
  return {rgba,width,height}
}

import { measureFidelity, featherInsideMask, differenceHeatmap } from './imageFidelity'
// Pure compositing core: alpha=0 copies source RGBA exactly, alpha=255 copies edit.
// Source must be opaque for the browser PNG round-trip guarantee.
export function blendLockedPixels(source: Uint8ClampedArray, edited: Uint8ClampedArray, mask: Uint8ClampedArray) {
  if (source.length !== edited.length || source.length !== mask.length || source.length % 4) throw new Error('Pixel buffer size mismatch.')
  const output = new Uint8ClampedArray(source)
  let protectedPixels = 0
  for (let i = 0; i < source.length; i += 4) {
    if (source[i+3] !== 255 || edited[i+3] !== 255) throw new Error('Pixel Lock currently requires opaque images.')
    const alpha = mask[i+3]! / 255
    if (alpha === 0) { protectedPixels++; continue }
    for (let c = 0; c < 3; c++) output[i+c] = Math.round(source[i+c]! * (1-alpha) + edited[i+c]! * alpha)
  }
  if (!protectedPixels || protectedPixels === source.length / 4) throw new Error('Mask must contain editable and protected pixels.')
  return { output, protectedPixels, totalPixels: source.length / 4 }
}

type LocalImage = { base64: string; mimeType: string }
function load(image: LocalImage): Promise<HTMLImageElement> {
  return new Promise((resolve,reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Unable to decode Pixel Lock input.'))
    img.src = 'data:' + image.mimeType + ';base64,' + image.base64
  })
}
function canvas(w:number,h:number) {
  const c = document.createElement('canvas'); c.width=w; c.height=h
  const ctx=c.getContext('2d',{willReadFrequently:true})
  if(!ctx) throw new Error('Pixel Lock canvas unavailable.')
  return {c,ctx}
}
function png(c:HTMLCanvasElement):Promise<Blob> {
  return new Promise((resolve,reject)=>c.toBlob(b=>b?.type==='image/png'?resolve(b):reject(new Error('PNG encoding failed.')),'image/png'))
}
export async function compositePixelLock(source:LocalImage, edited:LocalImage, mask:LocalImage, feather=0) {
  const [a,b,m]=await Promise.all([load(source),load(edited),load(mask)])
  const w=a.naturalWidth,h=a.naturalHeight
  if(!w||!h||w*h>12000000) throw new Error('Pixel Lock supports up to 12 megapixels per source to limit memory use.')
  if(Math.abs((b.naturalWidth/b.naturalHeight)/(w/h)-1)>0.01 ||
     Math.abs((m.naturalWidth/m.naturalHeight)/(w/h)-1)>0.01) throw new Error('Aspect ratio mismatch. Pixel Lock cannot align these images.')
  const out=canvas(w,h), tmp=canvas(w,h)
  try {
    out.ctx.drawImage(a,0,0)
    const original=out.ctx.getImageData(0,0,w,h)
    tmp.ctx.imageSmoothingEnabled=true
    tmp.ctx.imageSmoothingQuality='high'
    tmp.ctx.drawImage(b,0,0,w,h)
    const edit=tmp.ctx.getImageData(0,0,w,h)
    tmp.ctx.clearRect(0,0,w,h)
    // Nearest-neighbor expansion retains the editor mask boundary; anti-aliased brush pixels blend locally.
    tmp.ctx.imageSmoothingEnabled=false
    tmp.ctx.drawImage(m,0,0,w,h)
    const alpha=tmp.ctx.getImageData(0,0,w,h)
    const before=measureFidelity(original.data,edit.data,alpha.data)
    const mapBefore=differenceHeatmap(original.data,edit.data,w,h)
    const blendedMask=featherInsideMask(alpha.data,w,h,feather)
    const result=blendLockedPixels(original.data,edit.data,blendedMask)
    const composed=out.ctx.createImageData(w,h)
    composed.data.set(result.output)
    out.ctx.putImageData(composed,0,0)
    const blob=await png(out.c)
    // Confirm protected RGB in the decoded exported PNG, not only the in-memory array.
    const bitmap=await createImageBitmap(blob)
    try {
      out.ctx.clearRect(0,0,w,h); out.ctx.drawImage(bitmap,0,0)
      const exported=out.ctx.getImageData(0,0,w,h).data
      let matching=0
      for(let i=0;i<exported.length;i+=4) if(alpha.data[i+3]===0 &&
        exported[i]===original.data[i] && exported[i+1]===original.data[i+1] &&
        exported[i+2]===original.data[i+2] && exported[i+3]===original.data[i+3]) matching++
      if(matching!==result.protectedPixels) throw new Error('Protected pixel verification failed.')
      const after=measureFidelity(original.data,exported,alpha.data)
      const mapAfter=differenceHeatmap(original.data,exported,w,h)
      return {blob,width:w,height:h,protectedPixels:result.protectedPixels,totalPixels:result.totalPixels,matching,before,after,mapBefore,mapAfter,feather}
    } finally {bitmap.close()}
  } finally {out.c.width=out.c.height=tmp.c.width=tmp.c.height=0}
}

function readDataUrl(blob) { return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=r.onabort=()=>reject(new Error('Image read failed'));r.readAsDataURL(blob)}) }
self.onmessage=async ({data})=>{
 const {id,file,base64,mimeType}=data;const timings={};
 try {let start=performance.now();const blob=file||await(await fetch(`data:${mimeType};base64,${base64}`)).blob();const raw=file?await readDataUrl(blob):undefined;const payload=raw?raw.slice(raw.indexOf(',')+1):undefined;timings.readMs=performance.now()-start;
 start=performance.now();const bitmap=await createImageBitmap(blob);timings.decodeMs=performance.now()-start;
 try {start=performance.now();const width=bitmap.width,height=bitmap.height,scale=Math.min(1,160/Math.max(width,height));const canvas=new OffscreenCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));const ctx=canvas.getContext('2d');if(!ctx)throw new Error('Thumbnail canvas unavailable');ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);const thumbnail=await readDataUrl(await canvas.convertToBlob({type:'image/png'}));timings.thumbnailMs=performance.now()-start;self.postMessage({id,base64:payload,preview:{width,height,thumbnail},timings})}finally{bitmap.close()}
 }catch(error){self.postMessage({id,error:String(error)})}
}

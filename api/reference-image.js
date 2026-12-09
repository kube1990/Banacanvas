// Limited public image import. No Gemini key, no cookies, no arbitrary-host proxy.
const HOSTS = new Set(['jj-ccr.com','www.jj-ccr.com','waterproof.eu','www.waterproof.eu','rebreathersusa.com','www.rebreathersusa.com','rebreathers.com.au','www.rebreathers.com.au','scubapro.com','www.scubapro.com','santi.com','www.santi.com','ursuit.com','www.ursuit.com','divesoft.com','www.divesoft.com','shearwater.com','www.shearwater.com','apdiving.com','www.apdiving.com'])
const TYPES = new Set(['image/jpeg','image/png','image/webp'])
const LIMIT = 4_000_000
function validate(raw) {
  const u = new URL(raw)
  if (u.protocol !== 'https:' || !HOSTS.has(u.hostname) || u.username || u.password || u.port) throw new Error('Host not allowed')
  // Only direct image paths, not arbitrary site endpoints.
  if (!/\.(jpe?g|png|webp)$/i.test(u.pathname)) throw new Error('Direct image path required')
  u.hash=''
  return u
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store')
  res.setHeader('X-Content-Type-Options','nosniff')
  if (req.method !== 'GET') { res.setHeader('Allow','GET'); return res.status(405).end() }
  const raw = req.query?.url
  if (typeof raw !== 'string' || raw.length > 2048) return res.status(400).end()
  let url
  try { url=validate(raw) } catch { return res.status(400).end() }
  const controller=new AbortController()
  const timer=setTimeout(()=>controller.abort(),12000)
  try {
    let response
    for(let i=0;i<3;i++){
      response=await fetch(url,{redirect:'manual',signal:controller.signal,headers:{Accept:'image/jpeg,image/png,image/webp'}})
      if (![301,302,303,307,308].includes(response.status)) break
      const location=response.headers.get('location')
      await response.body?.cancel()
      if (!location) return res.status(502).end()
      url=validate(new URL(location,url).href)
    }
    if(!response?.ok) return res.status(502).end()
    const type=(response.headers.get('content-type')??'').split(';')[0].trim().toLowerCase()
    if(!TYPES.has(type)) return res.status(415).end()
    if(Number(response.headers.get('content-length'))>LIMIT) return res.status(413).end()
    const reader=response.body?.getReader()
    if(!reader) return res.status(502).end()
    let total=0
    const chunks=[]
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      total+=value.byteLength
      if(total>LIMIT){await reader.cancel();return res.status(413).end()}
      chunks.push(Buffer.from(value))
    }
    const buffer=Buffer.concat(chunks)
    const valid=type==='image/jpeg'&&buffer[0]===255&&buffer[1]===216&&buffer[2]===255||type==='image/png'&&buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||type==='image/webp'&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP'
    if(!valid)return res.status(415).end()
    res.setHeader('Content-Type',type)
    res.setHeader('Content-Length',String(buffer.length))
    return res.status(200).send(buffer)
  }catch{return res.status(502).end()}
  finally{clearTimeout(timer)}
}

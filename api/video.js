import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL = 'gemini-omni-1.2-flash';
const idPattern = /^[A-Za-z0-9_-]{1,300}$/;
const filePattern = /^[A-Za-z0-9_-]{1,150}$/;
const validRes = ['360p','720p','1080p','4K'];

function videoPart(j) {
  return (j.steps || []).filter(s=>s.type==='model_output').flatMap(s=>s.content||[]).find(p=>p.type==='video') || j.output_video;
}
function fileId(uri) {
  if(typeof uri !== 'string') return null;
  if(/^files\/[A-Za-z0-9_-]+$/.test(uri)) return uri.split('/')[1];
  try {
    const u = new URL(uri);
    if(u.protocol !== 'https:' || u.hostname !== 'generativelanguage.googleapis.com') return null;
    return u.pathname.match(/^\/v1beta\/files\/([A-Za-z0-9_-]+)(?::download)?$/)?.[1] || null;
  } catch { return null; }
}
async function respondInteraction(res,j) {
  const p=videoPart(j);
  const fid=fileId(p?.uri);
  if(fid) return res.json({fileId:fid,id:j.id,status:j.status,usage:j.usage});
  if(p?.data) {
    const data=Buffer.from(p.data,'base64');
    res.setHeader('Content-Type','video/mp4');
    res.setHeader('X-Interaction-Id',String(j.id||''));
    res.setHeader('Content-Disposition','attachment; filename="banacanvas.mp4"');
    await pipeline(Readable.from((function*(){for(let i=0;i<data.length;i+=65536)yield data.subarray(i,i+65536)})()),res);
    return;
  }
  return res.json({id:j.id,status:j.status,errors:j.errors?.map(e=>({code:e.code,message:String(e.message||'').slice(0,400)})),usage:j.usage});
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='POST') return res.status(405).json({error:'POST only'});
  const key=req.headers['x-gemini-key'];
  if(typeof key!=='string'||key.length<10||key.length>250) return res.status(400).json({error:'Введите свой Gemini API key.'});
  let b;
  try { b=typeof req.body==='string'?JSON.parse(req.body):req.body||{}; } catch { return res.status(400).json({error:'Invalid JSON'}); }
  const headers={'x-goog-api-key':key,'Content-Type':'application/json'};
  const sendError=async r=>{
    let msg='Google API HTTP '+r.status;
    try { const j=await r.json(); msg+=': '+String(j.error?.message||'').split(key).join('[hidden]').slice(0,900); } catch {}
    return res.status(r.status).json({error:msg});
  };
  try {
    if(b.action==='generate') {
      const {prompt,images=[],duration,resolution,ratio}=b;
      if(typeof prompt!=='string'||!prompt.trim()||prompt.length>16000||!Array.isArray(images)||images.length>6||!Number.isInteger(duration)||duration<3||duration>15||!validRes.includes(resolution)||!['9:16','16:9'].includes(ratio)) return res.status(400).json({error:'Некорректные настройки.'});
      if(images.some(i=>!i||!['image/jpeg','image/png','image/webp'].includes(i.mime_type)||typeof i.data!=='string'||!i.data||!/^[A-Za-z0-9+/=]+$/.test(i.data))||images.reduce((n,i)=>n+i.data.length,0)>3700000) return res.status(400).json({error:'Слишком большой пакет референсов.'});
      const input=[...images.map(i=>({type:'image',mime_type:i.mime_type,data:i.data})),{type:'text',text:prompt}];
      const payload={model:MODEL,input,response_format:{type:'video',duration:duration+'s',resolution,aspect_ratio:ratio,delivery:'uri'},store:true,background:false,stream:false};
      const r=await fetch(BASE+'/interactions',{method:'POST',headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(275000)});
      if(!r.ok)return sendError(r);
      return respondInteraction(res,await r.json());
    }
    if(b.action==='status'&&typeof b.id==='string'&&idPattern.test(b.id)) {
      const r=await fetch(BASE+'/interactions/'+encodeURIComponent(b.id),{headers,signal:AbortSignal.timeout(25000)});
      if(!r.ok)return sendError(r);
      return respondInteraction(res,await r.json());
    }
    if(['file','download'].includes(b.action)&&typeof b.fileId==='string'&&filePattern.test(b.fileId)) {
      const url=BASE+'/files/'+encodeURIComponent(b.fileId);
      const r=await fetch(url+(b.action==='download'?':download?alt=media':''),{headers,signal:AbortSignal.timeout(120000)});
      if(!r.ok)return sendError(r);
      if(b.action==='file') {const j=await r.json();return res.json({state:j.state});}
      if(!r.body)return res.status(502).json({error:'Google вернул пустой файл.'});
      res.setHeader('Content-Type','video/mp4');
      res.setHeader('Content-Disposition','attachment; filename="banacanvas.mp4"');
      await pipeline(Readable.fromWeb(r.body),res);
      return;
    }
    return res.status(400).json({error:'Неизвестный запрос.'});
  } catch(e) {
    if(res.headersSent){res.destroy();return;}
    return res.status(502).json({error:'Ошибка связи с Google. Платный запрос автоматически не повторяется; проверьте журнал AI Studio.'});
  }
}

import JSZip from 'jszip'
import { validateStrokes, type MaskStroke } from './localMasks'

export interface ProjectSettings {
  x:number; y:number; width:number; heightStretch:number; rotation:number; opacity:number; cutoff:number; crop:boolean
}
export interface WorkspaceProject {
  version:1; savedAt:number; base:Blob|null; overlay:Blob|null; settings:ProjectSettings; overlayMask?:MaskStroke[]; baseMask?:MaskStroke[]
}
const MAX_IMAGE = 40*1024*1024
const DB = 'banacanvas-workspace'
const STORE = 'projects'
export function validateSettings(value:unknown):ProjectSettings {
  if (!value || typeof value !== 'object') throw new Error('Invalid project settings')
  const s = value as ProjectSettings
  const ranges = {x:[-50,150],y:[-50,150],width:[1,200],heightStretch:[0.15,5],rotation:[-180,180],opacity:[0,100],cutoff:[0,64]} as const
  for (const key of Object.keys(ranges) as (keyof typeof ranges)[]) {
    const [lo,hi] = ranges[key]
    if (!Number.isFinite(s[key]) || s[key]<lo-1e-8 || s[key]>hi+1e-8) throw new Error('Invalid project setting: '+key)
  }
  if (typeof s.crop !== 'boolean') throw new Error('Invalid crop setting')
  return {x:s.x,y:s.y,width:s.width,heightStretch:s.heightStretch,rotation:s.rotation,opacity:s.opacity,cutoff:s.cutoff,crop:s.crop}
}
function validImage(blob:Blob|null) {
  if (blob && (!blob.type.startsWith('image/') || !blob.size || blob.size>MAX_IMAGE)) throw new Error('Invalid project image (40 MB maximum)')
}
function validateProject(p:WorkspaceProject) {
  if (p.version!==1 || !Number.isFinite(p.savedAt) || (!p.base && !p.overlay)) throw new Error('Invalid or empty project')
  validImage(p.base); validImage(p.overlay); validateSettings(p.settings)
  return {...p,overlayMask:validateStrokes(p.overlayMask),baseMask:validateStrokes(p.baseMask)}
}
function open():Promise<IDBDatabase> {
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open(DB,1)
    r.onupgradeneeded=()=>r.result.createObjectStore(STORE)
    r.onsuccess=()=>resolve(r.result)
    r.onerror=()=>reject(r.error)
    r.onblocked=()=>reject(new Error('Workspace storage blocked'))
  })
}
export async function saveLastProject(project:WorkspaceProject):Promise<void> {
  validateProject(project)
  const db=await open()
  try { await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite')
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error ?? new Error('Workspace save failed'))
    tx.objectStore(STORE).put(project,'last')
  }) } finally {db.close()}
}
export async function readLastProject():Promise<WorkspaceProject|null> {
  const db=await open()
  try {return await new Promise((resolve,reject)=>{
    const r=db.transaction(STORE,'readonly').objectStore(STORE).get('last')
    r.onsuccess=()=>{try{resolve(r.result?validateProject(r.result as WorkspaceProject):null)}catch(e){reject(e)}}
    r.onerror=()=>reject(r.error)
  })} finally {db.close()}
}
export async function exportProject(p:WorkspaceProject):Promise<Blob> {
  validateProject(p)
  const zip=new JSZip()
  zip.file('project.json',JSON.stringify({version:p.version,savedAt:p.savedAt,settings:p.settings,base:p.base?.type??null,overlay:p.overlay?.type??null,overlayMask:p.overlayMask??[],baseMask:p.baseMask??[]}))
  if(p.base) zip.file('base.image',await p.base.arrayBuffer())
  if(p.overlay) zip.file('overlay.image',await p.overlay.arrayBuffer())
  return zip.generateAsync({type:'blob',compression:'STORE'})
}
export async function importProject(file:Blob):Promise<WorkspaceProject> {
  if(file.size>2*MAX_IMAGE+16*1024*1024) throw new Error('Project exceeds size limit')
  const zip=await JSZip.loadAsync(await file.arrayBuffer())
  const entry=zip.file('project.json')
  if(!entry) throw new Error('Not a BananaCanvas project')
  const raw=await entry.async('string')
  if(raw.length>16*1024*1024) throw new Error('Invalid project manifest')
  const m=JSON.parse(raw)
  if(m.version!==1) throw new Error('Unsupported project version')
  async function image(key:'base'|'overlay'):Promise<Blob|null> {
    const mime=m[key]
    if(mime===null) return null
    if(typeof mime!=='string'||!mime.startsWith('image/')) throw new Error('Invalid image type')
    const e=zip.file(key+'.image')
    if(!e) throw new Error('Missing '+key+' image')
    const bytes=await e.async('arraybuffer')
    const blob=new Blob([bytes],{type:mime})
    validImage(blob)
    return blob
  }
  return validateProject({version:1,savedAt:m.savedAt,settings:validateSettings(m.settings),base:await image('base'),overlay:await image('overlay'),overlayMask:validateStrokes(m.overlayMask),baseMask:validateStrokes(m.baseMask)})
}
export function downloadWorkspaceFile(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob)
  const a=document.createElement('a');a.href=url;a.download=name
  document.body.appendChild(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

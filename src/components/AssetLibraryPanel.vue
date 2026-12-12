<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { listAssets, saveAsset, loadAsset, removeAsset, renameAsset, makeAssetDraft, exportAssetLibrary, importAssetLibrary, type AssetInfo } from '../assetLibrary'
import { downloadWorkspaceFile } from '../workspaceProject'

const props = defineProps<{ canSaveLayer: boolean; getLayer: () => Promise<Blob>; canAddReference: boolean }>()
const emit = defineEmits<{ (e:'use', kind:'base'|'layer', blob:Blob): void; (e:'reference', base64:string, mimeType:string):void }>()
const items = ref<AssetInfo[]>([])
const name = ref(''), category = ref('Equipment'), query = ref('')
const busy = ref(false), error = ref(''), status = ref('')
const renameId = ref(''), renameName = ref(''), renameCategory = ref('')
const deleteId = ref('')
let disposed = false
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return items.value.filter(a => !q || (a.name+' '+a.category).toLowerCase().includes(q))
})
async function refresh() { items.value = await listAssets() }
async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true; error.value = ''; status.value = ''
  try { await action() }
  catch(e) { error.value = e instanceof Error ? e.message : String(e) }
  finally { busy.value = false }
}
async function store(blob:Blob, title:string, group:string) {
  const draft = await makeAssetDraft(blob,title,group)
  const asset = await saveAsset(draft,await blob.arrayBuffer())
  await refresh()
  status.value = 'Saved: '+asset.name
}
function saveLayer() { void run(async () => {
  if (!name.value.trim()) throw new Error('Enter a name for the object first.')
  await store(await props.getLayer(),name.value,category.value)
  name.value = ''
}) }
function importFile(event:Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  void run(async () => { await store(file,name.value.trim() || file.name.replace(/\.[^.]+$/,''),category.value); name.value = '' })
}
function useAsset(asset:AssetInfo, kind:'base'|'layer') { void run(async () => {
  const blob = await loadAsset(asset.id)
  if (!disposed) { emit('use',kind,blob); status.value = 'Loaded: '+asset.name }
}) }
function addReference(asset:AssetInfo) { void run(async () => {
  const blob = await loadAsset(asset.id)
  const data = await new Promise<string>((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Cannot read asset'))
    reader.readAsDataURL(blob)
  })
  if (!disposed) emit('reference',data.slice(data.indexOf(',')+1),blob.type)
  status.value = 'Added to references: '+asset.name
}) }
function download(asset:AssetInfo) { void run(async () => {
  const blob = await loadAsset(asset.id)
  const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType.split('/')[1]
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = (asset.name.replace(/[\\/:*?"<>|]/g,'_') || 'asset')+'.'+ext
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}) }
function backupLibrary() { void run(async()=>{
  downloadWorkspaceFile(await exportAssetLibrary(),'banacanvas-assets-'+Date.now()+'.zip')
  status.value='Library backup prepared'
}) }
function restoreLibrary(event:Event) {
  const input=event.target as HTMLInputElement,file=input.files?.[0];input.value=''
  if(!file)return
  void run(async()=>{
    const result=await importAssetLibrary(file)
    await refresh()
    status.value='Imported '+result.added+' assets; '+result.skipped+' existing assets skipped'
  })
}
function beginRename(a:AssetInfo) { renameId.value=a.id; renameName.value=a.name; renameCategory.value=a.category }
function applyRename() { void run(async () => { await renameAsset(renameId.value,renameName.value,renameCategory.value); renameId.value=''; await refresh(); status.value='Asset updated' }) }
function confirmDelete(a:AssetInfo) { void run(async () => { await removeAsset(a.id); deleteId.value=''; await refresh(); status.value='Asset removed from this library' }) }
onMounted(()=> { void run(refresh) })
onBeforeUnmount(()=> { disposed=true })
</script>

<template>
  <section class="space-y-3 rounded-lg border border-violet-400/60 p-3" aria-label="Asset Library">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-semibold">Asset Library · {{ items.length }}</h3>
      <span class="text-xs text-gray-500">Local · no API charges</span>
    </div>
    <p class="text-xs text-gray-500">Save equipment once, reuse on any photo. Stored in this browser at this site address; download important originals as backups.</p>
    <details class="rounded border p-2">
      <summary class="cursor-pointer text-sm font-medium">Backup / Restore Library</summary>
      <p class="my-2 text-xs text-gray-500">Portable ZIP includes original images and categories. Import adds missing assets without overwriting existing entries. Up to 200 assets / 150 MB per backup.</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" :disabled="busy || !items.length" class="rounded border px-3 py-2 text-sm disabled:opacity-40" @click="backupLibrary">Download library ZIP</button>
        <label class="cursor-pointer rounded border px-3 py-2 text-sm">Import library ZIP<input type="file" accept=".zip,application/zip" class="sr-only" :disabled="busy" @change="restoreLibrary" /></label>
      </div>
    </details>
    <div class="grid gap-2 sm:grid-cols-2">
      <label class="text-xs">Asset name<input v-model="name" maxlength="120" placeholder="JJ-CCR DSV · front" class="mt-1 block w-full rounded border bg-transparent p-2 text-sm" /></label>
      <label class="text-xs">Category<input v-model="category" maxlength="60" placeholder="Equipment / Models / Masks" class="mt-1 block w-full rounded border bg-transparent p-2 text-sm" /></label>
    </div>
    <div class="flex flex-wrap gap-2">
      <button type="button" :disabled="!canSaveLayer || busy || !name.trim()" class="rounded bg-violet-600 px-3 py-2 text-sm text-white disabled:opacity-40" @click="saveLayer">Save current layer</button>
      <label class="cursor-pointer rounded border px-3 py-2 text-sm" :class="busy?'opacity-40':''">Import image<input type="file" accept="image/png,image/jpeg,image/webp" class="sr-only" :disabled="busy" @change="importFile" /></label>
    </div>
    <p class="text-xs text-gray-500">Save current layer stores the cleaned/trimmed PNG before placement, not the flattened composite. Import preserves the supplied file bytes.</p>
    <input v-model="query" type="search" placeholder="Search names or categories…" class="w-full rounded border bg-transparent p-2 text-sm" />
    <p v-if="busy" role="status" class="text-xs">Working locally…</p>
    <p v-if="status" role="status" class="text-sm text-green-600 dark:text-green-400">{{ status }}</p>
    <p v-if="error" role="alert" class="text-sm text-red-500">{{ error }}</p>
    <p v-if="!filtered.length && !busy" class="text-xs text-gray-500">{{ items.length ? 'No matching assets' : 'No assets yet. Save a layer or import an image.' }}</p>
    <div class="grid max-h-[52vh] grid-cols-1 gap-2 overflow-auto sm:grid-cols-2 lg:grid-cols-3">
      <article v-for="asset in filtered" :key="asset.id" class="min-w-0 rounded-lg border border-gray-300 p-2 dark:border-gray-700">
        <div class="flex gap-2">
          <img :src="asset.thumbnail" :alt="asset.name" loading="lazy" class="h-20 w-24 shrink-0 rounded object-contain" style="background-color:#e5e7eb;background-image:conic-gradient(#bfc3ca 25%,#e5e7eb 0 50%,#bfc3ca 0 75%,#e5e7eb 0);background-size:16px 16px" />
          <div class="min-w-0"><p class="break-words text-sm font-medium">{{ asset.name }}</p><p class="break-words text-xs text-gray-500">{{ asset.category }}</p><p class="text-xs text-gray-500">{{ asset.width }} × {{ asset.height }} · {{ (asset.size/1048576).toFixed(2) }} MB</p></div>
        </div>
        <div class="mt-2 flex flex-wrap gap-1 text-xs">
          <button type="button" :disabled="busy" class="rounded bg-violet-600 px-2 py-2 text-white disabled:opacity-40" @click="useAsset(asset,'layer')">Use overlay</button>
          <button type="button" :disabled="busy" class="rounded border px-2 py-2 disabled:opacity-40" @click="useAsset(asset,'base')">Use base</button>
          <button type="button" :disabled="busy || !canAddReference" class="rounded border px-2 py-2 disabled:opacity-40" @click="addReference(asset)">+ Reference</button>
          <button type="button" :disabled="busy" class="rounded border px-2 py-2" @click="download(asset)">Download</button>
          <button type="button" :disabled="busy" class="rounded border px-2 py-2" @click="beginRename(asset)">Rename</button>
          <button type="button" :disabled="busy" class="rounded border px-2 py-2 text-red-500" @click="deleteId=asset.id">Remove</button>
        </div>
        <div v-if="renameId===asset.id" class="mt-2 space-y-1">
          <input v-model="renameName" maxlength="120" aria-label="New name" class="w-full rounded border bg-transparent p-1 text-sm" />
          <input v-model="renameCategory" maxlength="60" aria-label="New category" class="w-full rounded border bg-transparent p-1 text-sm" />
          <button type="button" :disabled="busy" class="rounded border px-2 py-1 text-xs" @click="applyRename">Save</button>
          <button type="button" class="px-2 py-1 text-xs" @click="renameId=''">Cancel</button>
        </div>
        <div v-if="deleteId===asset.id" class="mt-2 text-xs">Remove this saved copy? <button type="button" :disabled="busy" class="px-2 py-1 text-red-500" @click="confirmDelete(asset)">Remove</button><button type="button" class="px-2 py-1" @click="deleteId=''">Cancel</button></div>
      </article>
    </div>
  </section>
</template>

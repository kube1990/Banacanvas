<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  Listbox,
  ListboxButton,
  ListboxOptions,
  ListboxOption,
  Dialog,
  DialogPanel,
  DialogTitle,
} from '@headlessui/vue'
import { getMaxInputImages, getModelsForProvider } from '../config/models'
import { getModelDescriptionKey } from '../config/modelDescriptions'
import type { ModelOption, InputImage, Provider } from '../types'
import { useI18n } from '../composables/useI18n'
import type { MessageKey } from '../i18n/messages'
import GroupedModelSelector from './GroupedModelSelector.vue'
import ReferenceUrlImport from './ReferenceUrlImport.vue'
import ReferenceThumbnail from './ReferenceThumbnail.vue'
import type { ReferenceQuality } from '../referenceUpload'

const { t } = useI18n()

function describeModel(model: ModelOption) {
  const key = getModelDescriptionKey(model)
  return key ? t(key) : model.description
}

const providerOptions: { value: Provider; labelKey: MessageKey }[] = [
  { value: 'gemini', labelKey: 'providerGemini' },
  { value: 'openrouter', labelKey: 'providerOpenRouter' },
  { value: 'vercel', labelKey: 'providerVercel' },
]

const prompt = defineModel<string>('prompt', { default: '' })
const selectedModel = defineModel<ModelOption>('model', { required: true })
const selectedProvider = defineModel<Provider>('provider', { required: true })
const inputImages = defineModel<InputImage[]>('inputImages', { default: () => [] })
const autoResizeUploads = defineModel<boolean>('autoResizeUploads', { default: true })
const resizeAsPng = defineModel<boolean>('resizeAsPng', { default: false })
const requestReferenceQuality = defineModel<ReferenceQuality>('requestReferenceQuality', { default: 'original' })

const emit = defineEmits<{
  (e: 'generate'): void
  (e: 'continueSession', instruction: string): void
  (e: 'regenerate'): void
  (e: 'previewRequest'): void
  (e: 'cancel'): void
  (e: 'clear'): void
  (e: 'providerChange', provider: Provider): void
  (e: 'openModelCatalog'): void
  (e: 'firstImageAdded', id: string): void
  (e: 'importFiles', files: File[]): void
  (e: 'cancelImports'): void
  (e: 'referenceTools', image: InputImage): void
  (e: 'toast', message: string, type: 'error' | 'info'): void
}>()

const props = defineProps<{
  loading: boolean
  hasContent: boolean
  resizingIds: Set<string>
  referenceImagesBusy: boolean
  importingReferences: boolean
  referenceTotalBytes?: number
  requestPreparing?: boolean
  nativeSessionMode?: boolean
  sessionAnchorAvailable?: boolean
  repeatAvailable?: boolean
  repeatSummary?: string
  preparedReferenceSummary?: { quality: ReferenceQuality; count: number; sourceBytes: number; sentBytes: number; prepareMs: number } | null
}>()

const filteredModels = computed(() => getModelsForProvider(selectedProvider.value))

function onProviderChange(provider: Provider) {
  emit('providerChange', provider)
}

const dragOver = ref(false)
const documentInput = ref<HTMLInputElement>()
const fileInput = ref<HTMLInputElement>()
const showFullscreenPrompt = ref(false)
const showModifyDialog = ref(false)
const modificationPrompt = ref('')
function openModifyDialog() {
  modificationPrompt.value = ''
  showModifyDialog.value = true
}
function submitModification() {
  const instruction = modificationPrompt.value.trim()
  if (!instruction || props.loading || props.requestPreparing || props.referenceImagesBusy || !props.sessionAnchorAvailable || !props.nativeSessionMode) return
  showModifyDialog.value = false
  emit('continueSession', instruction)
}
const showReferenceManager = ref(false)
const previewReferenceId = ref<string | null>(null)
const previewReference = computed(() => inputImages.value.find(image => image.id === previewReferenceId.value))
const previewReferenceUrl = computed(() => {
  const image = previewReference.value
  return image ? `data:${image.mimeType};base64,${image.base64}` : ''
})
function closeReferenceManager() {
  previewReferenceId.value = null
  showReferenceManager.value = false
}
function openManagedReferenceTools(image: InputImage) {
  closeReferenceManager()
  emit('referenceTools', image)
}
function movePreview(direction: number) {
  const index = inputImages.value.findIndex(image => image.id === previewReferenceId.value)
  const target = inputImages.value[index + direction]
  if (index >= 0 && target) previewReferenceId.value = target.id
}

// Drag reorder state
const dragId = ref<string | null>(null)
const dropId = ref<string | null>(null)
let dragPointer: number | null = null

const canGenerate = computed(() => prompt.value.trim().length > 0 && !props.referenceImagesBusy && !props.requestPreparing && !showReferenceManager.value && !showModifyDialog.value)
const maxImages = computed(() => getMaxInputImages(selectedModel.value.id))
const canAddMore = computed(() => !props.requestPreparing && inputImages.value.length < maxImages.value)
const canReadClipboard = computed(() => typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function')
const clipboardButtonTitle = computed(() => {
  if (!canAddMore.value) return t('referenceImagesLimitReached').replace('{count}', String(maxImages.value))
  if (!canReadClipboard.value) return t('clipboardUnavailable')
  return t('importFromClipboard')
})

function handleDrop(e: DragEvent) {
  dragOver.value = false
  if (!e.dataTransfer?.files?.length) return
  addFiles(e.dataTransfer.files)
}

function handleFileSelect(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files?.length) {
    addFiles(input.files)
    input.value = ''
  }
}

function addImportedImage(image: InputImage) {
  if (props.loading || props.requestPreparing || inputImages.value.length >= maxImages.value) return
  const first = inputImages.value.length === 0
  inputImages.value = [...inputImages.value, image]
  if (first) emit('firstImageAdded', image.id)
}

function addFiles(files: Iterable<File>) {
  if (!canAddMore.value) return
  const candidates = Array.from(files)
  if (candidates.length) emit('importFiles', candidates)
}

async function importFromClipboard() {
  if (!canAddMore.value || !canReadClipboard.value) return

  try {
    const items = await navigator.clipboard.read()
    const files: File[] = []
    for (const item of items) {
      for (const type of item.types) {
        if (!type.startsWith('image/')) continue
        const blob = await item.getType(type)
        files.push(new File([blob], 'clipboard-image', { type }))
      }
    }
    if (files.length === 0) {
      emit('toast', t('clipboardNoImage'), 'info')
      return
    }
    addFiles(files)
  } catch (e: unknown) {
    emit('toast', t('clipboardReadFailed'), 'error')
  }
}

function addClipboardFiles(files: FileList) {
  addFiles(files)
}

defineExpose({ addClipboardFiles, showReferenceManager, showModifyDialog })

function removeImage(id: string) {
  if (props.loading || props.requestPreparing || props.referenceImagesBusy) return
  inputImages.value = inputImages.value.filter((img) => img.id !== id)
}

function clearAllImages() {
  if (props.loading || props.requestPreparing || props.referenceImagesBusy) return
  if (!window.confirm('Remove all references from the current workspace? Saved images and history are kept.')) return
  emit('cancelImports')
  inputImages.value = []
}

function openFilePicker() {
  fileInput.value?.click()
}

// Reorder by stable ID: an import can append references while a drag is in progress.
function moveReference(fromId: string, toId: string) {
  if (props.loading || props.requestPreparing || props.referenceImagesBusy || fromId === toId) return
  const items = [...inputImages.value]
  const from = items.findIndex(image => image.id === fromId)
  const to = items.findIndex(image => image.id === toId)
  if (from < 0 || to < 0) return
  const [moved] = items.splice(from, 1)
  items.splice(to, 0, moved!)
  inputImages.value = items
}
function moveAdjacent(id: string, direction: number) {
  const index = inputImages.value.findIndex(image => image.id === id)
  const target = inputImages.value[index + direction]
  if (index >= 0 && target) moveReference(id, target.id)
}
function resetDrag() {
  dragId.value = null
  dropId.value = null
  dragPointer = null
}
function onThumbDragStart(event: DragEvent, id: string) {
  if (dragPointer !== null) { event.preventDefault(); return }
  dragId.value = id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
}
function onThumbDragOver(event: DragEvent, id: string) {
  if (!dragId.value || dragPointer !== null) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropId.value = id
}
function onThumbDrop(event: DragEvent, id: string) {
  if (!dragId.value || dragPointer !== null) return
  event.preventDefault()
  event.stopPropagation()
  moveReference(dragId.value, id)
  resetDrag()
}
function referenceAtPointer(event: PointerEvent) {
  const grid = (event.currentTarget as HTMLElement).closest('[data-reference-grid]')
  const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-reference-id]')
  return tile && grid?.contains(tile) ? tile.dataset.referenceId ?? null : null
}
function onGripDown(event: PointerEvent, id: string) {
  if (!event.isPrimary || event.button !== 0 || dragPointer !== null) return
  const handle = event.currentTarget as HTMLElement
  event.preventDefault()
  event.stopPropagation()
  handle.setPointerCapture(event.pointerId)
  dragId.value = id
  dropId.value = id
  dragPointer = event.pointerId
}
function onGripMove(event: PointerEvent) {
  if (event.pointerId !== dragPointer) return
  dropId.value = referenceAtPointer(event)
}
function onGripUp(event: PointerEvent) {
  if (event.pointerId !== dragPointer) return
  const target = referenceAtPointer(event)
  if (dragId.value && target) moveReference(dragId.value, target)
  resetDrag()
}
function onGripCancel(event: PointerEvent) {
  if (event.pointerId === dragPointer) resetDrag()
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- Provider selector -->
    <div>
      <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{{ t('provider') }}</label>
      <Listbox :model-value="selectedProvider" @update:model-value="onProviderChange">
        <div class="relative">
          <ListboxButton
            class="relative w-full cursor-pointer rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 py-2 pl-3 pr-10 text-left text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
          >
            <span class="block truncate">{{ t(providerOptions.find((o) => o.value === selectedProvider)?.labelKey ?? 'providerGemini') }}</span>
            <span class="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400">
              ▾
            </span>
          </ListboxButton>
          <ListboxOptions
            class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 py-1 text-sm shadow-lg focus:outline-none"
          >
            <ListboxOption
              v-for="opt in providerOptions"
              :key="opt.value"
              :value="opt.value"
              v-slot="{ active, selected }"
            >
              <li
                :class="[
                  'cursor-pointer select-none px-3 py-2',
                  active ? 'bg-violet-50 dark:bg-violet-900/30 text-violet-900 dark:text-violet-200' : 'text-gray-900 dark:text-gray-100',
                ]"
              >
                <div class="flex items-center justify-between">
                  <span :class="['font-medium', selected ? 'text-violet-600 dark:text-violet-400' : '']">
                    {{ t(opt.labelKey) }}
                  </span>
                  <span v-if="selected" class="text-violet-600 dark:text-violet-400">✓</span>
                </div>
              </li>
            </ListboxOption>
          </ListboxOptions>
        </div>
      </Listbox>
    </div>

    <!-- Model selector -->
    <div>
      <div class="flex items-center justify-between mb-1">
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-300">{{ t('model') }}</label>
      </div>
      <GroupedModelSelector v-if="selectedProvider === 'openrouter' || selectedProvider === 'vercel'" :key="selectedProvider" v-model="selectedModel" :models="filteredModels" />
      <Listbox v-else v-model="selectedModel">
        <div class="relative">
          <ListboxButton
            class="relative w-full cursor-pointer rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 py-2 pl-3 pr-10 text-left text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-violet-500"
          >
            <span class="block truncate">{{ selectedModel.name }}</span>
            <span class="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-3 text-gray-400">
              ▾
            </span>
          </ListboxButton>
          <ListboxOptions
            class="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 py-1 text-sm shadow-lg focus:outline-none"
          >
            <ListboxOption
              v-for="model in filteredModels"
              :key="model.id"
              :value="model"
              v-slot="{ active, selected }"
            >
              <li
                :class="[
                  'cursor-pointer select-none px-3 py-2',
                  active ? 'bg-violet-50 dark:bg-violet-900/30 text-violet-900 dark:text-violet-200' : 'text-gray-900 dark:text-gray-100',
                ]"
              >
                <div class="flex items-center justify-between">
                  <div>
                    <span :class="['font-medium', selected ? 'text-violet-600 dark:text-violet-400' : '']">
                      {{ model.name }}
                    </span>
                    <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ describeModel(model) }}</p>
                  </div>
                  <span v-if="selected" class="text-violet-600 dark:text-violet-400">✓</span>
                </div>
              </li>
            </ListboxOption>
          </ListboxOptions>
        </div>
      </Listbox>
    </div>

    <!-- Prompt input -->
    <div>
      <div class="flex items-center justify-between mb-1">
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-300">{{ t('prompt') }}</label>
        <div class="flex items-center gap-2">
          <button
            v-if="prompt.length > 0"
            @click="prompt = ''"
            class="text-gray-400 hover:text-red-500 transition-colors cursor-pointer"
            :title="t('clearPrompt')"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
          <button
            @click="showFullscreenPrompt = true"
            class="text-gray-400 hover:text-violet-500 transition-colors cursor-pointer"
            :title="t('fullscreenEdit')"
          >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9m11.25-5.25v4.5m0-4.5h-4.5m4.5 0L15 9m-11.25 11.25v-4.5m0 4.5h4.5m-4.5 0L9 15m11.25 5.25v-4.5m0 4.5h-4.5m4.5 0L15 15" />
          </svg>
          </button>
        </div>
      </div>
      <textarea
        v-model="prompt"
        rows="4"
        :placeholder="t('promptPlaceholder')"
        class="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-transparent resize-none"
      />
    </div>

    <!-- Compact entry point; actual references are managed in a dedicated dialog. -->
    <div>
      <button type="button" class="flex min-h-12 w-full items-center justify-between gap-3 rounded-lg border border-violet-500 px-3 py-2 text-left font-medium text-violet-700 dark:text-violet-300" @click="showReferenceManager = true">
        <span>References · {{ inputImages.length }}/{{ maxImages }}</span>
        <span class="text-sm">Manage / Add ›</span>
      </button>
      <p v-if="importingReferences" role="status" class="mt-1 text-xs text-violet-600 dark:text-violet-400">Preparing reference images…</p>
    </div>
    <Dialog :open="showReferenceManager" class="relative z-40" @close="closeReferenceManager">
      <div class="fixed inset-0 bg-black/60" aria-hidden="true" />
      <div class="fixed inset-0 flex items-center justify-center sm:p-4">
        <DialogPanel data-reference-manager class="flex h-full min-h-0 w-full max-w-3xl flex-col overflow-hidden bg-white text-gray-900 dark:bg-gray-900 dark:text-gray-100 sm:h-[90dvh] sm:rounded-xl">
          <header class="flex shrink-0 items-center justify-between gap-2 border-b border-gray-200 p-3 dark:border-gray-700">
            <div><DialogTitle class="text-lg font-semibold">References</DialogTitle><p class="text-xs text-gray-500 dark:text-gray-400">{{ inputImages.length }} / {{ maxImages }} · ordered as sent</p></div>
            <button type="button" class="min-h-12 rounded-lg bg-violet-600 px-5 font-medium text-white" @click="closeReferenceManager">Done</button>
          </header>
          <div v-if="previewReference" class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <button type="button" class="min-h-11 rounded border px-3" @click="previewReferenceId = null">‹ All references</button>
              <span class="font-semibold">REF {{ inputImages.findIndex(image => image.id === previewReferenceId) + 1 }} · Original</span>
            </div>
            <img :src="previewReferenceUrl" alt="Original reference image" class="mx-auto block h-auto max-w-full object-contain" decoding="async" />
            <div class="sticky bottom-0 flex justify-between gap-2 bg-white py-2 dark:bg-gray-900">
              <button type="button" class="min-h-11 rounded border px-3 disabled:opacity-30" :disabled="inputImages[0]?.id === previewReferenceId" @click="movePreview(-1)">← Previous</button>
              <button type="button" class="min-h-11 rounded border px-3 disabled:opacity-30" :disabled="inputImages[inputImages.length - 1]?.id === previewReferenceId" @click="movePreview(1)">Next →</button>
            </div>
          </div>
          <div v-else class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            <div class="mb-3 flex flex-wrap gap-2">
              <button type="button" :disabled="!canAddMore" class="min-h-12 flex-1 rounded-lg bg-violet-600 px-3 font-medium text-white disabled:opacity-40" @click="openFilePicker">+ Add images</button>
              <button type="button" :disabled="!canAddMore || referenceImagesBusy" class="min-h-12 rounded-lg border px-3 disabled:opacity-40" @click="documentInput?.click()">Files · 1</button>
              <button type="button" :disabled="!canAddMore || !canReadClipboard" :title="clipboardButtonTitle" class="min-h-12 rounded-lg border px-3 disabled:opacity-40" @click="importFromClipboard">Paste</button>
              <button v-if="inputImages.length" type="button" :disabled="loading || requestPreparing || referenceImagesBusy" class="min-h-12 rounded-lg border px-3 text-red-600 disabled:opacity-40" @click="clearAllImages">Clear all</button>
            </div>
            <!-- Generic document picker for a single file. Validate on import. -->
            <input ref="documentInput" type="file" class="hidden" @change="handleFileSelect" />
            <input ref="fileInput" type="file" accept="image/*" multiple class="hidden" @change="handleFileSelect" />
            <p v-if="importingReferences" role="status" aria-live="polite" class="mb-2 text-sm text-violet-600 dark:text-violet-400">Preparing reference images…</p>
            <p v-if="!inputImages.length" class="mb-3 rounded-lg border border-dashed p-5 text-center text-sm text-gray-500">Add one or more photos. The first becomes REF 1, the next REF 2, and so on.</p>
            <div v-if="inputImages.length" data-reference-grid class="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <article v-for="(img, idx) in inputImages" :key="img.id" :data-reference-id="img.id"
                :draggable="!loading && !requestPreparing && !referenceImagesBusy" @dragstart="onThumbDragStart($event, img.id)" @dragover="onThumbDragOver($event, img.id)" @drop="onThumbDrop($event, img.id)" @dragend="resetDrag"
                class="min-w-0 rounded-lg border border-gray-300 p-2 dark:border-gray-700" :class="[dragId === img.id ? 'opacity-60' : '', dropId === img.id && dragId !== img.id ? 'ring-2 ring-violet-500' : '']">
                <div class="mb-1 flex items-center justify-between gap-1">
                  <span class="font-semibold">REF {{ idx + 1 }}</span>
                  <button v-if="inputImages.length > 1" type="button" draggable="false" :disabled="loading || requestPreparing || referenceImagesBusy" class="flex h-11 w-11 items-center justify-center rounded border text-xl touch-none select-none disabled:opacity-30" :aria-label="'Drag reference ' + (idx + 1)" @click.stop @dragstart.prevent.stop @pointerdown="onGripDown($event, img.id)" @pointermove="onGripMove" @pointerup="onGripUp" @pointercancel="onGripCancel" @lostpointercapture="onGripCancel" @keydown.left.prevent.stop="moveAdjacent(img.id, -1)" @keydown.right.prevent.stop="moveAdjacent(img.id, 1)">⋮⋮</button>
                </div>
                <button type="button" class="relative block aspect-[3/4] w-full overflow-hidden rounded bg-gray-100 dark:bg-gray-800" :aria-label="'View original reference ' + (idx + 1)" @click="previewReferenceId = img.id">
                  <ReferenceThumbnail :image="img" contain />
                  <span v-if="resizingIds.has(img.id)" role="status" class="absolute inset-0 flex items-center justify-center bg-black/60 text-xs text-white">Resizing…</span>
                </button>
                <div class="mt-2 grid grid-cols-2 gap-1">
                  <button type="button" :disabled="idx === 0 || loading || requestPreparing || referenceImagesBusy" class="min-h-11 rounded border text-lg disabled:opacity-30" :aria-label="'Move REF ' + (idx + 1) + ' earlier'" @click="moveAdjacent(img.id, -1)">←</button>
                  <button type="button" :disabled="idx === inputImages.length - 1 || loading || requestPreparing || referenceImagesBusy" class="min-h-11 rounded border text-lg disabled:opacity-30" :aria-label="'Move REF ' + (idx + 1) + ' later'" @click="moveAdjacent(img.id, 1)">→</button>
                  <button type="button" :disabled="loading || requestPreparing || referenceImagesBusy" class="min-h-11 rounded border text-sm font-medium text-violet-600 dark:text-violet-300 disabled:opacity-40" @click="openManagedReferenceTools(img)">Tools</button>
                  <button type="button" :disabled="loading || requestPreparing || referenceImagesBusy" class="min-h-11 rounded border text-sm text-red-600 dark:text-red-400 disabled:opacity-40" @click="removeImage(img.id)">Remove</button>
                </div>
              </article>
            </div>
            <div v-if="canAddMore" role="button" tabindex="0" @drop.prevent="handleDrop" @dragover.prevent="dragOver = true" @dragleave="dragOver = false" @click="openFilePicker" @keydown.enter.prevent="openFilePicker" @keydown.space.prevent="openFilePicker" :class="['my-3 rounded-lg border-2 border-dashed p-4 text-center text-sm cursor-pointer', dragOver ? 'border-violet-500' : 'border-gray-300 dark:border-gray-700']">+ Add REF {{ inputImages.length + 1 }} / Drop images here</div>
            <ReferenceUrlImport v-if="canAddMore" :disabled="loading || importingReferences" @add="addImportedImage" />
            <div class="mt-3 space-y-2">
              <section class="rounded-lg border border-violet-400 p-3">
                <h3 class="font-semibold">Reference quality · API request</h3>
                <p class="mb-2 text-xs text-gray-500 dark:text-gray-400">Only the outgoing copy changes. Current workspace images stay unchanged.</p>
                <label v-for="option in (['original', 'detail', 'smart'] as const)" :key="option" class="flex min-h-11 items-center gap-2 text-sm">
                  <input v-model="requestReferenceQuality" :value="option" type="radio" class="accent-violet-600" :disabled="loading || requestPreparing || referenceImagesBusy" />
                  {{ option === 'original' ? 'Original · unchanged' : option === 'detail' ? 'Detail · max 2048 px / JPEG 95%' : 'Smart · max 1600 px / JPEG 95%' }}
                </label>
                <p class="text-xs text-gray-500 dark:text-gray-400">Transparent images retain alpha; copies that are not smaller are skipped.</p>
                <button type="button" class="mt-2 min-h-11 w-full rounded border border-violet-500 px-3 text-sm font-medium text-violet-600 dark:text-violet-300 disabled:opacity-40" :disabled="loading || requestPreparing || referenceImagesBusy || !inputImages.length" @click="emit('previewRequest')">{{ requestPreparing ? 'Preparing…' : 'Preview actual payload · free' }}</button>
                <p v-if="preparedReferenceSummary" class="mt-2 text-sm">{{ preparedReferenceSummary.count }} REF · {{ (preparedReferenceSummary.sourceBytes / 1000000).toFixed(2) }} → {{ (preparedReferenceSummary.sentBytes / 1000000).toFixed(2) }} MB · Base64 ≈ {{ (preparedReferenceSummary.sentBytes * 4 / 3 / 1000000).toFixed(2) }} MB · {{ preparedReferenceSummary.prepareMs }} ms</p>
              </section>
      <details class="mb-2 rounded border border-gray-300 p-2 text-xs dark:border-gray-700">
        <summary class="cursor-pointer font-medium">Legacy import / manual resize · {{ autoResizeUploads ? 'Smart import ON' : 'Original import' }}</summary>
        <label class="mt-2 flex items-start gap-2">
          <input v-model="autoResizeUploads" type="checkbox" class="mt-0.5 accent-violet-600" :disabled="importingReferences" />
          <span>Smart compression of new local PNGs over 1600 px. Opaque → JPEG 95%; transparent → PNG. Source files unchanged.</span>
        </label>
        <label class="mt-2 flex items-start gap-2">
          <input v-model="resizeAsPng" type="checkbox" class="mt-0.5 accent-violet-600" :disabled="referenceImagesBusy" />
          <span>Use PNG for manually approved resizing.</span>
        </label>
        <p class="mt-2 text-gray-500 dark:text-gray-400">For exact workspace originals, turn off legacy Smart import and decline optional resizing. The API quality above is independent.</p>
      </details>
      <p v-if="inputImages.length && referenceTotalBytes !== undefined" class="mb-2 text-xs text-gray-500 dark:text-gray-400">Reference payload: {{ (referenceTotalBytes / 1000000).toFixed(2) }} MB · before Base64 overhead</p>

            </div>
          </div>
          <footer class="shrink-0 border-t border-gray-200 p-3 dark:border-gray-700">
            <button type="button" class="min-h-12 w-full rounded-lg bg-violet-600 px-4 font-medium text-white" @click="closeReferenceManager">Done · {{ inputImages.length }} References</button>
          </footer>
        </DialogPanel>
      </div>
    </Dialog>

    <div v-if="nativeSessionMode" class="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700">
      <p class="text-xs font-medium">Generation mode · {{ requestReferenceQuality }}</p>
      <p class="text-xs text-gray-500 dark:text-gray-400">{{ inputImages.length }} new reference(s) · {{ ((referenceTotalBytes ?? 0) / 1000000).toFixed(2) }} MB source{{ preparedReferenceSummary && preparedReferenceSummary.count === inputImages.length ? ' · ' + (preparedReferenceSummary.sentBytes / 1000000).toFixed(2) + ' MB prepared' : '' }}</p>
    </div>
    <!-- Explicit actions: a fresh request, a replay, or a separate edit instruction. -->
    <div class="space-y-2">
      <button type="button" :disabled="loading || requestPreparing || referenceImagesBusy || showReferenceManager || !repeatAvailable" class="min-h-11 w-full rounded-lg border border-gray-400 px-3 py-2 text-sm font-medium disabled:opacity-40" @click="emit('regenerate')">Regenerate</button>
      <p v-if="repeatAvailable" class="text-xs text-gray-500 dark:text-gray-400">Repeat last independent request (paid), not current edits: {{ repeatSummary }}</p>
      <template v-if="nativeSessionMode">
        <button type="button" :disabled="loading || requestPreparing || referenceImagesBusy || showReferenceManager || !sessionAnchorAvailable" class="min-h-11 w-full rounded-lg border border-violet-500 px-3 py-2 text-sm font-medium text-violet-600 dark:text-violet-300 disabled:opacity-40" @click="openModifyDialog">Modify result</button>
        <p class="text-xs text-gray-500 dark:text-gray-400">{{ sessionAnchorAvailable ? 'Use a separate edit instruction in the current session. No new references are sent.' : 'Generate or select a result with a session to modify it.' }}</p>
      </template>
    </div>
    <Dialog :open="showModifyDialog" class="relative z-50" @close="showModifyDialog = false">
      <div class="fixed inset-0 bg-black/60" aria-hidden="true" />
      <div class="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel class="w-full max-w-lg rounded-xl bg-white p-4 text-gray-900 dark:bg-gray-900 dark:text-gray-100 space-y-3">
          <DialogTitle class="font-semibold">Modify result</DialogTitle>
          <p class="text-sm">Describe only the change. Your main Prompt and original references stay unchanged. This sends a new paid text-only continuation; the session may expire.</p>
          <textarea v-model="modificationPrompt" rows="4" placeholder="What should change?" class="w-full rounded border border-gray-400 bg-transparent p-3" />
          <div class="flex justify-end gap-2">
            <button type="button" class="rounded border px-3 py-2" @click="showModifyDialog = false">Cancel</button>
            <button type="button" :disabled="!modificationPrompt.trim() || loading || requestPreparing || referenceImagesBusy || !sessionAnchorAvailable" class="rounded bg-violet-600 px-3 py-2 text-white disabled:opacity-40" @click="submitModification">Generate modification</button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
    <!-- Generate + Cancel buttons -->
    <div class="flex gap-2">
    <button
      @click="$emit('generate')"
      :disabled="!canGenerate || loading"
      :class="[
        'flex-1 rounded-lg px-4 py-2.5 text-sm font-semibold transition-all cursor-pointer',
        loading
          ? 'bg-gray-400 dark:bg-gray-600 text-white cursor-wait'
          : 'bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-40 disabled:cursor-not-allowed',
      ]"
    >
      <span v-if="loading" class="flex items-center justify-center gap-2">
        <svg class="animate-spin h-4 w-4" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" fill="none" />
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
        {{ t('generating') }}
      </span>
      <span v-else class="flex items-center justify-center gap-1.5">
        <svg v-if="inputImages.length > 0" class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
        </svg>
        <svg v-else class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456z" />
        </svg>
        {{ requestPreparing ? 'Preparing reference copies…' : nativeSessionMode ? 'New generation · ' + inputImages.length + ' REF' : inputImages.length > 0 ? t('editImage') : t('generateImage') }}
        <kbd class="ml-0.5 text-xs opacity-60">Ctrl+↵</kbd>
      </span>
    </button>
    <button
      type="button"
      @click="$emit('clear')"
      :disabled="loading || !hasContent"
      class="rounded-lg px-3 py-2.5 text-sm font-medium text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-gray-700 hover:text-red-600 hover:border-red-300 dark:hover:text-red-400 dark:hover:border-red-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
      :title="t('clearWorkspaceHint')"
    >
      {{ t('clearWorkspace') }}
    </button>
    <button
      v-if="loading"
      @click="$emit('cancel')"
      class="rounded-lg px-3 py-2.5 text-sm font-semibold bg-red-100 dark:bg-red-900/30 text-red-600 dark:text-red-400 hover:bg-red-200 dark:hover:bg-red-900/50 transition-colors cursor-pointer"
      :title="t('cancelGeneration')"
    >
      <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
    </div>

    <!-- Fullscreen prompt editor -->
    <Teleport to="body">
      <div
        v-if="showFullscreenPrompt"
        class="fixed inset-0 z-[100] flex flex-col bg-white dark:bg-gray-900"
      >
        <!-- Header -->
        <div class="shrink-0 flex items-center justify-between border-b border-gray-200 dark:border-gray-800 px-6 py-3">
          <div class="flex items-center gap-3">
            <h2 class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ t('prompt') }}</h2>
            <span class="text-xs text-gray-400">{{ prompt.length }} {{ t('promptCharCount') }}</span>
          </div>
          <div class="flex items-center gap-2">
            <button
              v-if="prompt.length > 0"
              @click="prompt = ''"
              class="rounded-lg p-2 text-gray-400 hover:text-red-500 transition-colors cursor-pointer"
              :title="t('clearPrompt')"
            >
              <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
            <button
              @click="showFullscreenPrompt = false"
              class="rounded-lg bg-violet-600 p-2 text-white hover:bg-violet-700 transition-colors cursor-pointer"
              :title="t('done')"
            >
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
            </svg>
            </button>
          </div>
        </div>
        <!-- Editor -->
        <textarea
          v-model="prompt"
          :placeholder="t('promptPlaceholder')"
          class="flex-1 w-full px-6 py-4 text-base text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900 placeholder-gray-400 focus:outline-none resize-none"
          autofocus
          @keydown.escape="showFullscreenPrompt = false"
        />
      </div>
    </Teleport>
  </div>
</template>

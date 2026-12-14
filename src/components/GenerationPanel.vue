<script setup lang="ts">
import { ref, computed } from 'vue'
import {
  Listbox,
  ListboxButton,
  ListboxOptions,
  ListboxOption,
} from '@headlessui/vue'
import { getMaxInputImages, getModelsForProvider } from '../config/models'
import { getModelDescriptionKey } from '../config/modelDescriptions'
import type { ModelOption, InputImage, Provider } from '../types'
import { useI18n } from '../composables/useI18n'
import type { MessageKey } from '../i18n/messages'
import GroupedModelSelector from './GroupedModelSelector.vue'
import ReferenceUrlImport from './ReferenceUrlImport.vue'
import ReferenceThumbnail from './ReferenceThumbnail.vue'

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

const emit = defineEmits<{
  (e: 'generate'): void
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
}>()

const filteredModels = computed(() => getModelsForProvider(selectedProvider.value))

function onProviderChange(provider: Provider) {
  emit('providerChange', provider)
}

const dragOver = ref(false)
const fileInput = ref<HTMLInputElement>()
const showFullscreenPrompt = ref(false)

// Drag reorder state
const dragId = ref<string | null>(null)
const dropId = ref<string | null>(null)
let dragPointer: number | null = null

const canGenerate = computed(() => prompt.value.trim().length > 0 && !props.referenceImagesBusy)
const maxImages = computed(() => getMaxInputImages(selectedModel.value.id))
const canAddMore = computed(() => inputImages.value.length < maxImages.value)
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
  if (props.loading || inputImages.value.length >= maxImages.value) return
  const first = inputImages.value.length === 0
  inputImages.value = [...inputImages.value, image]
  if (first) emit('firstImageAdded', image.id)
}

function addFiles(files: Iterable<File>) {
  const candidates = Array.from(files).filter((file) => file.type.startsWith('image/'))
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

defineExpose({ addClipboardFiles })

function removeImage(id: string) {
  inputImages.value = inputImages.value.filter((img) => img.id !== id)
}

function clearAllImages() {
  emit('cancelImports')
  inputImages.value = []
}

function openFilePicker() {
  fileInput.value?.click()
}

// Reorder by stable ID: an import can append references while a drag is in progress.
function moveReference(fromId: string, toId: string) {
  if (fromId === toId) return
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

    <!-- Image upload for image-to-image -->
    <div>
      <div class="flex items-center justify-between mb-1">
        <label class="block text-sm font-medium text-gray-700 dark:text-gray-300">
          {{ t('referenceImages') }}
          <span class="font-normal text-gray-400">({{ inputImages.length }}/{{ maxImages }})</span>
        </label>
        <div class="flex items-center gap-2">
          <button
            type="button"
            :disabled="!canAddMore || !canReadClipboard"
            :title="clipboardButtonTitle"
            :aria-label="t('importFromClipboard')"
            class="rounded p-0.5 text-violet-600 dark:text-violet-400 hover:text-violet-700 dark:hover:text-violet-300 disabled:text-gray-400 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-violet-500 cursor-pointer"
            @click="importFromClipboard"
          >
            <svg class="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 5H7a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-2M9 5a2 2 0 012-2h2a2 2 0 012 2M9 5a2 2 0 002 2h2a2 2 0 002-2m-1 8h6m-3-3v6" />
            </svg>
          </button>
          <button
            v-if="inputImages.length > 0"
            @click="clearAllImages"
            class="text-gray-400 hover:text-red-500 transition-colors cursor-pointer"
            :title="t('clearAll')"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      </div>

      <p v-if="inputImages.length" class="mb-2 text-xs text-gray-500 dark:text-gray-400">Tap Tools below any REF to crop, edit or layer it. REF numbers are the order sent in a new request.</p>
      <!-- Thumbnail grid with drag reorder -->
      <div v-if="inputImages.length > 0" data-reference-grid class="flex flex-wrap gap-1.5 mb-2">
        <div v-for="(img, idx) in inputImages" :key="img.id" :data-reference-id="img.id" class="flex flex-col items-center gap-1">
        <div
          :data-reference-id="img.id"
          draggable="true"
          @dragstart="onThumbDragStart($event, img.id)"
          @dragover="onThumbDragOver($event, img.id)"
          @drop="onThumbDrop($event, img.id)"
          @dragend="resetDrag"
          :class="[
            'group relative w-14 h-14 rounded-md overflow-hidden border-2 cursor-grab active:cursor-grabbing transition-all',
            dragId === img.id ? 'opacity-60 scale-95' : '',
            dropId === img.id && dragId !== null && dragId !== img.id ? 'border-violet-500' : 'border-transparent',
          ]"
        >
          <button type="button" class="block h-full w-full cursor-pointer focus-visible:outline-2 focus-visible:outline-violet-500" :disabled="loading || referenceImagesBusy || resizingIds.has(img.id)" :aria-label="'Open tools for reference ' + (idx + 1)" title="Reference image tools" @click="emit('referenceTools', img)">
            <ReferenceThumbnail :image="img" />
          </button>
          <button
            @click.stop="removeImage(img.id)"
            class="absolute -top-0.5 -right-0.5 w-4 h-4 bg-red-500 text-white rounded-full text-[10px] leading-none flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          >
            ×
          </button>
          <button v-if="inputImages.length > 1" type="button" draggable="false"
            class="absolute top-0 left-0 z-10 flex h-6 w-6 items-center justify-center rounded-br bg-black/70 text-white cursor-grab active:cursor-grabbing touch-none select-none"
            :aria-label="'Move reference ' + (idx + 1) + '; use left or right arrow keys'"
            title="Drag to reorder references"
            @click.stop @dragstart.prevent.stop
            @pointerdown="onGripDown($event, img.id)" @pointermove="onGripMove" @pointerup="onGripUp"
            @pointercancel="onGripCancel" @lostpointercapture="onGripCancel"
            @keydown.left.prevent.stop="moveAdjacent(img.id, -1)" @keydown.right.prevent.stop="moveAdjacent(img.id, 1)">
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="5" r="1.7"/><circle cx="15" cy="5" r="1.7"/><circle cx="9" cy="12" r="1.7"/><circle cx="15" cy="12" r="1.7"/><circle cx="9" cy="19" r="1.7"/><circle cx="15" cy="19" r="1.7"/></svg>
          </button>
          <span class="pointer-events-none absolute bottom-0 left-0 w-full bg-black/50 text-white text-[9px] text-center leading-tight">
            {{ idx + 1 }}
          </span>
          <div v-if="resizingIds.has(img.id)" class="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50" role="status" :aria-label="t('referenceImageResizing')">
            <svg class="h-6 w-6 animate-spin text-white" viewBox="0 0 24 24" aria-hidden="true">
              <circle class="opacity-30" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="3" fill="none" />
              <path d="M12 3a9 9 0 019 9" stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none" />
            </svg>
            <span class="sr-only">{{ t('referenceImageResizing') }}</span>
          </div>
        </div>
        <button type="button" class="w-full min-h-8 rounded border border-violet-400 px-1 text-[10px] font-medium text-violet-600 dark:text-violet-300 disabled:opacity-40" :disabled="loading || referenceImagesBusy || resizingIds.has(img.id)" @click="emit('referenceTools', img)">REF {{ idx + 1 }} · Tools</button>
        <div v-if="inputImages.length > 1" class="flex gap-0.5">
          <button type="button" :disabled="idx === 0 || loading || referenceImagesBusy" :aria-label="'Move reference ' + (idx + 1) + ' earlier'" title="Move earlier" class="min-h-8 min-w-7 rounded border border-gray-300 dark:border-gray-600 text-sm disabled:opacity-25" @click.stop="moveAdjacent(img.id, -1)">←</button>
          <button type="button" :disabled="idx === inputImages.length - 1 || loading || referenceImagesBusy" :aria-label="'Move reference ' + (idx + 1) + ' later'" title="Move later" class="min-h-8 min-w-7 rounded border border-gray-300 dark:border-gray-600 text-sm disabled:opacity-25" @click.stop="moveAdjacent(img.id, 1)">→</button>
        </div>
        </div>
      </div>

      <p v-if="inputImages.length > 1" class="mb-2 text-xs text-gray-500 dark:text-gray-400">Drag the dotted handle or tap the arrows. Numbers define reference order.</p>
      <p v-if="importingReferences" role="status" aria-live="polite" class="mb-2 flex items-center gap-2 text-xs text-violet-600 dark:text-violet-400">
        <span aria-hidden="true" class="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"></span>
        Preparing reference images…
      </p>
      <details class="mb-2 rounded border border-gray-300 p-2 text-xs dark:border-gray-700">
        <summary class="cursor-pointer font-medium">Reference quality · {{ autoResizeUploads ? 'Smart 1600 / JPEG 95%' : 'Original' }}</summary>
        <label class="mt-2 flex items-start gap-2">
          <input v-model="autoResizeUploads" type="checkbox" class="mt-0.5 accent-violet-600" :disabled="importingReferences" />
          <span>Smart compression of new local PNGs over 1600 px. Opaque → JPEG 95%; transparent → PNG. Source files unchanged.</span>
        </label>
        <label class="mt-2 flex items-start gap-2">
          <input v-model="resizeAsPng" type="checkbox" class="mt-0.5 accent-violet-600" :disabled="referenceImagesBusy" />
          <span>Use PNG for manually approved resizing.</span>
        </label>
        <p class="mt-2 text-gray-500 dark:text-gray-400">For exact originals, turn off Smart and decline the optional resize dialog.</p>
      </details>
      <p v-if="inputImages.length && referenceTotalBytes !== undefined" class="mb-2 text-xs text-gray-500 dark:text-gray-400">Reference payload: {{ (referenceTotalBytes / 1000000).toFixed(2) }} MB · before Base64 overhead</p>
      <!-- Upload zone -->
      <div
        v-if="canAddMore"
        @drop.prevent="handleDrop"
        @dragover.prevent="dragOver = true"
        @dragleave="dragOver = false"
        @click="openFilePicker"
        role="button"
        tabindex="0"
        :aria-busy="importingReferences"
        @keydown.enter.prevent="openFilePicker"
        @keydown.space.prevent="openFilePicker"
        :class="[
          'flex flex-col items-center justify-center rounded-lg border-2 border-dashed cursor-pointer transition-colors',
          inputImages.length > 0 ? 'p-3' : 'p-6',
          dragOver
            ? 'border-violet-500 bg-violet-50 dark:bg-violet-900/20'
            : 'border-gray-300 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-600',
        ]"
      >
        <svg class="w-6 h-6 text-gray-400 mb-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
        <p class="text-xs text-gray-500 dark:text-gray-400">
          {{ inputImages.length > 0 ? t('addMoreImages') : t('dropImages') }}
        </p>
      </div>
      <input ref="fileInput" type="file" accept="image/*" multiple class="hidden" @change="handleFileSelect" />
      <ReferenceUrlImport v-if="canAddMore" :disabled="loading || importingReferences" @add="addImportedImage" />
    </div>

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
        {{ inputImages.length > 0 ? t('editImage') : t('generateImage') }}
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

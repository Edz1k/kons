<script setup lang="ts">
import type { DealItem } from '~/types/crm'
import { ImagePlus, Link2, Loader2, Trash2, Upload } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { accessToken, api, assetUrl } from '~/api/directus'

/**
 * Фото позиции сделки для КП. У товаров не со склада своего фото нет — его можно дать ссылкой или загрузить.
 * У позиции со склада без своего фото в КП пойдёт фото товара со склада.
 */
const props = defineProps<{ item: DealItem, dealId: number, readonly?: boolean }>()

const crm = useCrmStore()
const open = ref(false)
const url = ref('')
const busy = ref(false)
const token = ref<string | null>(null)
const picker = ref<HTMLInputElement | null>(null)
onMounted(async () => (token.value = await accessToken()))

const thumb = computed(() => (props.item.photo ? assetUrl(props.item.photo, token.value, 'width=160&height=160&fit=cover&quality=80') : ''))
const big = computed(() => (props.item.photo ? assetUrl(props.item.photo, token.value, 'width=800&quality=85') : ''))

async function save(body: { url?: string, data?: string }) {
  busy.value = true
  try {
    await api(`/crm-kp/items/${props.item.id}/photo`, { method: 'POST', body })
    await crm.refreshDeal(props.dealId)
    url.value = ''
    open.value = false
    toast.success('Фото добавлено — оно будет в КП')
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
  }
}

/** Картинка с телефона/компьютера: уменьшаем до 1200 px в JPEG — запрос к серверу ограничен ~1 МБ. */
function shrink(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const src = URL.createObjectURL(file)
    img.onload = () => {
      const scale = Math.min(1, 1200 / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff' // прозрачный PNG → белый фон, а не чёрный
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(src)
      resolve(canvas.toDataURL('image/jpeg', 0.85))
    }
    img.onerror = () => {
      URL.revokeObjectURL(src)
      reject(new Error('Это не картинка'))
    }
    img.src = src
  })
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file)
    return
  try {
    await save({ data: await shrink(file) })
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}

async function remove() {
  busy.value = true
  try {
    await api(`/crm-kp/items/${props.item.id}/photo`, { method: 'DELETE' })
    await crm.refreshDeal(props.dealId)
    open.value = false
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <button
    v-if="item.photo" type="button" class="size-8 shrink-0 overflow-hidden rounded-lg border bg-muted"
    :disabled="readonly" aria-label="Фото позиции" @click="open = true"
  >
    <img :src="thumb" alt="" class="size-full object-cover">
  </button>
  <button
    v-else-if="!readonly" type="button"
    class="inline-flex h-8 items-center gap-1.5 rounded-full border border-dashed px-3 text-xs font-semibold text-muted-foreground hover:border-foreground/30 hover:text-foreground"
    @click="open = true"
  >
    <ImagePlus class="size-3.5" /> {{ item.variant ? 'Фото со склада · заменить' : 'Фото' }}
  </button>

  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Фото позиции</DialogTitle>
        <DialogDescription>Попадёт в коммерческое предложение рядом с «{{ item.name || 'товаром' }}»</DialogDescription>
      </DialogHeader>

      <img v-if="item.photo" :src="big" alt="" class="max-h-64 w-full rounded-xl border object-contain">

      <form class="flex gap-2" @submit.prevent="url.trim() && save({ url: url.trim() })">
        <div class="relative flex-1">
          <Link2 class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="url" type="url" inputmode="url" class="h-11 pl-9" placeholder="Ссылка на картинку" :disabled="busy" />
        </div>
        <Button type="submit" class="h-11" :disabled="busy || !url.trim()">
          <Loader2 v-if="busy" class="animate-spin" /><template v-else>
            Добавить
          </template>
        </Button>
      </form>

      <div class="flex flex-wrap gap-2">
        <Button type="button" variant="outline" class="h-11 flex-1" :disabled="busy" @click="picker?.click()">
          <Upload /> Загрузить с устройства
        </Button>
        <Button v-if="item.photo" type="button" variant="ghost" class="h-11 text-destructive hover:text-destructive" :disabled="busy" @click="remove">
          <Trash2 /> Убрать
        </Button>
      </div>
      <input ref="picker" type="file" accept="image/jpeg,image/png,image/webp" class="hidden" @change="onFile">
    </DialogContent>
  </Dialog>
</template>

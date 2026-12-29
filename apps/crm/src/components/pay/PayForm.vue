<script setup lang="ts">
import type { PayRequest } from '~/composables/usePay'
import { Paperclip } from '@lucide/vue'
import { toast } from 'vue-sonner'

/** Заявка на оплату: новая или правка. Счёт (фото или PDF) уходит отдельным запросом после сохранения. */
const props = defineProps<{ request: PayRequest | null, suppliers: string[] }>()
const emit = defineEmits<{ saved: [] }>()
const open = defineModel<boolean>('open', { required: true })
const session = useSessionStore()

const busy = ref(false)
const file = ref<File | null>(null)
/** заявка сохранилась, а файл нет: повтор не должен создать вторую */
const savedId = ref<number | null>(null)
const form = reactive({ supplier: '', amount: '', category: '', purpose: '', deal: '' })
const categories = computed(() => PAY_CATEGORIES.filter(c => !c.head || session.isHead))

watch(open, (v) => {
  if (!v)
    return
  const r = props.request
  file.value = null
  savedId.value = null
  Object.assign(form, { supplier: r?.supplier ?? '', amount: r ? String(r.amount) : '', category: r?.category ?? '', purpose: r?.purpose ?? '', deal: r?.deal_number ? String(r.deal_number) : '' })
})

function pick(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null
}

async function save() {
  if (busy.value)
    return
  const amount = Number(String(form.amount).replace(/\s/g, '').replace(',', '.'))
  if (!(amount > 0))
    return void toast.error('Проверьте сумму')
  if (!form.category)
    return void toast.error('Выберите, за что платим')
  busy.value = true
  try {
    const blob = file.value ? await payApi.prepare(file.value) : null
    if (blob && blob.size > 10 * 1024 * 1024)
      throw new Error('Файл больше 10 МБ')
    const id = props.request?.id ?? savedId.value
    const saved = await payApi.save(id, { supplier: form.supplier.trim(), amount, category: form.category, purpose: form.purpose.trim(), deal: form.deal.trim() || null })
    savedId.value = id ?? saved.id
    emit('saved')
    if (blob)
      await payApi.upload(savedId.value, blob)
    toast.success(session.isHead ? 'Сохранено' : 'Отправлено на согласование')
    emit('saved')
    open.value = false
  }
  catch (error) {
    toast.error(savedId.value && !props.request ? `Заявка сохранена, а счёт не загрузился: ${(error as Error).message}` : (error as Error).message)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ request ? 'Изменить заявку' : 'Нужно оплатить' }}</DialogTitle>
        <DialogDescription>{{ session.isHead ? 'Заявка руководителя сразу согласована' : 'Заявку увидят руководители' }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <Input v-model="form.supplier" class="h-11" maxlength="200" placeholder="Кому: поставщик" aria-label="Кому" list="pay-suppliers" required />
        <datalist id="pay-suppliers">
          <option v-for="s in suppliers" :key="s" :value="s" />
        </datalist>
        <Input v-model="form.amount" class="h-11" inputmode="decimal" maxlength="15" placeholder="Сумма, ₸" aria-label="Сумма" required />
        <div class="flex flex-wrap gap-2" role="group" aria-label="За что">
          <button
            v-for="c in categories" :key="c.id" type="button" class="h-10 rounded-full border px-4 text-sm font-semibold"
            :class="form.category === c.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-background'"
            :aria-pressed="form.category === c.id" @click="form.category = c.id"
          >
            {{ c.name }}
          </button>
        </div>
        <Input v-model="form.purpose" class="h-11" maxlength="500" placeholder="Подробнее: «ручки, 300 шт»" aria-label="Подробнее" />
        <Input v-model="form.deal" class="h-11" inputmode="numeric" maxlength="9" placeholder="Номер сделки, если под заказ" aria-label="Номер сделки" />
        <label class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ring">
          <Paperclip class="size-4 shrink-0" />
          <span class="min-w-0 truncate">{{ file?.name ?? (request?.file ? 'Заменить счёт' : 'Приложить счёт: фото или PDF') }}</span>
          <input type="file" class="sr-only" accept="image/*,application/pdf" @change="pick">
        </label>
        <DialogFooter class="gap-2">
          <Button type="button" variant="outline" @click="open = false">
            Отмена
          </Button>
          <Button type="submit" :disabled="busy">
            {{ busy ? 'Сохраняем…' : session.isHead || request ? 'Сохранить' : 'Отправить' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

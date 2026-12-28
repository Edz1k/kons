<script setup lang="ts">
import type { Supplier } from '~/types/crm'
import { Trash2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'

/**
 * Карточка поставщика: завести (вручную, из заявки или сделки — initial) или поправить (supplier).
 * Номер уже есть в журнале — второго не заводим.
 */
const props = defineProps<{ supplier?: Supplier | null, initial?: Partial<Supplier>, hint?: string }>()
const emit = defineEmits<{ saved: [] }>()
const open = defineModel<boolean>('open', { required: true })

const crm = useCrmStore()
const { confirm } = useConfirm()
const busy = ref(false)
const form = reactive({ name: '', contact: '', phone: '', wechat: '', products: '', place: '', note: '' })

watch(open, (v) => {
  if (!v)
    return
  const from = props.supplier ?? props.initial ?? {}
  for (const key of Object.keys(form) as (keyof typeof form)[])
    form[key] = from[key] ?? ''
}, { immediate: true })

const phoneKeys = (s: string | null) => String(s ?? '').split(/[,;]/).map(x => x.replace(/\D/g, '').slice(-10)).filter(x => x.length === 10)
const same = computed(() => {
  const keys = phoneKeys(form.phone)
  return crm.suppliers.find(s => s.id !== props.supplier?.id && phoneKeys(s.phone).some(k => keys.includes(k))) ?? null
})

async function save() {
  if (busy.value || !form.name.trim())
    return
  busy.value = true
  try {
    const body = {
      name: form.name.trim(),
      contact: form.contact.trim() || null,
      phone: form.phone.trim() || null,
      wechat: form.wechat.trim() || null,
      products: form.products.trim() || null,
      place: form.place.trim() || null,
      note: form.note.trim() || null,
    }
    if (props.supplier) {
      await api(`/items/crm_suppliers/${props.supplier.id}`, { method: 'PATCH', body })
      toast.success('Сохранено')
    }
    else if (same.value) {
      toast.success(`«${same.value.name}» уже есть в поставщиках`)
    }
    else {
      await api('/items/crm_suppliers', { method: 'POST', body: { ...body, client: props.initial?.client ?? null } })
      toast.success('Поставщик сохранён')
    }
    emit('saved')
    open.value = false
    await crm.loadSuppliers()
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
  }
}

async function remove() {
  const s = props.supplier
  if (!s || !(await confirm({ title: `Удалить поставщика «${s.name}»?`, description: 'Карточку не вернуть.', action: 'Удалить', danger: true })))
    return
  try {
    await api(`/items/crm_suppliers/${s.id}`, { method: 'DELETE' })
    toast.success('Поставщик удалён')
    open.value = false
    await crm.loadSuppliers()
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ supplier ? supplier.name : 'Новый поставщик' }}</DialogTitle>
        <DialogDescription>{{ hint ?? 'Журнал видят только руководители' }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <Input v-model="form.name" class="h-11" maxlength="200" placeholder="Компания или имя" required />
        <Input v-model="form.products" class="h-11" maxlength="250" placeholder="Что поставляет: «Бейсболки, футболки»" />
        <div class="grid grid-cols-2 gap-2">
          <Input v-model="form.contact" class="h-11" maxlength="200" placeholder="Контактное лицо" />
          <Input v-model="form.place" class="h-11" maxlength="200" placeholder="Город или страна" />
        </div>
        <div class="grid grid-cols-2 gap-2">
          <Input v-model="form.phone" class="h-11" type="tel" maxlength="60" placeholder="Телефон" />
          <Input v-model="form.wechat" class="h-11" maxlength="100" placeholder="WeChat ID" autocapitalize="none" />
        </div>
        <Textarea v-model="form.note" maxlength="5000" placeholder="Заметка: цены, сроки, минимальный заказ" />
        <p v-if="same" class="rounded-xl bg-warning/10 px-3 py-2 text-xs font-semibold text-warning">
          Этот номер уже есть в поставщиках: «{{ same.name }}»
        </p>
        <DialogFooter class="gap-2">
          <Button v-if="supplier" type="button" variant="ghost" class="text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto" @click="remove">
            <Trash2 /> Удалить
          </Button>
          <Button type="button" variant="outline" @click="open = false">
            Отмена
          </Button>
          <Button type="submit" :disabled="busy">
            {{ busy ? 'Сохраняем…' : 'Сохранить' }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import type { Supplier } from '~/types/crm'
import { Phone, Plus, Search, Truck } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { phoneHref } from '~/utils/crm'

/**
 * Поставщики: кто предлагает нам свой товар. Только для руководителей — и в меню, и на сервере
 * (прав на crm_suppliers у сотрудников нет). Попадают сюда вручную, из заявки («Входящие») или из сделки.
 */
const crm = useCrmStore()
crm.loadSuppliers().catch(error => toast.error((error as Error).message))

const q = ref('')
const digits = (s: string | null) => String(s ?? '').replace(/\D/g, '')
const list = computed(() => {
  const term = q.value.trim().toLowerCase()
  const d = digits(term)
  return crm.suppliers.filter(s => !term
    || [s.name, s.contact, s.wechat, s.products, s.place, s.note].some(v => v?.toLowerCase().includes(term))
    || (d.length >= 4 && digits(s.phone).includes(d)))
})

/** По WeChat ID чат ссылкой не открыть — копируем, дальше вставляют в поиск WeChat. */
async function copyWechat(id: string) {
  try {
    await navigator.clipboard.writeText(id)
    toast.success(`WeChat ID «${id}» скопирован — вставьте в поиск WeChat`)
  }
  catch {
    toast(`WeChat ID: ${id}`)
  }
}

const open = ref(false)
const editing = ref<Supplier | null>(null)
function show(s: Supplier | null) {
  editing.value = s
  open.value = true
}
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center gap-2">
    <div class="relative min-w-0 flex-1 sm:max-w-sm">
      <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="q" type="search" class="h-10 rounded-full bg-background pl-9" placeholder="Название, товар, телефон" />
    </div>
    <Button type="button" class="ml-auto h-10 rounded-full" @click="show(null)">
      <Plus /> Поставщик
    </Button>
  </div>

  <ul v-if="list.length" class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
    <li v-for="s in list" :key="s.id" class="flex min-w-0 items-start gap-2 rounded-2xl border bg-background p-4 wrap-anywhere">
      <button type="button" class="min-w-0 flex-1 text-left" @click="show(s)">
        <b class="block text-sm">{{ s.name }}</b>
        <span v-if="s.products" class="mt-0.5 block text-sm text-foreground/80">{{ s.products }}</span>
        <small class="mt-1 block text-xs text-muted-foreground">{{ [s.place, s.contact, s.phone, s.wechat && `WeChat: ${s.wechat}`].filter(Boolean).join(' · ') || 'без контактов' }}</small>
        <span v-if="s.note" class="mt-2 line-clamp-3 text-xs whitespace-pre-line text-muted-foreground">{{ s.note }}</span>
      </button>
      <Button v-if="phoneHref(s.phone)" as="a" :href="phoneHref(s.phone)" variant="ghost" size="icon" class="shrink-0 rounded-full" aria-label="Позвонить">
        <Phone />
      </Button>
      <WhatsappButton :client="s.client" :phone="s.phone" variant="ghost" class="shrink-0" />
      <Button v-if="s.wechat" type="button" variant="ghost" size="sm" class="shrink-0 rounded-full px-2 text-xs text-success" title="Скопировать WeChat ID" @click="copyWechat(s.wechat)">
        WeChat
      </Button>
    </li>
  </ul>
  <div v-else class="grid place-items-center gap-2 py-20 text-center text-muted-foreground">
    <Truck class="size-10 opacity-40" />
    <p class="text-sm">
      {{ q ? 'Никого не нашли' : 'Поставщиков пока нет. Добавьте вручную или нажмите «В поставщики» в заявке' }}
    </p>
  </div>

  <SupplierDialog v-model:open="open" :supplier="editing" />
</template>

<route lang="yaml">
meta:
  title: Поставщики
  head: true
</route>

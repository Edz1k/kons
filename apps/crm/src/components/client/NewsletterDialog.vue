<script setup lang="ts">
import { Mail, Search, Send } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { money } from '~/utils/crm'

/**
 * «Рассылка о новинке» из CRM: менеджер выбирает товар и одной кнопкой отправляет письмо всем своим клиентам
 * с почтой. Руководитель выбирает, кому: своим, клиентам менеджера или всем. Письмо собирает сервер
 * (то же, что из CMS: фото цветов, цена со скидкой клиента, «Отписаться»).
 */
const open = defineModel<boolean>('open', { required: true })

interface ProductOption { id: number, title: string, price: number | null, status: string }

const crm = useCrmStore()
const session = useSessionStore()
const { confirm } = useConfirm()

const q = ref('')
const found = ref<ProductOption[]>([])
const product = ref<ProductOption | null>(null)
const note = ref('')
const audience = ref<string>('mine')
const count = ref<number | null>(null)
const busy = ref(false)

watch(open, (v) => {
  if (v) {
    q.value = ''
    found.value = []
    product.value = null
    note.value = ''
    audience.value = 'mine'
    count.value = null
  }
})

watchDebounced(q, async () => {
  const term = q.value.trim()
  found.value = term.length < 2
    ? []
    : await api<ProductOption[]>('/items/products', {
      query: { fields: 'id,title,price,status', filter: JSON.stringify({ title: { _icontains: term } }), sort: '-id', limit: 20 },
    }).catch(() => [])
}, { debounce: 250 })

const errorText = (e: unknown) => (e as Error).message || 'Не получилось'

/** Сколько клиентов получат письмо — считает сервер (почта, отписки, дубли). */
async function recount() {
  count.value = null
  if (!product.value)
    return
  const res = await api<{ recipients: number }>('/newsletter-crm/send', {
    method: 'POST',
    body: { product: product.value.id, audience: audience.value, dry: true },
  }).catch(() => null)
  // -1: сервер рассылки недоступен (расширение не выложено) — не путать с «некому отправлять»
  count.value = res ? res.recipients : -1
}
watch([product, audience], recount)

const audienceName = computed(() => audience.value === 'mine'
  ? 'вашим клиентам'
  : audience.value === 'all' ? 'всем клиентам' : `клиентам: ${crm.staffName(audience.value)}`)

async function send(test: boolean) {
  if (!product.value)
    return
  if (!test) {
    const ok = await confirm({
      title: `Разослать «${product.value.title}»?`,
      description: `Письмо получат ${count.value ?? 0} — ${audienceName.value}. Отменить отправку будет нельзя.`,
      action: 'Разослать',
    })
    if (!ok)
      return
  }
  busy.value = true
  try {
    const res = await api<{ recipients: number }>('/newsletter-crm/send', {
      method: 'POST',
      body: { product: product.value.id, audience: audience.value, note: note.value.trim(), test },
    })
    toast.success(test
      ? 'Тестовое письмо отправлено вам на почту'
      : `Рассылка запущена: ${res.recipients} писем. Итог придёт в уведомления`)
    if (!test)
      open.value = false
  }
  catch (e) {
    toast.error(errorText(e))
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Рассылка о новинке</DialogTitle>
        <DialogDescription>
          Письмо с фото, ценой со скидкой клиента и ссылкой «Отписаться» уйдёт каждому клиенту с почтой
        </DialogDescription>
      </DialogHeader>

      <div v-if="!product" class="space-y-2">
        <div class="relative">
          <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="q" type="search" class="h-11 pl-9" placeholder="Название товара" />
        </div>
        <ul class="divide-y rounded-xl border">
          <li v-for="p in found" :key="p.id">
            <button type="button" class="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-muted" @click="product = p">
              <span class="min-w-0 flex-1 text-sm font-semibold">{{ p.title }}</span>
              <small v-if="p.price" class="shrink-0 text-xs text-muted-foreground">{{ money(p.price) }}</small>
            </button>
          </li>
          <li v-if="!found.length" class="px-3 py-2.5 text-sm text-muted-foreground">
            {{ q.trim().length < 2 ? 'Начните вводить название' : 'Ничего не нашлось' }}
          </li>
        </ul>
      </div>

      <template v-else>
        <div class="flex items-center gap-3 rounded-2xl border bg-muted/40 p-3">
          <Mail class="size-5 shrink-0 text-primary" />
          <span class="min-w-0 flex-1">
            <b class="block text-sm">{{ product.title }}</b>
            <small v-if="product.price" class="text-xs text-muted-foreground">{{ money(product.price) }}</small>
          </span>
          <Button type="button" variant="ghost" size="sm" @click="product = null">
            Другой
          </Button>
        </div>

        <label v-if="session.isHead" class="block space-y-1.5">
          <span class="text-xs font-bold text-muted-foreground uppercase">Кому</span>
          <Select v-model="audience">
            <SelectTrigger class="h-11 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mine">
                Моим клиентам
              </SelectItem>
              <SelectItem value="all">
                Всем клиентам
              </SelectItem>
              <SelectItem v-for="u in crm.managers.filter(m => m.id !== session.me?.id)" :key="u.id" :value="u.id">
                Клиентам: {{ crm.staffName(u.id) }}
              </SelectItem>
            </SelectContent>
          </Select>
        </label>

        <Textarea v-model="note" maxlength="600" placeholder="Своими словами о товаре (необязательно — иначе возьмём описание с сайта)" />

        <p class="text-sm">
          <template v-if="count === null">
            Считаем получателей…
          </template>
          <template v-else-if="count > 0">
            Получат письмо: <b>{{ count }}</b> — {{ audienceName }} с почтой
          </template>
          <span v-else-if="count === -1" class="text-destructive">Сервер рассылки недоступен — попробуйте позже</span>
          <span v-else class="text-destructive">Некому отправлять: у этих клиентов нет почты в карточке</span>
        </p>

        <DialogFooter>
          <Button type="button" variant="outline" :disabled="busy" @click="send(true)">
            Тест себе на почту
          </Button>
          <Button type="button" :disabled="busy || !count || count < 0" @click="send(false)">
            <Send /> Разослать{{ count && count > 0 ? ` ${count}` : '' }}
          </Button>
        </DialogFooter>
      </template>
    </DialogContent>
  </Dialog>
</template>

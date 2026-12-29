<script setup lang="ts">
import type { PayRequest, PayStatus, PaySummary } from '~/composables/usePay'
import { HandCoins, Paperclip, Plus } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { dayOf, fdate, money, today } from '~/utils/crm'

/** Оплаты поставщикам: менеджер просит оплатить, руководитель согласует и отмечает оплату. Менеджер видит только свои. */
const session = useSessionStore()
const { confirm } = useConfirm()

const TABS: { id: PayStatus, name: string }[] = [
  { id: 'new', name: 'Согласовать' },
  { id: 'approved', name: 'К оплате' },
  { id: 'paid', name: 'Оплачены' },
  { id: 'rejected', name: 'Отклонены' },
]
const tabName = (t: typeof TABS[number]) => (t.id === 'new' && !session.isHead ? 'Ждут' : t.name)

const rows = ref<PayRequest[]>([])
const loaded = ref(false)
const tab = ref<PayStatus>('new')
const month = ref(today().slice(0, 7))
const summary = ref<PaySummary | null>(null)
const busy = ref(false)

const count = (s: PayStatus) => rows.value.filter(r => r.status === s).length
const list = computed(() => rows.value.filter(r => r.status === tab.value && (tab.value !== 'paid' || r.paid_on?.startsWith(month.value))))
const listSum = computed(() => list.value.reduce((a, r) => a + r.amount, 0))
const suppliers = computed(() => [...new Set(rows.value.map(r => r.supplier))])
const canEdit = (r: PayRequest) => r.status !== 'paid' && (session.isHead || r.status !== 'approved')

async function load() {
  try {
    const [list, sum] = await Promise.all([payApi.list(), session.isHead && month.value ? payApi.summary(month.value) : null])
    rows.value = list
    summary.value = sum
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  loaded.value = true
}
load().then(() => {
  if (!count('new') && count('approved'))
    tab.value = 'approved'
})
watch(month, load)
useEventListener(document, 'visibilitychange', () => document.visibilityState === 'visible' && load())

const formOpen = ref(false)
const fileOpen = ref(false)
const payOpen = ref(false)
const rejectOpen = ref(false)
const current = ref<PayRequest | null>(null)
const reason = ref('')
const paidOn = ref(today())

function show(target: 'form' | 'file' | 'pay' | 'reject', r: PayRequest | null) {
  current.value = r
  reason.value = ''
  paidOn.value = today()
  ;({ form: formOpen, file: fileOpen, pay: payOpen, reject: rejectOpen })[target].value = true
}

async function act(fn: () => Promise<unknown>, done: string) {
  if (busy.value)
    return
  busy.value = true
  try {
    await fn()
    toast.success(done)
    payOpen.value = false
    rejectOpen.value = false
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
    await load()
  }
}

async function remove(r: PayRequest) {
  if (await confirm({ title: `Удалить заявку на ${money(r.amount)}?`, description: `${r.supplier}. Заявку и счёт не вернуть.`, action: 'Удалить', danger: true }))
    act(() => payApi.remove(r.id), 'Заявка удалена')
}
async function undo(r: PayRequest) {
  if (await confirm({ title: 'Снять отметку об оплате?', description: `${r.supplier}, ${money(r.amount)}. Заявка вернётся в «К оплате».`, action: 'Снять' }))
    act(() => payApi.status(r.id, 'approved'), 'Отметка снята')
}
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center gap-2">
    <label v-if="session.isHead" class="flex items-center gap-2 text-sm font-semibold">
      Месяц
      <Input v-model="month" type="month" class="h-10 w-auto rounded-full bg-background" :max="today().slice(0, 7)" required />
    </label>
    <Button type="button" class="ml-auto h-10 rounded-full" @click="show('form', null)">
      <Plus /> Нужно оплатить
    </Button>
  </div>

  <dl v-if="summary" class="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
    <div
      v-for="s in [
        { name: 'Пришло от клиентов', value: summary.income },
        { name: 'Ушло', value: summary.spent },
        { name: 'Разница', value: summary.income - summary.spent },
        { name: 'Ещё нужно заплатить', value: summary.waiting },
      ]" :key="s.name" class="rounded-2xl border bg-background p-3"
    >
      <dt class="text-xs text-muted-foreground">
        {{ s.name }}
      </dt>
      <dd class="text-lg font-bold tabular-nums" :class="s.value < 0 && 'text-destructive'">
        {{ money(s.value) }}
      </dd>
    </div>
  </dl>

  <div class="mb-3 flex gap-1 overflow-x-auto" role="group" aria-label="Состояние заявок">
    <button
      v-for="t in TABS" :key="t.id" type="button" class="h-10 shrink-0 rounded-full px-4 text-sm font-semibold"
      :class="tab === t.id ? 'bg-background shadow-sm' : 'text-muted-foreground'" :aria-pressed="tab === t.id" @click="tab = t.id"
    >
      {{ tabName(t) }}<template v-if="t.id !== 'paid' && count(t.id)">
        · {{ count(t.id) }}
      </template>
    </button>
  </div>

  <ul v-if="list.length" class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
    <li v-for="r in list" :key="r.id" class="flex min-w-0 flex-col gap-2 rounded-2xl border bg-background p-4 wrap-anywhere">
      <div class="flex items-start justify-between gap-3">
        <b class="min-w-0 text-sm">{{ r.supplier }}</b>
        <b class="shrink-0 tabular-nums">{{ money(r.amount) }}</b>
      </div>
      <p class="text-sm text-foreground/80">
        {{ [payCategory(r.category), r.purpose].filter(Boolean).join(': ') }}
      </p>
      <small class="text-xs text-muted-foreground">
        {{ [r.deal_number && `сделка №${r.deal_number}`, session.isHead && r.author, r.paid_on ? `оплачено ${fdate(r.paid_on)}` : `от ${fdate(dayOf(new Date(r.created_at)))}`].filter(Boolean).join(' · ') }}
      </small>
      <p v-if="r.reason" class="rounded-xl bg-warning/10 px-3 py-2 text-xs font-semibold text-warning">
        {{ r.reason }}
      </p>
      <div class="mt-auto flex flex-wrap gap-2 pt-1">
        <template v-if="session.isHead">
          <Button v-if="r.status === 'new' || r.status === 'rejected'" size="sm" class="h-10" :disabled="busy" @click="act(() => payApi.status(r.id, 'approved'), 'Согласовано')">
            Согласовать
          </Button>
          <Button v-if="r.status === 'approved'" size="sm" class="h-10" :disabled="busy" @click="show('pay', r)">
            Оплачено
          </Button>
          <Button v-if="r.status === 'new' || r.status === 'approved'" size="sm" variant="outline" class="h-10" :disabled="busy" @click="show('reject', r)">
            Отклонить
          </Button>
          <Button v-if="r.status === 'paid'" size="sm" variant="ghost" class="h-10" :disabled="busy" @click="undo(r)">
            Снять отметку
          </Button>
        </template>
        <Button v-if="r.file" size="sm" variant="outline" class="h-10" @click="show('file', r)">
          <Paperclip /> Счёт
        </Button>
        <Button v-if="canEdit(r)" size="sm" variant="ghost" class="h-10" @click="show('form', r)">
          Изменить
        </Button>
        <Button v-if="canEdit(r)" size="sm" variant="ghost" class="h-10 text-destructive hover:text-destructive" :disabled="busy" @click="remove(r)">
          Удалить
        </Button>
      </div>
    </li>
  </ul>
  <div v-else-if="loaded" class="grid place-items-center gap-2 py-16 text-center text-muted-foreground">
    <HandCoins class="size-10 opacity-40" />
    <p class="text-sm">
      {{ tab === 'paid' ? 'За этот месяц оплат нет' : 'Здесь пусто. Новый счёт добавьте кнопкой «Нужно оплатить»' }}
    </p>
  </div>
  <p v-if="session.isHead && list.length > 1" class="mt-3 text-sm font-semibold">
    Всего: {{ money(listSum) }}
  </p>

  <template v-if="tab === 'paid' && summary?.spent">
    <h2 class="mt-6 mb-2 text-sm font-bold">
      На что ушло
    </h2>
    <ul class="divide-y rounded-2xl border bg-background px-4 text-sm">
      <li v-for="c in summary.categories" :key="c.category" class="flex justify-between gap-3 py-2">
        <span>{{ payCategory(c.category) }}</span><b class="tabular-nums">{{ money(c.amount) }}</b>
      </li>
    </ul>
    <template v-if="summary.deals.length">
      <h2 class="mt-6 mb-2 text-sm font-bold">
        По сделкам, за всё время
      </h2>
      <ul class="divide-y rounded-2xl border bg-background px-4 text-sm">
        <li v-for="d in summary.deals" :key="d.id">
          <RouterLink :to="{ path: '/deals', query: { deal: d.id } }" class="block py-2">
            <span class="flex justify-between gap-3">
              <span class="min-w-0 truncate">№{{ d.number }} {{ d.title }}</span>
              <b class="shrink-0 tabular-nums" :class="d.income < d.spent && 'text-destructive'">{{ money(d.income - d.spent) }}</b>
            </span>
            <small class="text-xs text-muted-foreground">пришло {{ money(d.income) }}, ушло {{ money(d.spent) }}</small>
          </RouterLink>
        </li>
      </ul>
    </template>
  </template>

  <PayForm v-model:open="formOpen" :request="current" :suppliers="suppliers" @saved="load" />
  <PayFile v-model:open="fileOpen" :request="current" />

  <Dialog v-model:open="payOpen">
    <DialogContent class="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>Счёт оплачен?</DialogTitle>
        <DialogDescription>{{ current?.supplier }}, {{ money(current?.amount) }}. CRM деньги не переводит, только ставит отметку.</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="act(() => payApi.status(current!.id, 'paid', { paid_on: paidOn }), 'Отмечено: оплачено')">
        <Input v-model="paidOn" type="date" class="h-11" :max="today()" aria-label="Дата оплаты" required />
        <Button type="submit" class="h-11 w-full" :disabled="busy">
          Оплачено
        </Button>
      </form>
    </DialogContent>
  </Dialog>
  <Dialog v-model:open="rejectOpen">
    <DialogContent class="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>Отклонить заявку</DialogTitle>
        <DialogDescription>{{ current?.supplier }}, {{ money(current?.amount) }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="act(() => payApi.status(current!.id, 'rejected', { reason }), 'Заявка отклонена')">
        <Input v-model="reason" class="h-11" maxlength="300" placeholder="Почему (увидит менеджер)" aria-label="Причина" />
        <Button type="submit" variant="destructive" class="h-11 w-full" :disabled="busy">
          Отклонить
        </Button>
      </form>
    </DialogContent>
  </Dialog>
</template>

<route lang="yaml">
meta:
  title: Оплаты поставщикам
</route>

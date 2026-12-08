<script setup lang="ts">
import type { Deal, Stage } from '~/types/crm'
import type { Drill } from '~/utils/drill'
import { cn } from '@brillex/shared/lib/utils'
import { balance, money, n, plural, SOURCES, STAGES, subtotal, total } from '~/utils/crm'
import { notes } from '~/utils/drill'

/**
 * Сводка для руководителя: деньги за период, воронка, менеджеры, откуда приходят, почему теряем.
 * Деньги считаются по оплатам (что реально пришло), сделки — по дате создания.
 * Оплата приходит на сделку целиком, поэтому на товар и нанесение она делится в той же пропорции,
 * в какой они входят в сумму сделки (скидка сделки задевает обе части одинаково).
 * Каждое окошко и строка кликабельны: справа открывается список сделок или платежей за цифрой.
 */
const crm = useCrmStore()

const PERIODS = [
  { id: 'month', name: 'Этот месяц' },
  { id: 'prev', name: 'Прошлый месяц' },
  { id: '90', name: '90 дней' },
] as const
const period = ref<(typeof PERIODS)[number]['id']>('month')

const range = computed(() => {
  const now = new Date()
  if (period.value === 'month')
    return [new Date(now.getFullYear(), now.getMonth(), 1), now]
  if (period.value === 'prev')
    return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59)]
  return [new Date(Date.now() - 90 * 864e5), now]
})
function inRange(s: string | null | undefined) {
  if (!s)
    return false
  const d = new Date(s.length === 10 ? `${s}T12:00` : s)
  return d >= range.value[0]! && d <= range.value[1]!
}

const created = computed(() => crm.deals.filter(d => inRange(d.date_created)))
/** доля товара в сумме сделки; null — позиций нет, делить не на что */
function goodsShare(d: Deal) {
  const all = subtotal(d)
  return all ? (d.items ?? []).reduce((a, i) => a + n(i.quantity) * n(i.price), 0) / all : null
}
const payments = computed(() => crm.deals.flatMap((d) => {
  const share = goodsShare(d)
  return (d.payments ?? []).map(p => ({ ...p, manager: d.manager, share }))
}).filter(p => inRange(p.paid_on)))
const cash = computed(() => payments.value.reduce((a, p) => a + n(p.amount), 0))
const cashGoods = computed(() => Math.round(payments.value.reduce((a, p) => a + n(p.amount) * (p.share ?? 0), 0)))
const cashPrint = computed(() => Math.round(payments.value.reduce((a, p) => a + (p.share === null ? 0 : n(p.amount) * (1 - p.share)), 0)))
/** оплаты сделок без позиций — не понять, за что */
const cashUnknown = computed(() => cash.value - cashGoods.value - cashPrint.value)
const won = computed(() => created.value.filter(d => ['prod', 'ready', 'done'].includes(d.stage)))
const lost = computed(() => created.value.filter(d => d.stage === 'lost'))
const conversion = computed(() => (won.value.length + lost.value.length ? Math.round(won.value.length / (won.value.length + lost.value.length) * 100) : 0))
const debt = computed(() => crm.debtors.reduce((a, d) => a + balance(d), 0))

const funnel = computed(() => STAGES.map(s => ({ ...s, count: crm.deals.filter(d => d.stage === s.id).length, sum: crm.deals.filter(d => d.stage === s.id).reduce((a, d) => a + total(d), 0) })))
const funnelMax = computed(() => Math.max(1, ...funnel.value.map(f => f.count)))

const managers = computed(() => [...crm.managers.map(u => u.id), null].map(id => ({
  id,
  name: id ? crm.staffName(id) : 'Без менеджера',
  active: crm.deals.filter(d => d.manager === id && !['done', 'lost'].includes(d.stage)).length,
  created: created.value.filter(d => d.manager === id).length,
  won: won.value.filter(d => d.manager === id).length,
  cash: payments.value.filter(p => p.manager === id).reduce((a, p) => a + n(p.amount), 0),
})).filter(m => m.active || m.created || m.cash).sort((a, b) => b.cash - a.cash))

function count<T>(rows: T[], key: (r: T) => string) {
  const totals: Record<string, number> = {}
  for (const r of rows)
    totals[key(r)] = (totals[key(r)] ?? 0) + 1
  return Object.entries(totals).sort((a, b) => b[1] - a[1])
}
const sources = computed(() => count(created.value, d => SOURCES[d.source]))
/** окошко и строка, по которым можно нажать */
const tile = 'rounded-3xl border bg-background p-4 text-left transition hover:border-foreground/25'
const row = '-mx-2 rounded-xl px-2 py-1 text-left transition hover:bg-muted'
const reasons = computed(() => count(lost.value, d => d.lost_reason || 'Без причины'))

// ── расшифровка окошек ──
const drill = ref<Drill | null>(null)
const periodName = computed(() => PERIODS.find(p => p.id === period.value)!.name.toLowerCase())
const newest = (rows: Deal[]) => [...rows].sort((a, b) => b.date_created.localeCompare(a.date_created))
const open = (title: string, tabs: Drill['tabs'], description = periodName.value) => (drill.value = { title, description, tabs })

const showCash = () => open('Пришло денег', [{ name: 'Платежи', payments: [...payments.value].sort((a, b) => b.paid_on.localeCompare(a.paid_on)) }])
function showCreated() {
  return open('Новые сделки', [
    { name: 'Все', deals: newest(created.value), note: notes.stage },
    { name: 'В цех и дальше', deals: newest(won.value), note: notes.stage },
    { name: 'Отказы', deals: newest(lost.value), note: notes.lost },
  ])
}
function showConversion() {
  return open('Конверсия', [
    { name: 'Дошли до цеха', deals: newest(won.value), note: notes.stage },
    { name: 'Отказы', deals: newest(lost.value), note: notes.lost },
  ])
}
const showDebt = () => open('Должны сейчас', [{ name: 'Должники', deals: [...crm.debtors].sort((a, b) => balance(b) - balance(a)), note: notes.debt }], 'по всем готовым и закрытым заказам')
const showStage = (stage: Stage, name: string) => open(name, [{ name, deals: newest(crm.deals.filter(d => d.stage === stage)) }], 'сейчас на этой стадии')
function showManager(m: (typeof managers.value)[number]) {
  open(m.name, [
    { name: 'В работе', deals: newest(crm.deals.filter(d => d.manager === m.id && !['done', 'lost'].includes(d.stage))), note: notes.stage },
    { name: 'Новые', deals: newest(created.value.filter(d => d.manager === m.id)), note: notes.stage },
    { name: 'Платежи', payments: payments.value.filter(p => p.manager === m.id).sort((a, b) => b.paid_on.localeCompare(a.paid_on)) },
  ])
}
const showSource = (name: string) => open(`Откуда: ${name}`, [{ name, deals: newest(created.value.filter(d => SOURCES[d.source] === name)), note: notes.stage }])
const showReason = (name: string) => open(`Отказ: ${name}`, [{ name, deals: newest(lost.value.filter(d => (d.lost_reason || 'Без причины') === name)), note: notes.lost }])
</script>

<template>
  <div class="mb-4 inline-flex rounded-full bg-muted p-1">
    <button
      v-for="p in PERIODS" :key="p.id" type="button"
      :class="cn('h-8 rounded-full px-3 text-sm font-semibold sm:px-4', period === p.id ? 'bg-background shadow-sm' : 'text-muted-foreground')"
      @click="period = p.id"
    >
      {{ p.name }}
    </button>
  </div>

  <div class="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
    <button type="button" class="rounded-3xl bg-foreground p-4 text-left text-background transition hover:opacity-90" @click="showCash">
      <small class="text-xs text-background/60">Пришло денег</small>
      <p class="text-2xl font-black tabular-nums">
        {{ money(cash) }}
      </p>
      <small class="text-xs text-background/60">{{ payments.length }} {{ plural(payments.length, 'платёж', 'платежа', 'платежей') }}</small>
      <dl v-if="cash" class="mt-3 space-y-1 border-t border-background/15 pt-3 text-xs">
        <div class="flex justify-between gap-2">
          <dt class="text-background/60">
            Товар
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(cashGoods) }}
          </dd>
        </div>
        <div class="flex justify-between gap-2">
          <dt class="text-background/60">
            Нанесение
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(cashPrint) }}
          </dd>
        </div>
        <div v-if="cashUnknown > 0" class="flex justify-between gap-2" title="Оплаты по сделкам, где ещё нет позиций">
          <dt class="text-background/60">
            Без позиций
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(cashUnknown) }}
          </dd>
        </div>
      </dl>
    </button>
    <button type="button" :class="tile" @click="showCreated">
      <small class="text-xs text-muted-foreground">Новых сделок</small>
      <p class="text-2xl font-black tabular-nums">
        {{ created.length }}
      </p>
      <small class="text-xs text-muted-foreground">в цех и дальше: {{ won.length }}</small>
    </button>
    <button type="button" :class="tile" @click="showConversion">
      <small class="text-xs text-muted-foreground">Конверсия</small>
      <p class="text-2xl font-black tabular-nums">
        {{ conversion }}%
      </p>
      <small class="text-xs text-muted-foreground">отказов: {{ lost.length }}</small>
    </button>
    <button type="button" :class="tile" @click="showDebt">
      <small class="text-xs text-muted-foreground">Должны сейчас</small>
      <p class="text-2xl font-black text-primary tabular-nums">
        {{ money(debt) }}
      </p>
      <small class="text-xs text-muted-foreground">{{ crm.debtors.length }} заказов</small>
    </button>
  </div>

  <div class="grid gap-4 lg:grid-cols-2">
    <section class="rounded-3xl border bg-background p-4">
      <h2 class="mb-3 font-bold">
        Воронка сейчас
      </h2>
      <div class="space-y-2">
        <button v-for="f in funnel" :key="f.id" type="button" :class="row" class="flex w-full items-center gap-3 text-sm" @click="showStage(f.id, f.name)">
          <span class="w-28 shrink-0 truncate text-muted-foreground">{{ f.name }}</span>
          <div class="h-6 flex-1 overflow-hidden rounded-full bg-muted">
            <div :class="cn('h-full rounded-full', f.tone)" :style="{ width: `${f.count / funnelMax * 100}%` }" />
          </div>
          <b class="w-8 text-right tabular-nums">{{ f.count }}</b>
        </button>
      </div>
    </section>

    <section class="rounded-3xl border bg-background p-4">
      <h2 class="mb-3 font-bold">
        Менеджеры
      </h2>
      <table class="w-full text-sm">
        <thead class="text-left text-xs text-muted-foreground">
          <tr>
            <th class="pb-2 font-semibold">
              Кто
            </th>
            <th class="pb-2 text-right font-semibold">
              В работе
            </th>
            <th class="pb-2 text-right font-semibold">
              Новые
            </th>
            <th class="pb-2 text-right font-semibold">
              Деньги
            </th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr v-for="m in managers" :key="m.id ?? 'none'" class="cursor-pointer hover:bg-muted/60" tabindex="0" @click="showManager(m)" @keydown.enter="showManager(m)">
            <td class="py-2 font-semibold">
              {{ m.name }}
            </td>
            <td class="py-2 text-right tabular-nums">
              {{ m.active }}
            </td>
            <td class="py-2 text-right tabular-nums">
              {{ m.created }}<span class="text-muted-foreground"> / {{ m.won }}</span>
            </td>
            <td class="py-2 text-right font-semibold tabular-nums">
              {{ money(m.cash) }}
            </td>
          </tr>
          <tr v-if="!managers.length">
            <td colspan="4" class="py-4 text-center text-muted-foreground">
              За период пусто
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="rounded-3xl border bg-background p-4">
      <h2 class="mb-3 font-bold">
        Откуда приходят
      </h2>
      <ul class="space-y-1.5 text-sm">
        <li v-for="[name, c] in sources" :key="name">
          <button type="button" :class="row" class="flex w-full justify-between" @click="showSource(name)">
            <span>{{ name }}</span><b class="tabular-nums">{{ c }}</b>
          </button>
        </li>
        <li v-if="!sources.length" class="text-muted-foreground">
          За период сделок нет
        </li>
      </ul>
    </section>

    <section class="rounded-3xl border bg-background p-4">
      <h2 class="mb-3 font-bold">
        Почему отказываются
      </h2>
      <ul class="space-y-1.5 text-sm">
        <li v-for="[name, c] in reasons" :key="name">
          <button type="button" :class="row" class="flex w-full justify-between" @click="showReason(name)">
            <span>{{ name }}</span><b class="tabular-nums">{{ c }}</b>
          </button>
        </li>
        <li v-if="!reasons.length" class="text-muted-foreground">
          Отказов нет
        </li>
      </ul>
    </section>
  </div>

  <StatsDrill v-model="drill" />
</template>

<route lang="yaml">
meta:
  title: Сводка
  head: true
</route>

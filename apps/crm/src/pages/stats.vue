<script setup lang="ts">
import type { PeriodId } from '~/composables/useStats'
import type { Deal, Stage } from '~/types/crm'
import type { Drill } from '~/utils/drill'
import { cn } from '@brillex/shared/lib/utils'
import { SLEEP_DAYS, useStats } from '~/composables/useStats'
import { balance, fdate, money, num, plural, shortMoney, total } from '~/utils/crm'
import { notes } from '~/utils/drill'

/**
 * Сводка для руководителя: растём или падаем, сколько денег придёт и где теряем.
 * Расчёты — в useStats. Каждое окошко и строка кликабельны: справа открывается список сделок или платежей за цифрой.
 */
const crm = useCrmStore()
const s = useStats()
const { period, from, to } = s

const PERIODS: { id: PeriodId, name: string }[] = [
  { id: 'month', name: 'Этот месяц' },
  { id: 'prev', name: 'Прошлый месяц' },
  { id: '90', name: '90 дней' },
  { id: 'custom', name: 'Свои даты' },
]

/** окошко и строка, по которым можно нажать */
const tile = 'rounded-3xl border bg-background p-4 text-left transition hover:border-foreground/25'
const row = '-mx-2 rounded-xl px-2 py-1 text-left transition hover:bg-muted'
const card = 'rounded-3xl border bg-background p-4'
const deltaCls = (up: boolean | null, dark = false) => up === null ? (dark ? 'text-background/60' : 'text-muted-foreground') : up ? (dark ? 'text-emerald-400' : 'text-success') : (dark ? 'text-red-400' : 'text-destructive')
const one = (v: number) => v.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
/** длительность по-человечески: 16 мин, 3,5 ч, 1,3 дн */
const minutes = (m: number | null) => m === null ? '—' : m < 60 ? `${Math.round(m)} мин` : m < 1440 ? `${one(m / 60)} ч` : `${one(m / 1440)} дн`
const week = (d: Date) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })

// ── расшифровка окошек ──
const drill = ref<Drill | null>(null)
const periodName = computed(() => period.value === 'custom' ? `${fdate(from.value)} — ${fdate(to.value)}` : PERIODS.find(p => p.id === period.value)!.name.toLowerCase())
const newest = (rows: Deal[]) => [...rows].sort((a, b) => b.date_created.localeCompare(a.date_created))
const byBalance = (rows: Deal[]) => [...rows].sort((a, b) => balance(b) - balance(a))
const open = (title: string, tabs: Drill['tabs'], description = periodName.value) => (drill.value = { title, description, tabs })
const sum = (d: Deal) => `${notes.stage(d)} · ${money(total(d))}`

const showCash = () => open('Пришло денег', [{ name: 'Платежи', payments: [...s.payments.value].sort((a, b) => b.paid_on.localeCompare(a.paid_on)) }])
function showCreated() {
  open('Новые сделки', [
    { name: 'Все', deals: newest(s.created.value), note: notes.stage },
    { name: 'В цех и дальше', deals: newest(s.won.value), note: notes.stage },
    { name: 'Отказы', deals: newest(s.lost.value), note: notes.lost },
  ])
}
function showConversion() {
  open('Конверсия', [
    { name: 'Дошли до цеха', deals: newest(s.won.value), note: notes.stage },
    { name: 'Отказы', deals: newest(s.lost.value), note: notes.lost },
    { name: 'Ещё решается', deals: newest(s.undecided.value), note: notes.stage },
  ], `${periodName.value}: считаются только решённые сделки — дошли до цеха или отказ`)
}
const showDebt = () => open('Должны сейчас', s.debtBuckets.value.map(b => ({ name: b.name, deals: byBalance(b.deals), note: (d: Deal) => `Должны ${money(balance(d))} · ${s.debtAge(d)} ${plural(s.debtAge(d), 'день', 'дня', 'дней')}` })), 'по готовым и закрытым заказам; давность — с готовности заказа')
function showForecast() {
  open('Ждём денег', [
    { name: 'Цех и отгрузка', deals: byBalance(s.lateDeals.value), note: notes.debt },
    { name: 'Ещё до цеха', deals: byBalance(s.earlyDeals.value), note: d => `${notes.stage(d)} · осталось ${money(balance(d))}` },
  ], `остаток по активным сделкам; до цеха доходит ${Math.round(s.winRate.value * 100)}% сделок`)
}
const showStage = (stage: Stage, name: string) => open(name, [{ name, deals: newest(crm.clientDeals.filter(d => d.stage === stage)), note: sum }], 'сейчас на этой стадии')
function showManager(m: (typeof s.managers.value)[number]) {
  open(m.name, [
    { name: 'В работе', deals: newest(crm.clientDeals.filter(d => d.manager === m.id && !['done', 'lost'].includes(d.stage))), note: notes.stage },
    { name: 'Новые', deals: newest(s.created.value.filter(d => d.manager === m.id)), note: notes.stage },
    { name: 'Платежи', payments: s.payments.value.filter(p => p.manager === m.id).sort((a, b) => b.paid_on.localeCompare(a.paid_on)) },
  ])
}
const showDeals = (title: string, deals: Deal[], note: (d: Deal) => string | null = notes.stage, description?: string) => open(title, [{ name: title, deals: newest(deals), note }], description)
function showWeek(w: (typeof s.weeks.value)[number]) {
  return open(`Неделя с ${week(w.start)}`, [
    { name: 'Платежи', payments: [...w.payments].sort((a, b) => b.paid_on.localeCompare(a.paid_on)) },
    { name: 'Новые сделки', deals: newest(w.created), note: notes.stage },
  ], 'по неделям, с понедельника')
}
</script>

<template>
  <!-- период -->
  <div class="mb-4 flex flex-wrap items-center gap-2">
    <div class="inline-flex flex-wrap rounded-full bg-muted p-1">
      <button
        v-for="p in PERIODS" :key="p.id" type="button"
        :class="cn('h-8 rounded-full px-3 text-sm font-semibold sm:px-4', period === p.id ? 'bg-background shadow-sm' : 'text-muted-foreground')"
        @click="period = p.id"
      >
        {{ p.name }}
      </button>
    </div>
    <div v-if="period === 'custom'" class="flex items-center gap-1.5 text-sm">
      <Input v-model="from" type="date" :max="to" class="date-field h-9 w-auto bg-background" aria-label="С" />
      <span class="text-muted-foreground">—</span>
      <Input v-model="to" type="date" :min="from" class="date-field h-9 w-auto bg-background" aria-label="По" />
    </div>
  </div>

  <!-- главные цифры -->
  <div class="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-5">
    <button type="button" class="rounded-3xl bg-foreground p-4 text-left text-background transition hover:opacity-90" @click="showCash">
      <small class="text-xs text-background/60">Пришло денег</small>
      <p class="text-2xl font-black tabular-nums">
        {{ money(s.cash.value) }}
      </p>
      <small class="text-xs text-background/60">{{ s.payments.value.length }} {{ plural(s.payments.value.length, 'платёж', 'платежа', 'платежей') }}</small>
      <small v-if="s.deltas.value.cash" :class="cn('block text-xs font-semibold', deltaCls(s.deltas.value.cash.up, true))" :title="`Было ${money(s.prev.value.cash)} — ${s.prevHint.value}`">{{ s.deltas.value.cash.text }} <span class="font-normal text-background/50">{{ s.prevName.value }}</span></small>
      <dl v-if="s.cash.value" class="mt-3 space-y-1 border-t border-background/15 pt-3 text-xs">
        <div class="flex justify-between gap-2">
          <dt class="text-background/60">
            Товар
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(s.cashGoods.value) }}
          </dd>
        </div>
        <div class="flex justify-between gap-2">
          <dt class="text-background/60">
            Нанесение
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(s.cashPrint.value) }}
          </dd>
        </div>
        <div v-if="s.cashUnknown.value > 0" class="flex justify-between gap-2" title="Оплаты по сделкам, где ещё нет позиций">
          <dt class="text-background/60">
            Без позиций
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(s.cashUnknown.value) }}
          </dd>
        </div>
      </dl>
    </button>

    <button type="button" :class="tile" @click="showCreated">
      <small class="text-xs text-muted-foreground">Новых сделок</small>
      <p class="text-2xl font-black tabular-nums">
        {{ s.created.value.length }}
      </p>
      <small class="text-xs text-muted-foreground">в цех и дальше: {{ s.won.value.length }}</small>
      <small v-if="s.deltas.value.created" :class="cn('block text-xs font-semibold', deltaCls(s.deltas.value.created.up))" :title="`Было ${s.prev.value.created} — ${s.prevHint.value}`">{{ s.deltas.value.created.text }} <span class="font-normal text-muted-foreground">{{ s.prevName.value }}</span></small>
    </button>

    <button type="button" :class="tile" @click="showConversion">
      <small class="text-xs text-muted-foreground">Конверсия</small>
      <p class="text-2xl font-black tabular-nums">
        {{ s.conversion.value === null ? '—' : `${s.conversion.value}%` }}
      </p>
      <small class="text-xs text-muted-foreground">отказов: {{ s.lost.value.length }} · решается: {{ s.undecided.value.length }}</small>
      <small v-if="s.deltas.value.conversion" :class="cn('block text-xs font-semibold', deltaCls(s.deltas.value.conversion.up))" :title="`Было ${s.prev.value.conversion}% — ${s.prevHint.value}`">{{ s.deltas.value.conversion.text }} <span class="font-normal text-muted-foreground">{{ s.prevName.value }}</span></small>
      <small v-if="period !== '90' && s.conversion90.value !== null" class="block text-xs text-muted-foreground" title="За 90 дней цифра устойчивее: в начале месяца решённых сделок мало">за 90 дней: <b class="text-foreground">{{ s.conversion90.value }}%</b></small>
    </button>

    <button type="button" :class="tile" @click="showDebt">
      <small class="text-xs text-muted-foreground">Должны сейчас</small>
      <p class="text-2xl font-black text-primary tabular-nums">
        {{ money(s.debt.value) }}
      </p>
      <small class="text-xs text-muted-foreground">{{ crm.debtors.length }} заказов</small>
      <small v-if="s.debtOld.value" class="block text-xs font-semibold text-destructive">больше месяца: {{ money(s.debtOld.value) }}</small>
    </button>

    <button type="button" :class="tile" class="col-span-2 sm:col-span-1" @click="showForecast">
      <small class="text-xs text-muted-foreground">Ждём денег, примерно</small>
      <p class="text-2xl font-black tabular-nums">
        {{ money(s.forecast.value.total) }}
      </p>
      <dl class="mt-2 space-y-1 text-xs">
        <div class="flex justify-between gap-2">
          <dt class="text-muted-foreground">
            Цех и отгрузка
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(s.forecast.value.sure) }}
          </dd>
        </div>
        <div class="flex justify-between gap-2" :title="`В сделках до цеха ${money(s.forecast.value.early)}; до цеха доходит ${Math.round(s.winRate.value * 100)}% сделок`">
          <dt class="text-muted-foreground">
            До цеха, вероятно
          </dt>
          <dd class="font-semibold tabular-nums">
            {{ money(s.forecast.value.likely) }}
          </dd>
        </div>
      </dl>
    </button>
  </div>

  <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
    <!-- план месяца -->
    <MonthPlan v-if="period === 'month'" :fact="s.cash.value" :managers="s.managers.value" />

    <!-- по неделям -->
    <section :class="card">
      <h2 class="mb-3 flex items-baseline justify-between gap-2 font-bold">
        По неделям
        <small class="text-xs font-semibold text-muted-foreground">пришло денег · новых сделок</small>
      </h2>
      <div class="flex h-36 items-end gap-1">
        <button
          v-for="w in s.weeks.value" :key="w.start.getTime()" type="button"
          class="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
          :title="`Неделя с ${week(w.start)}: ${money(w.cash)}, новых сделок ${w.created.length}`"
          @click="showWeek(w)"
        >
          <small class="text-[10px] text-muted-foreground tabular-nums">{{ w.cash ? shortMoney(w.cash) : '' }}</small>
          <div class="w-full rounded-t-md bg-foreground/80 transition group-hover:bg-primary" :style="{ height: `${Math.max(2, w.cash / s.weeksMax.value * 100)}%` }" />
          <small class="text-[10px] font-semibold tabular-nums">{{ w.created.length }}</small>
        </button>
      </div>
      <div class="mt-1 flex justify-between text-[10px] text-muted-foreground">
        <span>{{ week(s.weeks.value[0]!.start) }}</span><span>эта неделя</span>
      </div>
    </section>

    <!-- воронка -->
    <section :class="card">
      <h2 class="mb-3 flex items-baseline justify-between gap-2 font-bold">
        Воронка сейчас
        <small class="text-xs font-semibold text-muted-foreground tabular-nums">в работе {{ money(s.funnelActive.value) }}</small>
      </h2>
      <div class="space-y-2">
        <button v-for="f in s.funnel.value" :key="f.id" type="button" :class="row" class="flex w-full items-center gap-3 text-sm" @click="showStage(f.id, f.name)">
          <span class="w-24 shrink-0 truncate text-muted-foreground sm:w-28">{{ f.name }}</span>
          <div class="h-6 flex-1 overflow-hidden rounded-full bg-muted">
            <div :class="cn('h-full rounded-full', f.tone)" :style="{ width: `${f.count / s.funnelMax.value * 100}%` }" />
          </div>
          <b class="w-6 text-right tabular-nums">{{ f.count }}</b>
          <span class="w-24 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{{ f.sum ? money(f.sum) : '—' }}</span>
        </button>
      </div>
    </section>

    <!-- менеджеры -->
    <section :class="card">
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
            <th class="pb-2 text-right font-semibold" title="Оплата — за менеджером, который её внёс; если вносил руководитель — за менеджером сделки">
              Деньги
            </th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr v-for="m in s.managers.value" :key="m.id ?? 'none'" class="cursor-pointer hover:bg-muted/60" tabindex="0" @click="showManager(m)" @keydown.enter="showManager(m)">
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
          <tr v-if="!s.managers.value.length">
            <td colspan="4" class="py-4 text-center text-muted-foreground">
              За период пусто
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <!-- средний чек и скидки -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Средний чек и скидки
      </h2>
      <div v-if="s.check.value.count" class="grid grid-cols-2 gap-3 text-sm">
        <button type="button" :class="row" @click="showDeals('Состоявшиеся заказы', s.priced.value, sum)">
          <small class="block text-xs text-muted-foreground">Средний чек</small>
          <b class="text-lg tabular-nums">{{ money(s.check.value.avg) }}</b>
          <small class="block text-xs text-muted-foreground">медиана {{ money(s.check.value.median) }} · {{ s.check.value.count }} заказов</small>
        </button>
        <button type="button" :class="row" @click="showDeals('Заказы со скидкой', s.check.value.discounted, d => `Скидка ${d.discount}% · ${money(total(d))}`)">
          <small class="block text-xs text-muted-foreground">Отдали на скидки</small>
          <b class="text-lg tabular-nums">{{ money(s.check.value.given) }}</b>
          <small class="block text-xs text-muted-foreground">{{ s.check.value.givenShare }}% от суммы · {{ s.check.value.discounted.length }} со скидкой</small>
        </button>
      </div>
      <p v-else class="text-sm text-muted-foreground">
        За период нет состоявшихся заказов с позициями
      </p>
    </section>

    <!-- маржа -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Маржа
      </h2>
      <p v-if="!s.hasCostField.value" class="text-sm text-muted-foreground">
        Чтобы считать прибыль, у позиций сделки нужна себестоимость. Поле добавит расширение crm-stats на сервере — после этого в позициях появится «Себестоимость, ₸/шт».
      </p>
      <template v-else>
        <div v-if="s.margin.value.pct !== null" class="grid grid-cols-2 gap-3 text-sm">
          <div>
            <small class="block text-xs text-muted-foreground">Продали на</small>
            <b class="tabular-nums">{{ money(s.margin.value.revenue) }}</b>
          </div>
          <div>
            <small class="block text-xs text-muted-foreground">Себестоимость</small>
            <b class="tabular-nums">{{ money(s.margin.value.cost) }}</b>
          </div>
          <div>
            <small class="block text-xs text-muted-foreground">Заработали</small>
            <b :class="cn('tabular-nums', s.margin.value.profit < 0 && 'text-destructive')">{{ money(s.margin.value.profit) }}</b>
            <small v-if="s.margin.value.delta" class="block text-xs" :class="deltaCls(s.margin.value.delta.up)" :title="s.prevHint.value">{{ s.margin.value.delta.text }} {{ s.prevName.value }}</small>
          </div>
          <div>
            <small class="block text-xs text-muted-foreground">Маржа</small>
            <b :class="cn('tabular-nums', s.margin.value.pct < 20 ? 'text-destructive' : 'text-success')">{{ s.margin.value.pct }}%</b>
          </div>
        </div>
        <div v-if="s.margin.value.losses.length" class="mt-3 border-t pt-3 text-sm">
          <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals('Продали дешевле себестоимости', [...new Set(s.margin.value.losses.map(l => l.deal))], sum, `просадка ${money(s.margin.value.loss)}`)">
            <span class="font-bold">Просадка</span>
            <b class="text-destructive tabular-nums">−{{ money(s.margin.value.loss) }}</b>
          </button>
          <p class="text-xs text-muted-foreground">
            Продали дешевле себестоимости. В «Заработали» это уже вычтено.
          </p>
          <ul class="mt-1 space-y-1">
            <li v-for="(l, k) in s.margin.value.losses.slice(0, 5)" :key="k">
              <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(`№${l.deal.number}`, [l.deal], sum)">
                <span class="truncate">{{ l.name }} <small class="text-muted-foreground">· {{ num(l.qty) }} шт · №{{ l.deal.number }}</small></span>
                <b class="shrink-0 text-destructive tabular-nums">−{{ money(l.loss) }}</b>
              </button>
            </li>
          </ul>
        </div>
        <p v-else-if="s.margin.value.pct !== null" class="mt-3 border-t pt-3 text-sm text-muted-foreground">
          Просадки нет: дешевле себестоимости ничего не продали.
        </p>
        <ul v-if="s.margin.value.deals.length" class="mt-3 space-y-1 border-t pt-3 text-sm">
          <li class="text-xs text-muted-foreground">
            Наименее выгодные
          </li>
          <li v-for="m in s.margin.value.deals.slice(0, 4)" :key="m.deal.id">
            <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(`№${m.deal.number}`, [m.deal], sum)">
              <span class="truncate">№{{ m.deal.number }} · {{ crm.clientName(m.deal.client) }}</span>
              <b :class="cn('tabular-nums', m.pct < 20 && 'text-destructive')">{{ m.pct }}%</b>
            </button>
          </li>
        </ul>
        <ul v-if="s.margin.value.products.length" class="mt-3 space-y-1 border-t pt-3 text-sm">
          <li class="text-xs text-muted-foreground">
            Больше всего прибыли — товары
          </li>
          <li v-for="p in s.margin.value.products.slice(0, 5)" :key="p.name">
            <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(p.name, p.deals, sum, `${num(p.qty)} шт · выручка ${money(p.revenue)} · прибыль ${money(p.profit)}`)">
              <span class="truncate">{{ p.name }} <small class="text-muted-foreground">· {{ num(p.qty) }} шт</small></span>
              <span class="shrink-0 tabular-nums"><b>{{ money(p.profit) }}</b> <small :class="cn(p.pct < 20 ? 'text-destructive' : 'text-muted-foreground')">{{ p.pct }}%</small></span>
            </button>
          </li>
        </ul>
        <ul v-if="s.margin.value.managers.length > 1" class="mt-3 space-y-1 border-t pt-3 text-sm">
          <li class="text-xs text-muted-foreground">
            Прибыль по менеджерам
          </li>
          <li v-for="m in s.margin.value.managers" :key="m.id ?? 'none'">
            <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(m.id ? crm.staffName(m.id) : 'Без менеджера', m.deals, sum, `выручка ${money(m.revenue)} · прибыль ${money(m.profit)}`)">
              <span class="truncate">{{ m.id ? crm.staffName(m.id) : 'Без менеджера' }}</span>
              <span class="shrink-0 tabular-nums"><b>{{ money(m.profit) }}</b> <small :class="cn(m.pct < 20 ? 'text-destructive' : 'text-muted-foreground')">{{ m.pct }}%</small></span>
            </button>
          </li>
        </ul>
        <p class="mt-3 text-xs text-muted-foreground">
          Себестоимость товаров со склада подставляется в сделку сама. Её задаёт админ склада: в карточке товара или загрузкой Excel.
        </p>
        <button v-if="s.margin.value.missing.length" type="button" :class="row" class="mt-2 text-xs text-muted-foreground" @click="showDeals('Без себестоимости', s.margin.value.missing, sum)">
          Без себестоимости: {{ s.margin.value.missing.length }} {{ plural(s.margin.value.missing.length, 'заказ', 'заказа', 'заказов') }} — в расчёт не вошли
        </button>
      </template>
    </section>

    <!-- где теряем -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        На какой стадии теряем
      </h2>
      <ul class="space-y-1.5 text-sm">
        <li v-for="l in s.lostStages.value" :key="l.stage">
          <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(l.name, l.deals, notes.lost)">
            <span>{{ l.name }}</span>
            <span class="tabular-nums"><b>{{ l.deals.length }}</b><small v-if="l.sum" class="ml-2 text-xs text-muted-foreground">{{ money(l.sum) }}</small></span>
          </button>
        </li>
        <li v-if="!s.lostStages.value.length" class="text-muted-foreground">
          Отказов нет
        </li>
      </ul>
      <h3 v-if="s.reasons.value.length" class="mt-4 mb-2 text-sm font-bold">
        Почему отказываются
      </h3>
      <ul class="space-y-1.5 text-sm">
        <li v-for="r in s.reasons.value" :key="r.name">
          <button type="button" :class="row" class="flex w-full justify-between" @click="showDeals(`Отказ: ${r.name}`, r.deals, notes.lost)">
            <span>{{ r.name }}</span><b class="tabular-nums">{{ r.deals.length }}</b>
          </button>
        </li>
      </ul>
    </section>

    <!-- откуда приходят -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Откуда приходят
      </h2>
      <table class="w-full text-sm">
        <thead class="text-left text-xs text-muted-foreground">
          <tr>
            <th class="pb-2 font-semibold">
              Сделки по источнику
            </th>
            <th class="pb-2 text-right font-semibold">
              Всего
            </th>
            <th class="pb-2 text-right font-semibold">
              До цеха
            </th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr v-for="src in s.sources.value" :key="src.name" class="cursor-pointer hover:bg-muted/60" @click="showDeals(`Откуда: ${src.name}`, src.deals)">
            <td class="py-1.5">
              {{ src.name }}
            </td>
            <td class="py-1.5 text-right font-semibold tabular-nums">
              {{ src.deals.length }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ src.won }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!s.sources.value.length" class="text-sm text-muted-foreground">
        За период сделок нет
      </p>

      <h3 class="mt-4 mb-2 text-sm font-bold">
        Реклама → деньги
        <small class="font-normal text-muted-foreground">по заявкам и меткам сайта</small>
      </h3>
      <table v-if="s.channels.value.length" class="w-full text-sm">
        <thead class="text-left text-xs text-muted-foreground">
          <tr>
            <th class="pb-2 font-semibold">
              Канал
            </th>
            <th class="pb-2 text-right font-semibold">
              Заявки
            </th>
            <th class="pb-2 text-right font-semibold">
              Сделки
            </th>
            <th class="pb-2 text-right font-semibold">
              Оплачено
            </th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr v-for="c in s.channels.value" :key="c.name" class="cursor-pointer hover:bg-muted/60" @click="showDeals(`Канал: ${c.name}`, c.deals, sum, 'сделки из заявок этого канала')">
            <td class="max-w-0 truncate py-1.5">
              {{ c.name }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ c.leads }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              {{ c.deals.length }}<span class="text-muted-foreground"> / {{ c.won }}</span>
            </td>
            <td class="py-1.5 text-right font-semibold tabular-nums">
              {{ c.paid ? money(c.paid) : '—' }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="text-sm text-muted-foreground">
        За период заявок нет
      </p>
    </section>

    <!-- нанесения -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Нанесения
      </h2>
      <ul class="space-y-1.5 text-sm">
        <li v-for="t in s.techniques.value" :key="t.name">
          <button type="button" :class="row" class="flex w-full justify-between gap-2" @click="showDeals(t.name, t.deals, sum)">
            <span class="truncate">{{ t.name }}</span>
            <span class="shrink-0 tabular-nums"><small class="mr-2 text-xs text-muted-foreground">{{ t.units.toLocaleString('ru-RU') }} шт</small><b>{{ money(t.sum) }}</b></span>
          </button>
        </li>
        <li v-if="!s.techniques.value.length" class="text-muted-foreground">
          За период нанесений нет
        </li>
      </ul>
    </section>

    <!-- сроки и цех -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Сроки и цех
      </h2>
      <div class="grid grid-cols-3 gap-3 text-sm">
        <button type="button" :class="row" @click="showDeals('Цех закончил', s.produced.value)">
          <small class="block text-xs text-muted-foreground">Сделано</small>
          <b class="text-lg tabular-nums">{{ s.production.value.count }}</b>
        </button>
        <button type="button" :class="row" @click="showDeals('Сданы позже срока', s.production.value.late, d => `Срок ${fdate(d.deadline)} · готово ${fdate(d.pr_finished_at)}`)">
          <small class="block text-xs text-muted-foreground">Вовремя</small>
          <b :class="cn('text-lg tabular-nums', (s.production.value.onTime ?? 100) < 80 && 'text-destructive')">{{ s.production.value.onTime === null ? '—' : `${s.production.value.onTime}%` }}</b>
          <small v-if="s.production.value.withDeadline" class="block text-xs text-muted-foreground">из {{ s.production.value.withDeadline }} со сроком</small>
        </button>
        <div class="px-0 py-1">
          <small class="block text-xs text-muted-foreground">В цеху в среднем</small>
          <b class="text-lg tabular-nums">{{ s.production.value.avgDays === null ? '—' : minutes(s.production.value.avgDays * 1440) }}</b>
        </div>
      </div>
      <button v-if="s.production.value.overdueNow.length" type="button" :class="row" class="mt-2 text-sm font-semibold text-destructive" @click="showDeals('В цеху после срока', s.production.value.overdueNow, d => `Срок был ${fdate(d.deadline)}`, 'сейчас')">
        Сейчас в цеху после срока: {{ s.production.value.overdueNow.length }}
      </button>
    </section>

    <!-- скорость ответа -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Скорость ответа
        <small class="font-normal text-muted-foreground">от заявки до сделки</small>
      </h2>
      <div class="grid grid-cols-2 gap-3 text-sm">
        <div>
          <small class="block text-xs text-muted-foreground">Обычно берут за</small>
          <b class="text-lg tabular-nums">{{ minutes(s.response.value.median) }}</b>
          <small class="block text-xs text-muted-foreground">по {{ s.response.value.count }} заявкам</small>
        </div>
        <RouterLink to="/inbox" :class="row">
          <small class="block text-xs text-muted-foreground">Ждут сейчас</small>
          <b :class="cn('text-lg tabular-nums', s.response.value.waiting.length && 'text-destructive')">{{ s.response.value.waiting.length }}</b>
          <small v-if="s.response.value.waiting.length" class="block text-xs text-muted-foreground">самая старая — {{ minutes(s.response.value.oldestWait) }}</small>
        </RouterLink>
      </div>
      <ul v-if="s.response.value.byManager.length" class="mt-3 space-y-1 border-t pt-3 text-sm">
        <li v-for="m in s.response.value.byManager" :key="m.id ?? 'none'" class="flex justify-between">
          <span>{{ m.name }}</span><span class="tabular-nums"><b>{{ minutes(m.median) }}</b><small class="ml-2 text-xs text-muted-foreground">{{ m.count }} заяв.</small></span>
        </li>
      </ul>
    </section>

    <!-- дисциплина -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Дисциплина менеджеров
        <small class="font-normal text-muted-foreground">сейчас</small>
      </h2>
      <table v-if="s.discipline.value.length" class="w-full text-sm">
        <thead class="text-left text-xs text-muted-foreground">
          <tr>
            <th class="pb-2 font-semibold">
              Кто
            </th>
            <th class="pb-2 text-right font-semibold" title="Не трогали неделю и больше">
              Застряли
            </th>
            <th class="pb-2 text-right font-semibold">
              Задачи просрочены
            </th>
            <th class="pb-2 text-right font-semibold">
              Срок прошёл
            </th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr v-for="m in s.discipline.value" :key="m.id ?? 'none'">
            <td class="py-1.5 font-semibold">
              {{ m.name }}
            </td>
            <td class="py-1.5 text-right tabular-nums">
              <button v-if="m.stale.length" type="button" class="font-semibold text-warning hover:underline" @click="showDeals(`${m.name}: застряли`, m.stale, d => `${notes.stage(d)} · не трогали с ${fdate(d.date_updated ?? d.date_created)}`, 'активные сделки, которые не меняли неделю и больше')">
                {{ m.stale.length }}
              </button>
              <span v-else class="text-muted-foreground">0</span>
            </td>
            <td class="py-1.5 text-right tabular-nums">
              <button v-if="m.tasks" type="button" class="font-semibold text-destructive hover:underline" @click="showDeals(`${m.name}: просроченные задачи`, m.taskDeals, notes.stage, 'сделки с просроченными задачами')">
                {{ m.tasks }}
              </button>
              <span v-else class="text-muted-foreground">0</span>
            </td>
            <td class="py-1.5 text-right tabular-nums">
              <button v-if="m.late.length" type="button" class="font-semibold text-destructive hover:underline" @click="showDeals(`${m.name}: срок прошёл`, m.late, d => `${notes.stage(d)} · срок был ${fdate(d.deadline)}`)">
                {{ m.late.length }}
              </button>
              <span v-else class="text-muted-foreground">0</span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="text-sm text-muted-foreground">
        Всё в порядке: застрявших сделок и просроченных задач нет
      </p>
    </section>

    <!-- вознаграждения постоянным клиентам: за всё время, от периода не зависит -->
    <LoyaltyBlock @open="(name, deals) => showDeals(name, deals, sum, 'закрытые сделки клиента')" />

    <!-- спящие клиенты -->
    <section :class="card">
      <h2 class="mb-3 font-bold">
        Спящие клиенты
        <small class="font-normal text-muted-foreground">не заказывали {{ SLEEP_DAYS }}+ дней</small>
      </h2>
      <ul class="space-y-1.5 text-sm">
        <li v-for="c in s.sleeping.value.slice(0, 8)" :key="c.client">
          <button type="button" :class="row" class="flex w-full items-center justify-between gap-2" @click="showDeals(c.name, c.deals, sum, 'заказы клиента')">
            <span class="min-w-0 truncate">
              {{ c.name }}
              <small v-if="c.seasonal" class="ml-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">заказывал в этом месяце</small>
            </span>
            <span class="shrink-0 text-xs text-muted-foreground tabular-nums">{{ Math.round(c.idle / 30) }} мес · {{ money(c.spent) }}</span>
          </button>
        </li>
        <li v-if="!s.sleeping.value.length" class="text-muted-foreground">
          Таких пока нет — появятся, когда у клиентов пройдёт {{ SLEEP_DAYS }} дней с последнего заказа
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

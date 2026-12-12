<script setup lang="ts">
import type { CrmSettings, Deal, Loyalty, LoyaltyReward } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Check, Gift, Plus, Trash2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { fdate, money, n, total } from '~/utils/crm'

/**
 * Вознаграждения постоянным клиентам за календарный год (по Алматы): сколько каждый купил с 1 января (сделки,
 * закрытые в этом году), до какого уровня дошёл и что ему положено. 1 января всё начинается заново. Уровни задаёт руководитель; «Выдали» записывает вознаграждение, чтобы не дать дважды.
 * Когда сделка закрывается и клиент переходит уровень, сервер (crm-stats) присылает уведомление.
 */
const emit = defineEmits<{ open: [name: string, deals: Deal[]] }>()
const crm = useCrmStore()
const { confirm } = useConfirm()

const loyalty = ref<Loyalty>({ levels: [], onlyDiscount: true })
const rewards = ref<LoyaltyReward[]>([])
/** null — грузим; false — в базе ещё нет места (расширение crm-stats не обновлено) */
const ready = ref<boolean | null>(null)

async function load() {
  try {
    const [settings, given] = await Promise.all([
      api<CrmSettings>('/items/crm_settings', { query: { fields: 'loyalty' } }),
      api<LoyaltyReward[]>('/items/crm_loyalty_rewards', { query: { fields: 'id,client,level,reward,note,given_at,given_by,year', limit: -1, sort: '-given_at' } }),
    ])
    loyalty.value = { levels: settings?.loyalty?.levels ?? [], onlyDiscount: settings?.loyalty?.onlyDiscount ?? true }
    rewards.value = given
    ready.value = true
  }
  catch {
    ready.value = false
  }
}
onMounted(load)

const levels = computed(() => [...loyalty.value.levels].filter(l => n(l.amount) > 0).sort((a, b) => n(a.amount) - n(b.amount)))

interface Row {
  id: number
  name: string
  discount: number
  spent: number
  deals: Deal[]
  /** уровни, до которых дошёл, но вознаграждение ещё не выдано */
  due: { amount: number, reward: string }[]
  given: LoyaltyReward[]
  next: { amount: number, reward: string } | null
}

/** Календарный год по Алматы (UTC+5) — как на сервере. */
const almatyYear = (date: string | number | Date) => new Date(new Date(date).getTime() + 5 * 3600 * 1000).getUTCFullYear()
const year = almatyYear(Date.now())
/** Сделка закрыта в этом году: дата закрытия, у старых — последнее изменение. */
const closedThisYear = (d: Deal) => almatyYear(d.done_at ?? d.date_updated ?? d.date_created ?? Date.now()) === year

const rows = computed<Row[]>(() => {
  const done = new Map<number, Deal[]>()
  for (const d of crm.deals) {
    if (d.stage === 'done' && d.client && closedThisYear(d))
      done.set(d.client, [...(done.get(d.client) ?? []), d])
  }
  const list: Row[] = []
  for (const c of crm.clients) {
    const discount = n(c.discount_percent)
    if (loyalty.value.onlyDiscount && !(discount > 0))
      continue
    const deals = done.get(c.id) ?? []
    const spent = deals.reduce((a, d) => a + total(d), 0)
    if (!spent && loyalty.value.onlyDiscount === false)
      continue
    const given = rewards.value.filter(r => r.client === c.id && (r.year ?? almatyYear(r.given_at ?? Date.now())) === year)
    const givenLevels = new Set(given.map(r => n(r.level)))
    list.push({
      id: c.id,
      name: c.company_name || c.contact_name || `Клиент #${c.id}`,
      discount,
      spent,
      deals,
      due: levels.value.filter(l => n(l.amount) <= spent && !givenLevels.has(n(l.amount))).map(l => ({ amount: n(l.amount), reward: l.reward })),
      given,
      next: levels.value.find(l => n(l.amount) > spent) ?? null,
    })
  }
  // сначала те, кому уже положено, потом — кто ближе к следующему уровню
  return list.sort((a, b) => b.due.length - a.due.length || b.spent - a.spent)
})
const dueCount = computed(() => rows.value.filter(r => r.due.length).length)

/** доля пути от прошлого уровня к следующему */
function progress(r: Row) {
  if (!r.next)
    return 100
  const prev = [...levels.value].reverse().find(l => n(l.amount) <= r.spent)
  const from = prev ? n(prev.amount) : 0
  return Math.max(0, Math.min(100, Math.round((r.spent - from) / (n(r.next.amount) - from) * 100)))
}

const showAll = ref(false)
const visible = computed(() => (showAll.value ? rows.value : rows.value.slice(0, 10)))

async function give(r: Row, level: { amount: number, reward: string }) {
  const ok = await confirm({
    title: `Выдали вознаграждение ${r.name}?`,
    description: `Уровень ${money(level.amount)}${level.reward ? ` — ${level.reward}` : ''}. Отметка нужна, чтобы не выдать дважды.`,
    action: 'Выдали',
  })
  if (!ok)
    return
  try {
    const row = await api<LoyaltyReward>('/items/crm_loyalty_rewards', { method: 'POST', body: { client: r.id, level: level.amount, reward: level.reward || null, year } })
    rewards.value = [row, ...rewards.value]
    toast.success('Отмечено: вознаграждение выдано')
  }
  catch (e) {
    toast.error((e as Error).message || 'Не удалось отметить')
  }
}

// ── правка уровней ──
const editing = ref(false)
const draft = reactive<{ levels: { amount: string, reward: string }[], onlyDiscount: boolean }>({ levels: [], onlyDiscount: true })
function startEdit() {
  draft.levels = levels.value.length
    ? levels.value.map(l => ({ amount: String(l.amount), reward: l.reward }))
    : [{ amount: '', reward: '' }]
  draft.onlyDiscount = loyalty.value.onlyDiscount
  editing.value = true
}
const parse = (s: string) => Math.max(0, Math.round(Number(s.replace(/\s/g, '').replace(',', '.')) || 0))
const saving = ref(false)
async function save() {
  const next: Loyalty = {
    levels: draft.levels.map(l => ({ amount: parse(l.amount), reward: l.reward.trim() })).filter(l => l.amount > 0).sort((a, b) => a.amount - b.amount),
    onlyDiscount: draft.onlyDiscount,
  }
  saving.value = true
  try {
    const s = await api<CrmSettings>('/items/crm_settings', { method: 'PATCH', body: { loyalty: next }, query: { fields: 'loyalty' } })
    loyalty.value = { levels: s?.loyalty?.levels ?? next.levels, onlyDiscount: s?.loyalty?.onlyDiscount ?? next.onlyDiscount }
    editing.value = false
    toast.success('Уровни сохранены')
  }
  catch {
    toast.error('Не удалось сохранить уровни')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="rounded-3xl border bg-background p-4">
    <div class="mb-3 flex items-baseline justify-between gap-2">
      <h2 class="flex items-center gap-2 font-bold">
        <Gift class="size-5" /> Вознаграждения постоянным клиентам · {{ year }}
        <span v-if="dueCount" class="rounded-full bg-destructive px-2 text-xs text-white">{{ dueCount }}</span>
      </h2>
      <button v-if="ready && !editing" type="button" class="shrink-0 text-xs font-semibold text-muted-foreground hover:text-foreground" @click="startEdit">
        {{ levels.length ? 'Уровни' : 'Задать уровни' }}
      </button>
    </div>

    <p v-if="ready === false" class="text-sm text-muted-foreground">
      Уровни и выданные вознаграждения хранятся в базе, а места для них там ещё нет — его добавит расширение crm-stats на сервере.
    </p>

    <!-- правка уровней -->
    <form v-else-if="editing" class="space-y-2" @submit.prevent="save">
      <p class="text-xs text-muted-foreground">
        Сумма — сколько клиент купил в {{ year }} году (сделки, закрытые с 1 января). Набрал сумму уровня за год — положено вознаграждение. 1 января счёт начинается заново.
      </p>
      <div v-for="(l, i) in draft.levels" :key="i" class="flex items-center gap-2">
        <Input v-model="l.amount" inputmode="numeric" placeholder="Сумма, ₸" class="h-9 w-32 shrink-0 tabular-nums" />
        <Input v-model="l.reward" placeholder="Вознаграждение: подарок, скидка 5% на след. заказ…" class="h-9 min-w-0 flex-1" maxlength="200" />
        <Button type="button" variant="ghost" size="icon" class="size-9 shrink-0" title="Убрать уровень" @click="draft.levels.splice(i, 1)">
          <Trash2 />
        </Button>
      </div>
      <Button type="button" variant="outline" size="sm" @click="draft.levels.push({ amount: '', reward: '' })">
        <Plus /> Уровень
      </Button>
      <label class="flex items-center gap-2 pt-1 text-sm">
        <input v-model="draft.onlyDiscount" type="checkbox" class="size-4 accent-foreground">
        Только клиенты с персональной скидкой
      </label>
      <div class="flex justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" size="sm" @click="editing = false">
          Отмена
        </Button>
        <Button type="submit" size="sm" :disabled="saving">
          Сохранить
        </Button>
      </div>
    </form>

    <p v-else-if="ready && !levels.length" class="text-sm text-muted-foreground">
      Задайте уровни — например, «1 000 000 ₸ → подарок». Здесь появится, сколько купил каждый постоянный клиент и кому положено вознаграждение, а когда клиент дойдёт до уровня — придёт уведомление.
    </p>

    <template v-else-if="ready">
      <ul class="space-y-3 text-sm">
        <li v-for="r in visible" :key="r.id" :class="cn('rounded-2xl p-2.5', r.due.length ? 'bg-warning/10' : '-mx-0')">
          <button type="button" class="flex w-full items-baseline justify-between gap-2 text-left" @click="emit('open', r.name, r.deals)">
            <span class="min-w-0 truncate font-semibold">
              {{ r.name }}
              <small v-if="r.discount" class="ml-1 font-normal text-muted-foreground">скидка {{ r.discount }}%</small>
            </span>
            <span class="shrink-0 tabular-nums">{{ money(r.spent) }}</span>
          </button>
          <div class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
            <div :class="cn('h-full rounded-full transition-all', r.next ? 'bg-primary' : 'bg-success')" :style="{ width: `${progress(r)}%` }" />
          </div>
          <p class="mt-1 text-xs text-muted-foreground">
            <template v-if="r.next">
              До {{ money(r.next.amount) }} осталось {{ money(r.next.amount - r.spent) }}{{ r.next.reward ? ` → ${r.next.reward}` : '' }}
            </template>
            <template v-else>
              Все уровни пройдены
            </template>
          </p>
          <div v-for="l in r.due" :key="l.amount" class="mt-2 flex flex-wrap items-center gap-2">
            <span class="min-w-0 flex-1 text-xs font-semibold text-warning">
              Положено за {{ money(l.amount) }}{{ l.reward ? `: ${l.reward}` : '' }}
            </span>
            <Button type="button" size="sm" class="h-8" @click="give(r, l)">
              <Check /> Выдали
            </Button>
          </div>
          <p v-for="g in r.given" :key="g.id" class="mt-1 flex items-center gap-1 text-xs text-success">
            <Check class="size-3.5" /> {{ money(n(g.level)) }}{{ g.reward ? ` — ${g.reward}` : '' }} · выдано {{ fdate(g.given_at) }}
          </p>
        </li>
        <li v-if="!rows.length" class="text-muted-foreground">
          {{ loyalty.onlyDiscount ? 'Нет клиентов с персональной скидкой' : 'Закрытых сделок пока нет' }}
        </li>
      </ul>
      <button v-if="rows.length > 10" type="button" class="mt-3 text-xs font-semibold text-muted-foreground hover:text-foreground" @click="showAll = !showAll">
        {{ showAll ? 'Свернуть' : `Показать всех (${rows.length})` }}
      </button>
    </template>
  </section>
</template>

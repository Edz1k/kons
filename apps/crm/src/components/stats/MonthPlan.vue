<script setup lang="ts">
import type { CrmSettings, MonthPlan } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { money, n } from '~/utils/crm'

/**
 * План месяца: цель по выручке (по оплатам) и шкала прогресса — общая и по менеджерам.
 * План хранится в базе (crm_settings.month_plans, расширение crm-stats), поэтому один на всех руководителей.
 * Пока расширение не поставлено, блок подсказывает, чего не хватает.
 */
const props = defineProps<{
  /** пришло денег за этот месяц */
  fact: number
  managers: { id: string | null, name: string, cash: number }[]
}>()

const crm = useCrmStore()
const key = (() => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
})()
const monthName = new Date().toLocaleDateString('ru-RU', { month: 'long' })

const settings = ref<CrmSettings | null>(null)
/** null — ещё грузим; false — в базе нет настроек (расширение не поставлено) */
const ready = ref<boolean | null>(null)
onMounted(async () => {
  try {
    settings.value = await api<CrmSettings>('/items/crm_settings', { query: { fields: 'month_plans' } })
    ready.value = true
  }
  catch {
    ready.value = false
  }
})
const plan = computed<MonthPlan | null>(() => settings.value?.month_plans?.[key] ?? null)

// темп: сколько выйдет к концу месяца, если продолжать так же
const now = new Date()
const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
const pace = computed(() => Math.round(props.fact / Math.max(1, now.getDate() - 1 + now.getHours() / 24) * daysInMonth))
const pct = (v: number, goal: number) => (goal ? Math.min(100, Math.round(v / goal * 100)) : 0)

// ── правка плана ──
const editing = ref(false)
const draft = reactive<{ total: string, managers: Record<string, string> }>({ total: '', managers: {} })
function startEdit() {
  draft.total = plan.value?.total ? String(plan.value.total) : ''
  draft.managers = Object.fromEntries(crm.managers.map(u => [u.id, plan.value?.managers?.[u.id] ? String(plan.value.managers[u.id]) : '']))
  editing.value = true
}
const parse = (s: string) => Math.max(0, Math.round(Number(s.replace(/\s/g, '').replace(',', '.')) || 0))
const saving = ref(false)
async function save() {
  const next: MonthPlan = {
    total: parse(draft.total),
    managers: Object.fromEntries(Object.entries(draft.managers).map(([id, v]) => [id, parse(v)]).filter(([, v]) => v)),
  }
  // общий план по умолчанию — сумма планов менеджеров
  if (!next.total)
    next.total = Object.values(next.managers).reduce((a, v) => a + v, 0)
  saving.value = true
  try {
    const month_plans = { ...settings.value?.month_plans, [key]: next }
    settings.value = await api<CrmSettings>('/items/crm_settings', { method: 'PATCH', body: { month_plans }, query: { fields: 'month_plans' } })
    editing.value = false
    toast.success('План сохранён')
  }
  catch {
    toast.error('Не удалось сохранить план')
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="rounded-3xl border bg-background p-4">
    <div class="mb-3 flex items-baseline justify-between gap-2">
      <h2 class="font-bold">
        План на {{ monthName }}
      </h2>
      <button v-if="ready && !editing" type="button" class="text-xs font-semibold text-muted-foreground hover:text-foreground" @click="startEdit">
        {{ plan ? 'Изменить' : 'Задать план' }}
      </button>
    </div>

    <p v-if="ready === false" class="text-sm text-muted-foreground">
      План хранится в базе, а места для него там ещё нет — его добавит расширение crm-stats на сервере.
    </p>

    <!-- правка -->
    <form v-else-if="editing" class="space-y-2" @submit.prevent="save">
      <label class="flex items-center gap-3 text-sm">
        <span class="w-32 shrink-0 font-semibold">Всего, ₸</span>
        <Input v-model="draft.total" inputmode="numeric" placeholder="сумма планов менеджеров" class="h-9 tabular-nums" />
      </label>
      <label v-for="u in crm.managers" :key="u.id" class="flex items-center gap-3 text-sm">
        <span class="w-32 shrink-0 truncate text-muted-foreground">{{ crm.staffName(u.id) }}</span>
        <Input v-model="draft.managers[u.id]" inputmode="numeric" placeholder="0" class="h-9 tabular-nums" />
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

    <template v-else-if="plan">
      <div class="flex items-baseline justify-between gap-2 text-sm">
        <b class="text-xl font-black tabular-nums">{{ money(fact) }}</b>
        <span class="text-muted-foreground tabular-nums">из {{ money(plan.total) }} · {{ pct(fact, plan.total) }}%</span>
      </div>
      <div class="mt-2 h-3 overflow-hidden rounded-full bg-muted">
        <div class="h-full rounded-full bg-primary transition-all" :style="{ width: `${pct(fact, plan.total)}%` }" />
      </div>
      <p class="mt-1.5 text-xs text-muted-foreground">
        В таком темпе к концу месяца: <b :class="cn('tabular-nums', pace >= plan.total ? 'text-success' : 'text-destructive')">{{ money(pace) }}</b>
      </p>
      <ul v-if="Object.keys(plan.managers).length" class="mt-3 space-y-2 border-t pt-3 text-sm">
        <li v-for="(goal, id) in plan.managers" :key="id">
          <div class="flex justify-between gap-2">
            <span class="truncate">{{ crm.staffName(String(id)) }}</span>
            <span class="text-muted-foreground tabular-nums">{{ money(managers.find(m => m.id === id)?.cash ?? 0) }} / {{ money(n(goal)) }}</span>
          </div>
          <div class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
            <div class="h-full rounded-full bg-foreground/70" :style="{ width: `${pct(managers.find(m => m.id === id)?.cash ?? 0, n(goal))}%` }" />
          </div>
        </li>
      </ul>
    </template>

    <p v-else-if="ready" class="text-sm text-muted-foreground">
      Плана на этот месяц нет. Задайте цель — здесь появится шкала и прогноз по темпу.
    </p>
  </section>
</template>

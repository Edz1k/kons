<script setup lang="ts">
import type { Deal } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { AlarmClock, CalendarDays, Factory, Lock, Package, Plus } from '@lucide/vue'
import { balance, fdate, isLate, MOCKUPS, money, PR_STATES, taskLate, taskWhen, total, warehouseState } from '~/utils/crm'

/**
 * Карточка сделки в списках и на доске. Нажатие открывает DealSheet.
 * Чужая сделка (менеджеру) — только сумма и чей это клиент (его менеджер): не открывается, клиента не видно.
 * В производстве видно, выдал ли склад товар; в отгрузке — только если ещё не выдал.
 * Под клиентом — «Задача»: поставить напоминание, не открывая сделку, и ближайшая невыполненная задача.
 */
const props = defineProps<{ deal: Deal, showManager?: boolean }>()

const route = useRoute()
const crm = useCrmStore()
const debt = computed(() => (props.deal.items?.length ? balance(props.deal) : 0))
const locked = computed(() => !crm.canOpen(props.deal))
const session = useSessionStore()
const task = computed(() => crm.nextTask.get(props.deal.id) ?? null)
const taskOpen = ref(false)
const warehouse = computed(() => {
  const { stage, no_print, warehouse_request } = props.deal
  if (stage === 'ready')
    return warehouse_request?.status === 'new' ? warehouseState(props.deal) : null
  if (stage !== 'prod')
    return null
  // заявка складу создаётся сама, только если позиции сделки привязаны к товарам склада
  return warehouseState(props.deal) ?? (no_print ? null : { name: 'Нет заявки складу', cls: 'bg-muted text-muted-foreground' })
})
/** Своя сделка или свой клиент — карточка бежевая, чтобы найти взглядом, а не по имени. */
const mine = computed(() => {
  const me = session.me?.id
  return Boolean(me && !session.isProd && (props.deal.manager === me || crm.clientById.get(props.deal.client ?? -1)?.manager === me))
})
</script>

<template>
  <div v-if="locked" class="flex cursor-default items-center gap-2 rounded-2xl border border-dashed bg-background/60 p-3 text-muted-foreground" title="Сделка другого менеджера">
    <Lock class="size-3.5 shrink-0" />
    <b class="text-sm text-foreground tabular-nums">{{ money(total(deal)) }}</b>
    <span class="ml-auto truncate text-xs">{{ deal.manager ? `клиент ${crm.staffName(deal.manager)}` : 'без менеджера' }}</span>
  </div>
  <RouterLink
    v-else
    :to="{ path: route.path, query: { ...route.query, deal: deal.id } }"
    :class="cn('block rounded-2xl border bg-background p-3 transition hover:border-foreground/25 active:scale-[0.99]', mine && 'border-[#efe4d2] border-l-4 border-l-[#d8bf96] bg-[#fbf7f0] pl-2.5 hover:border-[#d8bf96]')"
  >
    <div class="flex items-center gap-2 text-xs text-muted-foreground">
      <span class="font-semibold">№{{ deal.number }}</span>
      <span v-if="deal.deadline" :class="cn('ml-auto flex items-center gap-1', isLate(deal) && 'font-semibold text-destructive')">
        <CalendarDays class="size-3" />{{ fdate(deal.deadline) }}
      </span>
    </div>
    <b class="mt-1 line-clamp-2 block text-sm leading-snug">{{ deal.title || 'Без названия' }}</b>
    <small class="block truncate text-xs text-muted-foreground">{{ crm.clientName(deal.client) }}<template v-if="showManager"> · {{ crm.staffName(deal.manager) }}</template></small>
    <!-- кнопка внутри ссылки: не даём ей открыть сделку -->
    <div v-if="!session.isProd" class="mt-1.5 flex min-w-0 items-center gap-1.5">
      <button
        type="button" class="inline-flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold hover:border-foreground/30"
        @click.prevent.stop="taskOpen = true"
      >
        <Plus class="size-3" /> Задача
      </button>
      <span
        v-if="task" :title="task.text"
        :class="cn('flex min-w-0 items-center gap-1 truncate text-[11px]', 'font-semibold', taskLate(task) ? 'rounded-full bg-destructive px-2 py-0.5 text-white' : 'text-destructive')"
      >
        <AlarmClock class="size-3 shrink-0" /><span class="truncate">{{ taskWhen(task.due_at) }} · {{ task.text }}</span>
      </span>
    </div>
    <div class="mt-2 flex flex-wrap items-center gap-1.5">
      <b v-if="deal.items?.length" class="mr-auto text-sm tabular-nums">{{ money(total(deal)) }}</b>
      <span v-if="warehouse" :class="cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', warehouse.cls)">
        <Package class="size-3" />{{ warehouse.name }}
      </span>
      <span v-if="deal.pr_state" :class="cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold', PR_STATES[deal.pr_state].cls)">
        <Factory class="size-3" />{{ PR_STATES[deal.pr_state].name }}
      </span>
      <span v-if="deal.mockup !== 'none' && ['mock', 'calc'].includes(deal.stage)" :class="cn('rounded-full px-2 py-0.5 text-[11px] font-semibold', MOCKUPS[deal.mockup].cls)">
        {{ deal.mockup === 'ok' ? 'макет ок' : 'макет ждёт' }}
      </span>
      <span v-if="debt > 0 && ['prod', 'ready', 'done'].includes(deal.stage)" class="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
        долг {{ money(debt) }}
      </span>
    </div>
  </RouterLink>
  <TaskDialog v-if="!locked && !session.isProd" v-model:open="taskOpen" :deal="deal" />
</template>

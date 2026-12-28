<script setup lang="ts">
import type { Deal, Stage } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Plus, Search } from '@lucide/vue'
import { shortMoney, STAGES, total } from '~/utils/crm'

/**
 * Сделки. Компьютер — доска по стадиям; телефон — стадии вкладками и список.
 * Доска общая: все видят все сделки. Чужую сделку менеджер видит плашкой: сумма и чей клиент —
 * не открывает, не двигает и не находит поиском. Фильтр по менеджеру — у руководителя.
 */
const crm = useCrmStore()
const session = useSessionStore()
const wide = useMediaQuery('(min-width: 1024px)')

const q = ref('')
/** в фильтре — сотрудники CRM и все, у кого есть сделки (менеджер не видит, кто руководитель, а его сделки видит) */
const managerOptions = computed(() => [...new Set([...crm.managers.map(u => u.id), ...crm.deals.map(d => d.manager).filter((m): m is string => Boolean(m))])])
/** выбор в фильтре помним в браузере, у каждого сотрудника свой: ушли в «Долги» и вернулись — фильтр тот же */
const savedManager = useLocalStorage(`crm-deals-manager-${session.me?.id ?? ''}`, 'all')
const manager = computed({
  get: () => {
    const id = savedManager.value
    // фильтр есть только у руководителя; выбранного сотрудника могли убрать — тогда показываем всех, а не пустую доску
    if (!session.isHead || (crm.loaded && id !== 'none' && !managerOptions.value.includes(id)))
      return 'all'
    return id
  },
  set: (id) => {
    savedManager.value = id
  },
})
const showLost = ref(false)
/** сделка, которую сейчас тянут по доске */
const dragged = ref<Deal | null>(null)
const mobileStage = useLocalStorage<Stage>('crm-deals-stage', 'new')
const newDealOpen = ref(false)

const filtered = computed(() => {
  const term = q.value.trim().toLowerCase()
  return crm.deals.filter(d =>
    (manager.value === 'all' || (manager.value === 'none' ? !d.manager : d.manager === manager.value))
    // чужие сделки поиском не находятся: менеджер видит у них только сумму и чей клиент
    && (!term || (crm.canOpen(d) && (String(d.number).includes(term) || d.title.toLowerCase().includes(term) || crm.clientName(d.client).toLowerCase().includes(term)))),
  )
})

// закрытые на доске — только за последние 30 дней, остальные ищутся поиском
const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString()
const columns = computed(() => [...STAGES, ...(showLost.value || dragged.value ? [{ id: 'lost' as const, name: 'Отказ', short: 'Отказ', tone: 'bg-slate-500' }] : [])].map((s) => {
  const deals = filtered.value.filter(d => d.stage === s.id && (q.value || !['done', 'lost'].includes(s.id) || (d.date_updated ?? d.date_created) >= monthAgo))
  return { ...s, deals, sum: deals.reduce((a, d) => a + total(d), 0) }
}))
const mobileColumn = computed(() => columns.value.find(c => c.id === mobileStage.value) ?? columns.value[0]!)

// ── перетаскивание по доске ─────────────────────────────────────────────
const { blocked, changeStage } = useStageChange()
const dropTarget = ref<Stage | null>(null)
const moving = reactive(new Set<number>())
const lostDeal = ref<Deal | null>(null)
const lostOpen = computed({ get: () => Boolean(lostDeal.value), set: v => !v && (lostDeal.value = null) })

const dropBlocked = (stage: Stage) => (dragged.value ? blocked(dragged.value, stage) : null)

function onDragStart(event: DragEvent, deal: Deal) {
  if (!crm.canOpen(deal))
    return event.preventDefault()
  dragged.value = deal
  event.dataTransfer?.setData('text/plain', String(deal.id))
  if (event.dataTransfer)
    event.dataTransfer.effectAllowed = 'move'
}
function onDragOver(event: DragEvent, stage: Stage) {
  dropTarget.value = stage
  if (event.dataTransfer)
    event.dataTransfer.dropEffect = dropBlocked(stage) ? 'none' : 'move'
}
function onDragLeave(event: DragEvent, stage: Stage) {
  // уход на дочерний элемент колонки — не уход из колонки
  if (dropTarget.value === stage && !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node))
    dropTarget.value = null
}
function onDragEnd() {
  dragged.value = null
  dropTarget.value = null
}
async function onDrop(stage: Stage) {
  const deal = dragged.value
  onDragEnd()
  if (!deal || deal.stage === stage)
    return
  moving.add(deal.id)
  try {
    await changeStage(deal, stage, d => (lostDeal.value = d))
  }
  finally {
    moving.delete(deal.id)
  }
}
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center gap-2">
    <div class="relative w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1">
      <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="q" type="search" class="h-10 rounded-full bg-background pl-9" placeholder="Номер, название, клиент" />
    </div>
    <Select v-if="session.isHead" v-model="manager">
      <SelectTrigger class="h-10 min-w-0 flex-1 rounded-full bg-background sm:w-44 sm:flex-none">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">
          Все менеджеры
        </SelectItem>
        <SelectItem value="none">
          Без менеджера
        </SelectItem>
        <SelectItem v-for="id in managerOptions" :key="id" :value="id">
          {{ crm.staffName(id) }}
        </SelectItem>
      </SelectContent>
    </Select>
    <button
      type="button" :class="cn('h-10 rounded-full border px-3 text-sm font-semibold sm:px-4', showLost ? 'border-transparent bg-foreground text-background' : 'bg-background text-muted-foreground')"
      @click="showLost = !showLost"
    >
      Отказы
    </button>
    <Button type="button" class="ml-auto h-10 rounded-full" @click="newDealOpen = true">
      <Plus /> Сделка
    </Button>
  </div>

  <!-- компьютер: доска; сделки перетаскиваются между стадиями по тем же правилам, что и кнопки стадий -->
  <div v-if="wide" class="-mx-8 flex gap-3 overflow-x-auto px-8 pb-4">
    <section
      v-for="c in columns" :key="c.id"
      :class="cn('flex w-72 shrink-0 flex-col rounded-3xl bg-muted/60 p-2 ring-2 ring-transparent transition',
                 dragged && dropTarget === c.id && !dropBlocked(c.id) && 'bg-primary/5 ring-primary/40',
                 dragged && dropBlocked(c.id) && 'opacity-50')"
      @dragover.prevent="onDragOver($event, c.id)"
      @dragleave="onDragLeave($event, c.id)"
      @drop.prevent="onDrop(c.id)"
    >
      <header class="flex items-center gap-2 px-2 py-2">
        <span :class="cn('size-2.5 rounded-full', c.tone)" />
        <b class="text-sm">{{ c.name }}</b>
        <span class="text-xs text-muted-foreground">{{ c.deals.length }}</span>
        <span v-if="c.sum && !session.isProd" class="ml-auto text-xs font-semibold text-muted-foreground tabular-nums">{{ shortMoney(c.sum) }} ₸</span>
      </header>
      <p v-if="dragged && dropBlocked(c.id)" class="mx-2 mb-2 rounded-xl bg-background px-3 py-2 text-xs text-muted-foreground">
        {{ dropBlocked(c.id) }}
      </p>
      <div class="flex min-h-24 flex-col gap-2">
        <div
          v-for="d in c.deals" :key="d.id" :draggable="crm.canOpen(d)"
          :class="cn(crm.canOpen(d) && 'cursor-grab active:cursor-grabbing', dragged?.id === d.id && 'opacity-40', moving.has(d.id) && 'pointer-events-none animate-pulse')"
          @dragstart="onDragStart($event, d)" @dragend="onDragEnd"
        >
          <DealCard :deal="d" :show-manager="session.isHead" />
        </div>
        <p v-if="!c.deals.length" class="rounded-2xl border border-dashed px-2 py-6 text-center text-xs text-muted-foreground">
          {{ dragged ? 'Перетащите сюда' : 'Пусто' }}
        </p>
      </div>
    </section>
  </div>

  <!-- телефон: вкладки стадий + список; grid-cols-1 обязателен — без него длинная строка в карточке растягивает всю страницу -->
  <template v-else>
    <div class="scrollbar-none -mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4">
      <button
        v-for="c in columns" :key="c.id" type="button"
        :class="cn('flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold', mobileStage === c.id ? `${c.tone} border-transparent text-white` : 'bg-background')"
        @click="mobileStage = c.id"
      >
        {{ c.short }}
        <span :class="mobileStage === c.id ? 'text-white/80' : 'text-muted-foreground'">{{ c.deals.length }}</span>
      </button>
    </div>
    <p v-if="mobileColumn.sum" class="mb-2 text-xs font-semibold text-muted-foreground">
      На сумму {{ shortMoney(mobileColumn.sum) }} ₸
    </p>
    <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <DealCard v-for="d in mobileColumn.deals" :key="d.id" :deal="d" :show-manager="session.isHead" />
    </div>
    <p v-if="!mobileColumn.deals.length" class="py-16 text-center text-sm text-muted-foreground">
      В «{{ mobileColumn.name }}» сделок нет
    </p>
  </template>

  <NewDealDialog v-model:open="newDealOpen" />
  <LostDialog v-if="lostDeal" v-model:open="lostOpen" :deal="lostDeal" />
</template>

<route lang="yaml">
meta:
  title: Сделки
</route>

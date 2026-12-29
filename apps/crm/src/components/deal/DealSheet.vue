<script setup lang="ts">
import type { Client, Deal, Mockup, Source } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { AlertTriangle, CalendarDays, Mail, Megaphone, PenSquare, Phone, Trash2, Truck, UserRound, X } from '@lucide/vue'
import { balance, fdate, isLate, MOCKUPS, money, phoneHref, SOURCES, STAGE_NAME, total, visitSource } from '~/utils/crm'
import { mailDate } from '~/utils/mail'

/**
 * Карточка сделки. Открывается из любого раздела по ?deal=<id> — ссылку можно переслать коллеге.
 * Телефон: снизу на весь экран. Компьютер: панель справа.
 * Цех видит позиции без цен и блок производства; менеджер и руководитель — всё.
 * Сделки видят все сотрудники, а править может только её менеджер и руководитель: чужая — только просмотр.
 */
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const crm = useCrmStore()
const { patchDeal, deleteDeal } = useDealActions()
const { confirm } = useConfirm()
const wide = useMediaQuery('(min-width: 1024px)')

const id = computed(() => Number(route.query.deal) || null)
const deal = computed<Deal | null>(() => (id.value ? crm.dealById.get(id.value) ?? null : null))
const client = computed(() => (deal.value?.client ? crm.clientById.get(deal.value.client) ?? null : null))
/** править сделку: руководитель — любую, менеджер — только свою (сервер не даст иначе) */
const draftTitle = ref('')
watch(() => deal.value?.title, (t) => {
  draftTitle.value = t ?? ''
}, { immediate: true })

const canEdit = computed(() => session.isHead || Boolean(deal.value?.manager && deal.value.manager === session.me?.id))
const open = computed({
  get: () => Boolean(id.value),
  set: (v) => {
    if (!v) {
      const { deal: _, ...query } = route.query
      router.replace({ query })
    }
  },
})

// сделки нет в списке (ссылка из уведомления, только что создана) — дочитываем
watch(id, async (v) => {
  if (v && crm.loaded && !crm.dealById.get(v) && !(await crm.refreshDeal(v)))
    open.value = false
}, { immediate: true })

/** срок: поле даты шлёт change на каждую цифру года (0002, 0020, 0202…) — сохраняем, когда год набран целиком */
function saveDeadline(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (!v || Number(v.slice(0, 4)) >= 2000)
    save('deadline', v || null)
}

const lostOpen = ref(false)

/** удалить сделку — только руководитель; для «не договорились» есть «Отказ», он сохраняет историю */
async function removeDeal() {
  const d = deal.value
  if (!d)
    return
  const ok = await confirm({
    title: `Удалить сделку №${d.number}?`,
    description: 'Удалятся позиции, оплаты и история сделки — вернуть нельзя. Если клиент просто отказался, лучше перевести сделку в «Отказ».',
    action: 'Удалить навсегда',
    danger: true,
  })
  if (ok && await deleteDeal(d))
    open.value = false
}

/**
 * Сделка оказалась поставщиком: карточка — в журнал, сделка удаляется. Только пустая: позиции и оплаты
 * удалились бы вместе с ней.
 */
const supplierOpen = ref(false)
const canBeSupplier = computed(() => session.isHead && deal.value && !deal.value.items?.length && !deal.value.payments?.length)
const supplierInitial = computed(() => ({
  name: client.value?.company_name || deal.value?.title || '',
  contact: client.value?.contact_name && client.value.contact_name !== client.value.company_name ? client.value.contact_name : '',
  phone: client.value?.phone ?? '',
  note: client.value ? deal.value?.title ?? '' : '',
  client: deal.value?.client ?? null,
}))
async function supplierSaved() {
  if (deal.value && await deleteDeal(deal.value))
    open.value = false
}
const clientOpen = ref(false)

function save<K extends keyof Deal>(key: K, value: Deal[K]) {
  if (deal.value && deal.value[key] !== value)
    patchDeal(deal.value.id, { [key]: value } as Partial<Deal>)
}

const pickClient = (c: Client) => save('client', c.id)
const tel = computed(() => phoneHref(client.value?.phone))
/** переписка по почте: привязанная к сделке и все письма её клиента */
const threads = computed(() => deal.value
  ? crm.mailThreads.filter(t => t.deal === deal.value!.id || (deal.value!.client && t.client === deal.value!.client)).slice(0, 6)
  : [])
function writeMail() {
  router.push({ path: '/mail', query: { compose: 1, client: deal.value?.client ?? undefined, deal: deal.value?.id } })
}

/** сделка из заявки с сайта — какая реклама её привела */
const visit = computed(() => {
  const lead = deal.value ? crm.leads.find(l => l.deal === deal.value!.id) : null
  return lead ? visitSource(lead) : null
})
</script>

<template>
  <Sheet v-model:open="open">
    <SheetContent
      :side="wide ? 'right' : 'bottom'"
      :class="cn('gap-0 overflow-y-auto bg-muted p-0', wide ? 'w-full sm:max-w-xl' : 'h-[94dvh] rounded-t-3xl')"
    >
      <!-- чужая сделка (ссылка из уведомления или адреса): менеджеру — только сумма и чей клиент -->
      <div v-if="deal && !crm.canOpen(deal)" class="grid gap-2 p-6 pr-12">
        <SheetTitle class="text-left text-lg">
          Сделка другого менеджера
        </SheetTitle>
        <SheetDescription class="text-left">
          <b class="text-foreground tabular-nums">{{ money(total(deal)) }}</b>
          · {{ deal.manager ? `клиент ${crm.staffName(deal.manager)}` : 'без менеджера' }}.
          Открыть сделку может её менеджер или руководитель.
        </SheetDescription>
      </div>

      <template v-else-if="deal">
        <SheetHeader class="sticky top-0 z-10 border-b bg-background/95 p-4 pr-14 backdrop-blur">
          <!-- крестик окна остаётся под липкой шапкой — свой, в шапке -->
          <SheetClose as-child>
            <Button type="button" variant="ghost" size="icon" class="absolute top-2 right-2 size-11 rounded-full" aria-label="Закрыть сделку">
              <X class="size-5" />
            </Button>
          </SheetClose>
          <div class="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
            №{{ deal.number }}
            <span>·</span>
            <span>{{ STAGE_NAME[deal.stage] }}</span>
            <span v-if="!session.isProd && deal.items?.length" class="ml-auto text-sm font-black text-foreground tabular-nums">{{ money(total(deal)) }}</span>
          </div>
          <SheetTitle class="text-left text-[15px] leading-snug">
            <div v-if="!session.isProd" class="grid">
              <!-- невидимая копия текста задаёт высоту поля: длинное сообщение клиента видно целиком -->
              <span aria-hidden="true" class="invisible col-start-1 row-start-1 font-bold break-words whitespace-pre-wrap">{{ draftTitle || 'Название' }} </span>
              <textarea
                v-model="draftTitle" rows="1" maxlength="200" aria-label="Название сделки" :readonly="!canEdit"
                class="col-start-1 row-start-1 block w-full resize-none overflow-hidden bg-transparent font-bold break-words outline-none placeholder:text-muted-foreground" placeholder="Название: «Худи с логотипом, 50 шт»"
                @keydown.enter.prevent="e => (e.target as HTMLTextAreaElement).blur()"
                @change="save('title', draftTitle.replace(/\s+/g, ' ').trim())"
              />
            </div>
            <template v-else>
              {{ deal.title || `Заказ №${deal.number}` }}
            </template>
          </SheetTitle>
          <SheetDescription class="text-left">
            {{ crm.clientName(deal.client) }}<template v-if="deal.deadline">
              · срок <span :class="isLate(deal) && 'font-semibold text-destructive'">{{ fdate(deal.deadline) }}</span>
            </template>
          </SheetDescription>
        </SheetHeader>

        <div class="space-y-5 p-4">
          <!-- цех -->
          <template v-if="session.isProd">
            <ProductionBlock :deal="deal" />
            <section class="space-y-2">
              <h3 class="text-xs font-bold tracking-wide text-muted-foreground uppercase">
                Что делаем
              </h3>
              <DealItems :deal="deal" readonly />
            </section>
          </template>

          <template v-else>
            <p v-if="!canEdit" class="rounded-2xl bg-muted p-3 text-sm text-muted-foreground">
              {{ deal.manager ? `Сделка менеджера ${crm.staffName(deal.manager)}` : 'Сделка без ответственного' }} — только просмотр. Менять её может {{ deal.manager ? 'её менеджер или ' : '' }}руководитель.
            </p>

            <fieldset :disabled="!canEdit" class="min-w-0">
              <StageBar :deal="deal" @lost="lostOpen = true" />
            </fieldset>

            <div v-if="deal.stage === 'lost'" class="flex gap-3 rounded-2xl bg-destructive/10 p-3 text-sm text-destructive">
              <AlertTriangle class="mt-0.5 size-4 shrink-0" />
              <span>
                <b>Отказ: {{ deal.lost_reason || 'без причины' }}</b>
                <span v-if="deal.lost_from"> · на стадии «{{ STAGE_NAME[deal.lost_from] }}»</span>
                <span v-if="deal.lost_note" class="block text-destructive/80">{{ deal.lost_note }}</span>
              </span>
            </div>

            <!-- клиент -->
            <section class="rounded-2xl border bg-background p-3">
              <div class="flex items-center gap-3">
                <span class="grid size-10 shrink-0 place-items-center rounded-full bg-muted">
                  <UserRound class="size-5 text-muted-foreground" />
                </span>
                <button type="button" class="min-w-0 flex-1 text-left" :disabled="!canEdit" @click="clientOpen = true">
                  <b class="block truncate text-sm">{{ client?.company_name || (deal.client ? crm.clientName(deal.client) : 'Выбрать клиента') }}</b>
                  <small class="block truncate text-xs text-muted-foreground">{{ client ? [client.contact_name, client.phone].filter(Boolean).join(' · ') || 'без контактов' : 'Нажмите, чтобы выбрать или завести' }}</small>
                </button>
                <Button v-if="tel" as="a" :href="tel" variant="outline" size="icon" class="rounded-full" aria-label="Позвонить">
                  <Phone />
                </Button>
                <!-- писать клиенту из чужой сделки нельзя: переписку ведёт её менеджер -->
                <WhatsappButton v-if="canEdit" :client="deal.client" :phone="client?.phone" />
              </div>
              <p v-if="client?.crm_note" class="mt-2 rounded-xl bg-muted p-2.5 text-xs">
                {{ client.crm_note }}
              </p>
            </section>

            <p v-if="visit" class="flex items-start gap-2 rounded-2xl border bg-background p-3 text-xs text-muted-foreground">
              <Megaphone class="mt-0.5 size-4 shrink-0" />
              <span>Заявка с сайта: <b class="text-foreground">{{ visit.channel }}</b><span v-for="d in visit.details" :key="d"> · {{ d }}</span></span>
            </p>

            <!-- почта -->
            <section v-if="!session.isProd" class="rounded-2xl border bg-background p-3">
              <div class="flex items-center gap-2">
                <Mail class="size-4 text-muted-foreground" />
                <b class="flex-1 text-sm">Переписка</b>
                <Button v-if="canEdit" type="button" variant="ghost" size="sm" class="h-8 gap-1.5 rounded-full" @click="writeMail">
                  <PenSquare /> Написать
                </Button>
              </div>
              <ul v-if="threads.length" class="mt-1 divide-y">
                <li v-for="t in threads" :key="t.id">
                  <RouterLink :to="{ path: '/mail', query: { thread: t.id } }" class="flex items-center gap-2 py-2 text-sm hover:text-primary">
                    <span v-if="t.unread" class="size-1.5 shrink-0 rounded-full bg-primary" />
                    <span class="min-w-0 flex-1 truncate" :class="t.unread && 'font-semibold'">{{ t.subject || 'Без темы' }}</span>
                    <small class="shrink-0 text-xs text-muted-foreground">{{ mailDate(t.last_date) }}</small>
                  </RouterLink>
                </li>
              </ul>
              <p v-else class="mt-1 text-xs text-muted-foreground">
                Писем с этим клиентом пока нет
              </p>
            </section>

            <DealTasks :deal="deal" :readonly="!canEdit" />

            <!-- условия -->
            <fieldset :disabled="!canEdit" class="grid min-w-0 grid-cols-2 gap-2">
              <label class="block min-w-0 space-y-1">
                <span class="flex h-4 items-center gap-1 text-[11px] font-semibold text-muted-foreground uppercase"><CalendarDays class="size-3" /> Срок</span>
                <Input :model-value="deal.deadline ?? ''" type="date" class="date-field h-10 w-full min-w-0 bg-background" @change="saveDeadline" />
              </label>
              <label class="block min-w-0 space-y-1">
                <span class="flex h-4 items-center text-[11px] font-semibold text-muted-foreground uppercase">Откуда</span>
                <Select :model-value="deal.source" @update:model-value="v => save('source', v as Source)">
                  <SelectTrigger class="h-10 w-full bg-background"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="(name, key) in SOURCES" :key="key" :value="key">{{ name }}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label class="block min-w-0 space-y-1">
                <span class="flex h-4 items-center text-[11px] font-semibold text-muted-foreground uppercase">Макет</span>
                <Select :model-value="deal.mockup" @update:model-value="v => save('mockup', v as Mockup)">
                  <SelectTrigger :class="cn('h-10 w-full bg-background', MOCKUPS[deal.mockup].cls)"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="(m, key) in MOCKUPS" :key="key" :value="key">{{ m.name }}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label class="block min-w-0 space-y-1">
                <span class="flex h-4 items-center text-[11px] font-semibold text-muted-foreground uppercase">Скидка, %</span>
                <Input
                  :model-value="deal.discount || ''" inputmode="numeric" class="h-10 bg-background tabular-nums" placeholder="0"
                  @change="(e: Event) => save('discount', Math.min(50, Math.max(0, Math.round(Number((e.target as HTMLInputElement).value.replace(',', '.')) || 0))))"
                />
              </label>
              <label v-if="session.isHead" class="col-span-2 space-y-1">
                <span class="flex h-4 items-center text-[11px] font-semibold text-muted-foreground uppercase">Ответственный</span>
                <Select :model-value="deal.manager ?? 'none'" @update:model-value="v => save('manager', v === 'none' ? null : String(v))">
                  <SelectTrigger class="h-10 w-full bg-background"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Не назначен</SelectItem>
                    <SelectItem v-for="u in crm.managers" :key="u.id" :value="u.id">{{ crm.staffName(u.id) }}</SelectItem>
                  </SelectContent>
                </Select>
              </label>
              <label class="col-span-2 flex cursor-pointer items-center gap-3 rounded-2xl border bg-background p-3 text-sm">
                <input type="checkbox" :checked="deal.no_print" class="size-5 accent-foreground" @change="(e: Event) => save('no_print', (e.target as HTMLInputElement).checked)">
                <span class="flex-1">
                  <b>Без нанесения</b>
                  <small class="block text-xs text-muted-foreground">Просто продаём товар: в цех не идёт, сразу в отгрузку</small>
                </span>
              </label>
            </fieldset>

            <section class="space-y-2">
              <h3 class="text-xs font-bold tracking-wide text-muted-foreground uppercase">
                Позиции и расчёт
              </h3>
              <DealItems :deal="deal" :readonly="!canEdit" />
            </section>

            <section class="space-y-2">
              <h3 class="flex items-center text-xs font-bold tracking-wide text-muted-foreground uppercase">
                Оплаты
                <span v-if="balance(deal) > 0 && deal.items?.length" class="ml-auto text-primary normal-case">долг {{ money(balance(deal)) }}</span>
              </h3>
              <fieldset :disabled="!canEdit" class="min-w-0">
                <DealPayments :deal="deal" />
              </fieldset>
            </section>

            <ProductionBlock v-if="deal.pr_state || ['prod', 'ready', 'done'].includes(deal.stage)" :deal="deal" />
          </template>

          <section class="space-y-2">
            <h3 class="text-xs font-bold tracking-wide text-muted-foreground uppercase">
              История
            </h3>
            <fieldset :disabled="!canEdit && !session.isProd" class="min-w-0">
              <DealLog :deal-id="deal.id" />
            </fieldset>
          </section>

          <div v-if="session.isHead" class="flex flex-wrap justify-center gap-2">
            <Button v-if="canBeSupplier" type="button" variant="ghost" size="sm" @click="supplierOpen = true">
              <Truck /> В поставщики
            </Button>
            <SupplierDialog v-model:open="supplierOpen" :initial="supplierInitial" :hint="`Сделка №${deal.number} удалится с доски вместе с историей и задачами`" @saved="supplierSaved" />
            <Button type="button" variant="ghost" size="sm" class="text-destructive hover:bg-destructive/10 hover:text-destructive" @click="removeDeal">
              <Trash2 /> Удалить сделку
            </Button>
          </div>

          <p class="pb-[env(safe-area-inset-bottom)] text-center text-xs text-muted-foreground">
            Создана {{ fdate(deal.date_created) }}<template v-if="!session.isProd">
              · {{ crm.staffName(deal.manager) }}
            </template>
          </p>
        </div>

        <LostDialog v-model:open="lostOpen" :deal="deal" />
        <ClientPicker v-model:open="clientOpen" @pick="pickClient" />
      </template>

      <div v-else class="grid h-40 place-items-center text-sm text-muted-foreground">
        <SheetTitle class="sr-only">
          Сделка
        </SheetTitle>
        <SheetDescription>Загружаем сделку…</SheetDescription>
      </div>
    </SheetContent>
  </Sheet>
</template>

<style>
/* iPhone Safari растягивает пустое поле даты и не слушается высоты — выравниваем с соседними полями */
.date-field {
  -webkit-appearance: none;
  appearance: none;
  display: flex;
  align-items: center;
}
.date-field::-webkit-date-and-time-value {
  min-height: 1.25rem;
  text-align: left;
}
</style>

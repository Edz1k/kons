<script setup lang="ts">
import type { Lead } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Check, Inbox, Megaphone, Phone, Plus, Trash2, Truck } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { phoneHref, SOURCES, visitSource, when } from '~/utils/crm'

/**
 * Входящие: заявки с сайта и WhatsApp. Кто первым нажал «Взять себе» — за тем клиент, и у него сразу
 * появляется сделка на стадии «Новая»; заявка уходит в разобранные со ссылкой на сделку.
 * Заявки клиента, закреплённого за менеджером, приходят сразу ему — их он переводит в сделку сам («В сделку»).
 */
const crm = useCrmStore()
const session = useSessionStore()

const tab = ref<'new' | 'done'>('new')
const newDealOpen = ref(false)
const leadForDeal = ref<Lead | null>(null)

const list = computed(() => crm.leads.filter(l => l.status === tab.value))
/** заявки с сайта: откуда пришёл человек (реклама, поиск, прямой заход) */
const visits = computed(() => new Map(list.value.map(l => [l.id, visitSource(l)])))
const SITE = 'https://brillex.kz'

async function patchLead(l: Lead, body: Partial<Lead>, done?: string) {
  try {
    await api(`/items/crm_leads/${l.id}`, { method: 'PATCH', body })
    if (done)
      toast.success(done)
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  await crm.loadLeads()
}

const router = useRouter()
const { createDeal } = useDealActions()
const taking = ref<number | null>(null)

/** «Взять себе»: заявка и клиент — мне, сразу сделка «Новая» и открываем её. Кто-то успел раньше — сервер не даст. */
async function take(l: Lead) {
  taking.value = l.id
  try {
    await api(`/items/crm_leads/${l.id}`, { method: 'PATCH', body: { manager: session.me?.id } })
  }
  catch {
    toast.error('Заявку уже взял другой менеджер')
    taking.value = null
    await crm.loadLeads()
    return
  }
  const id = await createDeal({
    title: l.text?.split('\n')[0]?.slice(0, 120) ?? '',
    client: l.client,
    source: l.source,
    manager: session.me?.id ?? null,
  })
  if (id)
    await api(`/items/crm_leads/${l.id}`, { method: 'PATCH', body: { status: 'done', deal: id } }).catch(() => {})
  await Promise.all([crm.loadLeads(), crm.loadClients()])
  taking.value = null
  if (id) {
    toast.success('Клиент ваш — сделка в «Новых»')
    router.push({ path: '/deals', query: { deal: id } })
  }
}

const { confirm } = useConfirm()

/** Удалить заявку (спам, тест, дубль) — только руководитель: у менеджера на сервере нет права удалять заявки. Клиент остаётся. */
async function removeLead(l: Lead) {
  const name = l.client ? crm.clientName(l.client) : l.company || l.sender || 'без имени'
  const ok = await confirm({
    title: `Удалить заявку «${name}»?`,
    description: 'Заявка пропадёт из «Входящих» — вернуть нельзя. Клиент и его сделки останутся.',
    action: 'Удалить',
    danger: true,
  })
  if (!ok)
    return
  try {
    await api(`/items/crm_leads/${l.id}`, { method: 'DELETE' })
    crm.leads = crm.leads.filter(x => x.id !== l.id)
    toast.success('Заявка удалена')
  }
  catch (error) {
    toast.error((error as Error).message)
    await crm.loadLeads()
  }
}

/** «В поставщики»: пишет не клиент, а поставщик. Сохраняем в журнал, заявка уходит в разобранные без сделки. */
const supplierLead = ref<Lead | null>(null)
const supplierOpen = computed({ get: () => Boolean(supplierLead.value), set: v => !v && (supplierLead.value = null) })
const supplierInitial = computed(() => {
  const l = supplierLead.value
  if (!l)
    return undefined
  const c = l.client ? crm.clientById.get(l.client) : null
  return {
    name: c?.company_name || l.company || '',
    contact: c?.contact_name && c.contact_name !== c.company_name ? c.contact_name : '',
    phone: c?.phone || l.sender?.match(/\+?\d[\d\s()-]{8,}/)?.[0].trim() || '',
    note: l.text ?? '',
    client: l.client,
  }
})
async function supplierSaved() {
  const l = supplierLead.value
  if (l)
    await patchLead(l, { status: 'done' })
}

function toDeal(l: Lead | null) {
  leadForDeal.value = l
  newDealOpen.value = true
}
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
    <div class="inline-flex rounded-full bg-muted p-1">
      <button
        v-for="t in [{ id: 'new', name: `Новые · ${crm.openLeads.length}` }, { id: 'done', name: 'Разобранные' }] as const" :key="t.id" type="button"
        :class="cn('h-8 rounded-full px-3 text-sm font-semibold whitespace-nowrap sm:px-4 transition', tab === t.id ? 'bg-background shadow-sm' : 'text-muted-foreground')"
        @click="tab = t.id"
      >
        {{ t.name }}
      </button>
    </div>
    <Button type="button" class="h-10 rounded-full" @click="toDeal(null)">
      <Plus /> Сделка
    </Button>
  </div>

  <ul class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
    <li v-for="l in list" :key="l.id" class="flex min-w-0 flex-col rounded-2xl border bg-background p-4 wrap-anywhere">
      <div class="flex items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="secondary">
          {{ SOURCES[l.source] }}
        </Badge>
        <span>{{ when(l.date_created) }}</span>
        <span v-if="l.manager" class="ml-auto font-semibold" :class="l.manager === session.me?.id && 'text-primary'">
          {{ l.manager === session.me?.id ? 'ваша' : crm.staffName(l.manager) }}
        </span>
        <span v-else class="ml-auto font-semibold text-warning">ничья</span>
      </div>
      <b class="mt-2 block text-sm">{{ l.client ? crm.clientName(l.client) : l.company || l.sender || 'Без имени' }}</b>
      <small v-if="l.sender && (l.client || l.company)" class="text-xs text-muted-foreground">{{ l.sender }}</small>
      <p v-if="l.text" class="mt-2 line-clamp-5 text-sm whitespace-pre-line text-foreground/80">
        {{ l.text }}
      </p>
      <p v-if="visits.get(l.id)" class="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
        <Megaphone class="mt-0.5 size-3.5 shrink-0" />
        <span class="min-w-0">
          <b class="font-semibold text-foreground/80">{{ visits.get(l.id)!.channel }}</b>
          <span v-for="d in visits.get(l.id)!.details" :key="d"> · {{ d }}</span>
          <template v-if="l.page">
            · <a :href="SITE + l.page" target="_blank" rel="noopener" class="break-all underline underline-offset-2 hover:text-foreground">{{ l.page.split('?')[0] }}</a>
          </template>
        </span>
      </p>

      <div class="mt-auto flex flex-wrap items-center gap-2 pt-3">
        <Button v-if="phoneHref(l.sender)" as="a" :href="phoneHref(l.sender)" variant="outline" size="icon" class="rounded-full" aria-label="Позвонить">
          <Phone />
        </Button>
        <WhatsappButton :client="l.client" :phone="l.client ? crm.clientById.get(l.client)?.phone ?? l.sender : l.sender" />
        <Button v-if="session.isHead" type="button" variant="ghost" size="icon" class="rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label="Удалить заявку" title="Удалить заявку" @click="removeLead(l)">
          <Trash2 />
        </Button>
        <Button v-if="session.isHead && l.status === 'new'" type="button" variant="ghost" class="rounded-full text-muted-foreground" @click="supplierLead = l">
          <Truck /> В поставщики
        </Button>
        <template v-if="l.status === 'new'">
          <Button v-if="!l.manager" type="button" variant="outline" class="ml-auto rounded-full" :disabled="taking === l.id" @click="take(l)">
            Взять себе
          </Button>
          <template v-else>
            <Button type="button" variant="ghost" size="icon" class="ml-auto rounded-full text-muted-foreground" aria-label="Разобрана без сделки" title="Разобрана без сделки" @click="patchLead(l, { status: 'done' }, 'Заявка разобрана')">
              <Check />
            </Button>
            <Button type="button" class="rounded-full" @click="toDeal(l)">
              В сделку
            </Button>
          </template>
        </template>
        <RouterLink v-else-if="l.deal" :to="{ path: '/deals', query: { deal: l.deal } }" class="ml-auto text-sm font-semibold text-primary">
          Открыть сделку →
        </RouterLink>
      </div>
    </li>
  </ul>

  <div v-if="!list.length" class="grid place-items-center gap-2 py-20 text-center text-muted-foreground">
    <Inbox class="size-10 opacity-40" />
    <p class="text-sm">
      {{ tab === 'new' ? 'Новых заявок нет. Заявки с сайта и WhatsApp появятся здесь сами.' : 'Разобранных заявок пока нет' }}
    </p>
  </div>

  <NewDealDialog v-model:open="newDealOpen" :lead="leadForDeal" />
  <SupplierDialog v-if="session.isHead" v-model:open="supplierOpen" :initial="supplierInitial" hint="Заявка уйдёт в разобранные, сделка не создаётся" @saved="supplierSaved" />
</template>

<route lang="yaml">
meta:
  title: Входящие
</route>

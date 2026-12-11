<script setup lang="ts">
import type { Client } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Mail, Phone, Plus, Search, Trash2, UsersRound } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { money, phoneHref, STAGE_NAME, total } from '~/utils/crm'
import { mailDate } from '~/utils/mail'

/**
 * Клиенты — это customer_profiles сайта: у кого есть кабинет на сайте, тот здесь тоже.
 * Менеджер видит только своих: закреплённых за ним и тех, с кем у него есть сделка.
 * Клиент закрепляется за менеджером, когда тот берёт его заявку или заводит с ним сделку. Руководитель переключает «Мои / Все».
 */
const crm = useCrmStore()
const { confirm } = useConfirm()
const session = useSessionStore()

const q = ref('')
const mine = ref(!session.isHead)
const onlyMine = computed(() => !session.isHead || mine.value)
const editing = ref<Client | null>(null)
const editOpen = computed({ get: () => Boolean(editing.value), set: v => !v && (editing.value = null) })
const form = reactive({ company_name: '', contact_name: '', phone: '', instagram: '', email: '', crm_note: '', manager: 'none' })
const newOpen = ref(false)
const mailOpen = ref(false)

const digits = (s: string | null | undefined) => String(s ?? '').replace(/\D/g, '')
const list = computed(() => {
  const term = q.value.trim().toLowerCase()
  const d = digits(term)
  const me = session.me?.id
  const withMyDeals = new Set(crm.deals.filter(x => x.manager === me && x.client).map(x => x.client))
  return crm.clients.filter(c =>
    (!onlyMine.value || c.manager === me || withMyDeals.has(c.id))
    && (!term || [c.company_name, c.contact_name, c.instagram, c.email].some(v => v?.toLowerCase().includes(term)) || (d.length >= 4 && digits(c.phone).includes(d))),
  ).slice(0, 200)
})

const dealsOf = (id: number) => crm.deals.filter(d => d.client === id)
const mailOf = (id: number) => crm.mailThreads.filter(t => t.client === id).slice(0, 8)

function edit(c: Client) {
  editing.value = c
  Object.assign(form, {
    company_name: c.company_name ?? '',
    contact_name: c.contact_name ?? '',
    phone: c.phone ?? '',
    instagram: c.instagram ?? '',
    email: c.email ?? '',
    crm_note: c.crm_note ?? '',
    manager: c.manager ?? 'none',
  })
}

async function save() {
  const c = editing.value
  if (!c)
    return
  try {
    await api(`/items/customer_profiles/${c.id}`, {
      method: 'PATCH',
      body: {
        company_name: form.company_name.trim(),
        contact_name: form.contact_name.trim() || null,
        phone: form.phone.trim() || null,
        instagram: form.instagram.trim().replace(/^@/, '') || null,
        email: form.email.trim() || null,
        crm_note: form.crm_note.trim() || null,
        ...(session.isHead ? { manager: form.manager === 'none' ? null : form.manager } : {}),
      },
    })
    toast.success('Сохранено')
    editing.value = null
    await crm.loadClients()
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}

/**
 * Руководитель удаляет клиента (дубли, мусор из заявок). Клиента со сделками не удаляем: сделки остались бы
 * без клиента — сначала перенесите их на другого клиента. Заявки и письма просто отвяжутся.
 */
async function remove() {
  const c = editing.value
  if (!c || !session.isHead)
    return
  const deals = dealsOf(c.id).length
  if (deals) {
    toast.error(`У клиента ${deals} сд. — сначала перенесите сделки на другого клиента`)
    return
  }
  const ok = await confirm({
    title: `Удалить клиента «${c.company_name || `#${c.id}`}»?`,
    description: [
      'Карточку не вернуть. Заявки и письма останутся, но отвяжутся от клиента.',
      c.user ? 'У клиента есть кабинет на сайте: войти он сможет, но скидка и данные карточки пропадут.' : '',
    ].filter(Boolean).join(' '),
    action: 'Удалить',
    danger: true,
  })
  if (!ok)
    return
  try {
    await api(`/items/customer_profiles/${c.id}`, { method: 'DELETE' })
    toast.success('Клиент удалён')
    editing.value = null
    await crm.loadClients()
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}
</script>

<template>
  <div class="mb-4 flex flex-wrap items-center gap-2">
    <div class="relative min-w-0 flex-1 sm:max-w-sm">
      <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input v-model="q" type="search" class="h-10 rounded-full bg-background pl-9" placeholder="Компания, телефон, Instagram" />
    </div>
    <div v-if="session.isHead" class="inline-flex rounded-full bg-muted p-1">
      <button type="button" class="h-8 rounded-full px-4 text-sm font-semibold" :class="mine ? 'bg-background shadow-sm' : 'text-muted-foreground'" @click="mine = true">
        Мои
      </button>
      <button type="button" class="h-8 rounded-full px-4 text-sm font-semibold" :class="!mine ? 'bg-background shadow-sm' : 'text-muted-foreground'" @click="mine = false">
        Все
      </button>
    </div>
    <Button type="button" variant="outline" class="ml-auto h-10 rounded-full bg-background" @click="mailOpen = true">
      <Mail /> Рассылка
    </Button>
    <Button type="button" class="h-10 rounded-full" @click="newOpen = true">
      <Plus /> Клиент
    </Button>
  </div>

  <ul class="divide-y overflow-hidden rounded-2xl border bg-background">
    <!-- свои клиенты подсвечены зелёным: полоска слева, фон и метка «Ваш» -->
    <li v-for="c in list" :key="c.id" :class="cn('flex items-center gap-3 px-4 py-3', c.manager === session.me?.id && 'border-l-4 border-l-success bg-success/5 pl-3')">
      <button type="button" class="min-w-0 flex-1 text-left" @click="edit(c)">
        <span class="flex min-w-0 items-center gap-2">
          <b class="truncate text-sm">{{ c.company_name || `Клиент #${c.id}` }}</b>
          <span v-if="c.manager === session.me?.id" class="shrink-0 rounded-full bg-success px-2 py-0.5 text-[11px] font-semibold text-white">Ваш</span>
        </span>
        <small class="block truncate text-xs text-muted-foreground">
          {{ [c.contact_name, c.phone, c.instagram && `@${c.instagram}`].filter(Boolean).join(' · ') || 'без контактов' }}
          <template v-if="c.manager && c.manager !== session.me?.id"> · {{ crm.staffName(c.manager) }}</template>
          <template v-if="dealsOf(c.id).length"> · {{ dealsOf(c.id).length }} сд.</template>
        </small>
      </button>
      <Button v-if="phoneHref(c.phone)" as="a" :href="phoneHref(c.phone)" variant="ghost" size="icon" class="rounded-full" aria-label="Позвонить">
        <Phone />
      </Button>
      <WhatsappButton :client="c.id" :phone="c.phone" variant="ghost" />
    </li>
    <li v-if="!list.length" class="grid place-items-center gap-2 py-16 text-center text-sm text-muted-foreground">
      <UsersRound class="size-8 opacity-40" />
      {{ onlyMine && !q ? 'За вами пока нет клиентов — они закрепляются, когда вы берёте заявку или заводите сделку' : 'Никого не нашли' }}
    </li>
  </ul>

  <Dialog v-model:open="editOpen">
    <DialogContent v-if="editing" class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ editing.company_name || 'Клиент' }}</DialogTitle>
        <DialogDescription>{{ editing.user ? 'Есть кабинет на сайте' : 'Только в CRM' }} · скидка на сайте {{ editing.discount_percent }}%</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <!-- руководитель сам закрепляет клиента: за собой, за менеджером или «Ничей» -->
        <div v-if="session.isHead" class="space-y-1.5 rounded-2xl border bg-muted/40 p-3">
          <span class="text-xs font-bold text-muted-foreground uppercase">Закреплён за</span>
          <div class="flex gap-2">
            <Select v-model="form.manager">
              <SelectTrigger class="h-11 min-w-0 flex-1 bg-background">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">
                  Ничей
                </SelectItem>
                <SelectItem v-for="u in crm.managers" :key="u.id" :value="u.id">
                  {{ crm.staffName(u.id) }}{{ u.id === session.me?.id ? ' (вы)' : '' }}
                </SelectItem>
              </SelectContent>
            </Select>
            <Button v-if="session.me && form.manager !== session.me.id" type="button" variant="outline" class="h-11 shrink-0 bg-background" @click="form.manager = session.me.id">
              Взять себе
            </Button>
          </div>
        </div>
        <Input v-model="form.company_name" class="h-11" maxlength="200" placeholder="Компания или имя" required />
        <Input v-model="form.contact_name" class="h-11" maxlength="200" placeholder="Контактное лицо" />
        <div class="grid grid-cols-2 gap-2">
          <Input v-model="form.phone" class="h-11" type="tel" maxlength="60" placeholder="Телефон" />
          <Input v-model="form.instagram" class="h-11" maxlength="100" placeholder="Instagram" autocapitalize="none" />
        </div>
        <Input v-model="form.email" class="h-11" type="email" maxlength="200" placeholder="Почта" />
        <Textarea v-model="form.crm_note" maxlength="2000" placeholder="Заметка: как общаться, реквизиты, что любит" />

        <div v-if="dealsOf(editing.id).length" class="space-y-1">
          <h3 class="text-xs font-bold text-muted-foreground uppercase">
            Сделки
          </h3>
          <RouterLink
            v-for="d in dealsOf(editing.id)" :key="d.id" :to="{ path: '/deals', query: { deal: d.id } }"
            class="flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-muted" @click="editing = null"
          >
            <span class="text-muted-foreground">№{{ d.number }}</span>
            <span class="min-w-0 flex-1 truncate">{{ d.title || 'Без названия' }}</span>
            <small class="text-xs text-muted-foreground">{{ STAGE_NAME[d.stage] }}</small>
            <b class="text-xs tabular-nums">{{ money(total(d)) }}</b>
          </RouterLink>
        </div>

        <div class="space-y-1">
          <div class="flex items-center">
            <h3 class="flex-1 text-xs font-bold text-muted-foreground uppercase">
              Переписка
            </h3>
            <RouterLink :to="{ path: '/mail', query: { compose: 1, client: editing.id } }" class="text-xs font-semibold text-primary" @click="editing = null">
              Написать письмо
            </RouterLink>
          </div>
          <RouterLink
            v-for="t in mailOf(editing.id)" :key="t.id" :to="{ path: '/mail', query: { thread: t.id } }"
            class="flex items-center gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-muted" @click="editing = null"
          >
            <span v-if="t.unread" class="size-1.5 shrink-0 rounded-full bg-primary" />
            <span class="min-w-0 flex-1 truncate" :class="t.unread && 'font-semibold'">{{ t.subject || 'Без темы' }}</span>
            <small class="text-xs text-muted-foreground">{{ mailDate(t.last_date) }}</small>
          </RouterLink>
          <p v-if="!mailOf(editing.id).length" class="px-2 text-xs text-muted-foreground">
            Писем пока нет. Письма с адреса из поля «Почта» привяжутся сами.
          </p>
        </div>

        <DialogFooter>
          <Button v-if="session.isHead" type="button" variant="ghost" class="text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto" @click="remove">
            <Trash2 /> Удалить клиента
          </Button>
          <Button type="button" variant="outline" @click="editing = null">
            Отмена
          </Button>
          <Button type="submit">
            Сохранить
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <ClientPicker v-model:open="newOpen" @pick="edit" />
  <NewsletterDialog v-model:open="mailOpen" />
</template>

<route lang="yaml">
meta:
  title: Клиенты
</route>

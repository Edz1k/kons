<script setup lang="ts">
import type { MailFolder, MailThread } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { AlertTriangle, Mail, PenSquare, RefreshCw, Search } from '@lucide/vue'
import { inFolder, MAIL_FOLDERS, mailDate } from '~/utils/mail'

/**
 * Почта zakaz@brillex.kz в CRM: папки, список переписок, переписка с ответом.
 * Компьютер — три колонки (как почтовый клиент), телефон — список, а по нажатию — переписка.
 * Ссылка на переписку: /mail?thread=<id>. Новое письмо из сделки: /mail?compose=1&client=<id>&deal=<id>.
 */
const route = useRoute()
const router = useRouter()
const crm = useCrmStore()
const session = useSessionStore()
const { status, loadStatus, syncNow } = useMail()

const folder = ref<MailFolder>('inbox')
const tab = ref<'all' | 'unread' | 'free'>('all')
const q = ref('')
const syncing = ref(false)
const composeOpen = ref(false)
const composeInitial = ref<{ client?: number | null, deal?: number | null }>({})

const selectedId = computed(() => Number(route.query.thread) || null)
const selected = computed<MailThread | null>(() => (selectedId.value ? crm.mailThreadById.get(selectedId.value) ?? null : null))

const visibleToMe = (t: MailThread) => !t.manager || t.manager === session.me?.id || session.isHead
const counts = computed(() => Object.fromEntries(MAIL_FOLDERS.map(f => [f.id, crm.mailThreads.filter(t => inFolder(t, f.id) && (f.id === 'inbox' ? t.unread > 0 && visibleToMe(t) : true)).length])) as Record<MailFolder, number>)

const list = computed(() => {
  const term = q.value.trim().toLowerCase()
  return crm.mailThreads.filter(t => inFolder(t, folder.value)
    && (tab.value !== 'unread' || t.unread > 0)
    && (tab.value !== 'free' || !t.manager)
    && (!term || [t.subject, t.contact_name, t.contact_email, t.snippet, t.client ? crm.clientName(t.client) : ''].some(v => v?.toLowerCase().includes(term))))
})

function open(t: MailThread) {
  router.push({ query: { ...route.query, thread: t.id } })
}
function closeThread() {
  const { thread: _, ...rest } = route.query
  router.replace({ query: rest })
}
function pickFolder(f: MailFolder) {
  folder.value = f
  tab.value = 'all'
}

async function refresh() {
  syncing.value = true
  await syncNow()
  syncing.value = false
}

function onSent(thread: number) {
  folder.value = 'sent'
  router.push({ query: { thread } })
}

onMounted(async () => {
  loadStatus()
  await crm.loadMailThreads().catch(() => {})
  // переписка из уведомления может лежать в другой папке — показываем её папку
  const t = selected.value
  if (t && !inFolder(t, folder.value))
    folder.value = MAIL_FOLDERS.find(f => inFolder(t, f.id))?.id ?? 'inbox'
  if (route.query.compose) {
    composeInitial.value = { client: Number(route.query.client) || null, deal: Number(route.query.deal) || null }
    composeOpen.value = true
    const { compose: _c, client: _cl, deal: _d, ...rest } = route.query
    router.replace({ query: rest })
  }
})

const activeName = computed(() => MAIL_FOLDERS.find(f => f.id === folder.value)?.name ?? 'Почта')
const problem = computed(() => (!status.value ? null : !status.value.configured ? 'Ящик ещё не подключён: нужен пароль zakaz@ на сервере' : !status.value.connected ? status.value.error || 'Нет связи с почтовым сервером' : null))
</script>

<template>
  <div
    :class="cn(
      'overflow-hidden rounded-3xl border bg-background',
      'h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom)-env(safe-area-inset-top))] lg:h-[calc(100dvh-8rem)]',
      'lg:grid lg:grid-cols-[13.5rem_23rem_minmax(0,1fr)]',
    )"
  >
    <!-- папки (компьютер) -->
    <aside class="hidden min-h-0 flex-col border-r bg-muted/30 lg:flex">
      <div class="p-3">
        <Button type="button" class="h-10 w-full gap-2 rounded-xl" @click="composeInitial = {}; composeOpen = true">
          <PenSquare /> Написать
        </Button>
      </div>
      <nav class="grid gap-1 px-3">
        <p class="px-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          zakaz@brillex.kz
        </p>
        <button
          v-for="f in MAIL_FOLDERS" :key="f.id" type="button"
          :class="cn('flex h-9 items-center gap-2.5 rounded-xl px-3 text-sm font-semibold transition', folder === f.id ? 'bg-foreground text-background' : 'text-foreground/75 hover:bg-muted')"
          @click="pickFolder(f.id)"
        >
          <component :is="f.icon" class="size-4 opacity-80" />
          <span class="flex-1 text-left">{{ f.name }}</span>
          <span v-if="counts[f.id]" class="text-xs tabular-nums" :class="folder === f.id ? 'opacity-80' : f.id === 'inbox' ? 'font-bold text-primary' : 'text-muted-foreground'">{{ counts[f.id] }}</span>
        </button>
      </nav>

      <div class="mt-auto space-y-2 p-3 text-xs text-muted-foreground">
        <p v-if="problem" class="flex gap-1.5 rounded-xl bg-warning/10 p-2.5 text-warning">
          <AlertTriangle class="mt-px size-3.5 shrink-0" /> {{ problem }}
        </p>
        <div class="flex items-center gap-2">
          <span class="size-2 rounded-full" :class="status?.connected ? 'bg-success' : 'bg-muted-foreground/40'" />
          <span class="flex-1">{{ status?.connected ? `Синхронизировано ${mailDate(status.lastSyncAt)}` : 'Не подключено' }}</span>
          <button type="button" class="grid size-7 place-items-center rounded-full hover:bg-muted hover:text-foreground" aria-label="Проверить почту" title="Проверить почту" @click="refresh">
            <RefreshCw class="size-3.5" :class="syncing && 'animate-spin'" />
          </button>
        </div>
      </div>
    </aside>

    <!-- список переписок -->
    <div :class="cn('min-h-0 flex-col border-r lg:flex', selected ? 'hidden' : 'flex h-full')">
      <div class="space-y-3 border-b p-3">
        <div class="flex items-center gap-2">
          <h2 class="text-xl font-extrabold tracking-tight">
            {{ activeName }}
          </h2>
          <Button type="button" size="icon" class="ml-auto rounded-full lg:hidden" aria-label="Написать письмо" @click="composeInitial = {}; composeOpen = true">
            <PenSquare />
          </Button>
        </div>
        <!-- папки на телефоне -->
        <div class="-mx-3 flex gap-1.5 overflow-x-auto px-3 lg:hidden">
          <button
            v-for="f in MAIL_FOLDERS" :key="f.id" type="button"
            :class="cn('flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold', folder === f.id ? 'border-transparent bg-foreground text-background' : 'text-foreground/75')"
            @click="pickFolder(f.id)"
          >
            {{ f.name }}
            <span v-if="counts[f.id] && f.id === 'inbox'" class="tabular-nums">{{ counts[f.id] }}</span>
          </button>
        </div>
        <div class="inline-flex rounded-full bg-muted p-1">
          <button
            v-for="t in [{ id: 'all', name: 'Все' }, { id: 'unread', name: 'Непрочитанные' }, { id: 'free', name: 'Ничьи' }] as const" :key="t.id" type="button"
            :class="cn('h-7 rounded-full px-3 text-xs font-semibold transition', tab === t.id ? 'bg-background shadow-sm' : 'text-muted-foreground')"
            @click="tab = t.id"
          >
            {{ t.name }}
          </button>
        </div>
        <label class="relative block">
          <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input v-model="q" type="search" class="h-10 rounded-xl pl-9" placeholder="Поиск: тема, имя, адрес, клиент" />
        </label>
        <p v-if="problem" class="flex gap-1.5 rounded-xl bg-warning/10 p-2.5 text-xs text-warning lg:hidden">
          <AlertTriangle class="mt-px size-3.5 shrink-0" /> {{ problem }}
        </p>
      </div>
      <div class="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
        <MailThreadItem v-for="t in list" :key="t.id" :thread="t" :selected="t.id === selectedId" @select="open(t)" />
        <div v-if="!list.length" class="grid place-items-center gap-2 py-16 text-center text-muted-foreground">
          <Mail class="size-9 opacity-40" />
          <p class="text-sm">
            {{ q ? 'Ничего не нашли' : tab === 'unread' ? 'Всё прочитано' : 'Здесь пока пусто' }}
          </p>
        </div>
      </div>
    </div>

    <!-- переписка -->
    <div :class="cn('min-h-0', selected ? 'h-full' : 'hidden lg:block')">
      <MailThreadView v-if="selected" :thread="selected" @back="closeThread" @gone="closeThread" />
      <div v-else class="hidden h-full place-items-center p-10 text-center text-muted-foreground lg:grid">
        <div class="grid justify-items-center gap-3">
          <span class="grid size-14 place-items-center rounded-2xl bg-muted"><Mail class="size-6" /></span>
          <p class="text-sm font-semibold text-foreground">
            Выберите письмо
          </p>
          <p class="max-w-64 text-xs">
            Ответ уйдёт от zakaz@brillex.kz с вашей подписью. Письма от клиентов сами привязываются к их карточкам.
          </p>
        </div>
      </div>
    </div>

    <MailCompose v-model:open="composeOpen" :initial="composeInitial" @sent="onSent" />
  </div>
</template>

<route lang="yaml">
meta:
  title: Почта
</route>

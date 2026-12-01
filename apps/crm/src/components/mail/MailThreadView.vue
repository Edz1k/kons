<script setup lang="ts">
import type { Client, MailMessage, MailThread } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { ArchiveRestore, ArrowLeft, Briefcase, ChevronDown, Loader2, MailOpen, ShieldAlert, ShieldCheck, Trash2, UserRound } from '@lucide/vue'
import { toast } from 'vue-sonner'

/**
 * Переписка: шапка с действиями (прочитано, спам, корзина, в сделку, ответственный, клиент),
 * письма (ранние свёрнуты, последнее открыто) и ответ внизу. Открытая переписка сама становится прочитанной.
 */
const props = defineProps<{ thread: MailThread }>()
const emit = defineEmits<{ back: [], gone: [] }>()

const crm = useCrmStore()
const session = useSessionStore()
const { loadMessages, setSeen, move, patchThread } = useMail()

const messages = ref<MailMessage[]>([])
const loading = ref(false)
const showEarlier = ref(false)
const opened = ref(new Set<number>())
const busy = ref(false)
const dealOpen = ref(false)
const clientOpen = ref(false)
const scroller = ref<HTMLElement | null>(null)

async function load(scroll = false) {
  const id = props.thread.id
  loading.value = !messages.value.length || messages.value[0]?.thread !== id
  try {
    const list = await loadMessages(id)
    if (props.thread.id !== id)
      return
    messages.value = list
    if (scroll)
      nextTick(() => scroller.value?.scrollTo({ top: 0 }))
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    loading.value = false
  }
}

// открыли другую переписку
watch(() => props.thread.id, async () => {
  showEarlier.value = false
  opened.value = new Set()
  messages.value = []
  await load(true)
  if (props.thread.unread > 0)
    setSeen(props.thread.id, true).catch(() => {})
}, { immediate: true })

// пришло новое письмо или ответ ушёл — перечитать
watch(() => [props.thread.message_count, props.thread.last_date], () => load())

/** В корзине показываем всё; в остальных папках — без писем из корзины. */
const visible = computed(() => {
  const live = messages.value.filter(m => m.folder !== 'trash')
  return live.length ? live : messages.value
})
const latest = computed(() => visible.value.at(-1) ?? null)
const earlier = computed(() => visible.value.slice(0, -1))

/** Кому отвечать: последнее входящее (Reply-To важнее From), иначе — собеседник переписки. */
const replyTo = computed(() => {
  const lastIn = [...visible.value].reverse().find(m => m.direction === 'in')
  return lastIn?.reply_to || lastIn?.from_email || props.thread.contact_email || null
})

const client = computed(() => (props.thread.client ? crm.clientById.get(props.thread.client) ?? null : null))
const deal = computed(() => (props.thread.deal ? crm.dealById.get(props.thread.deal) ?? null : null))
const contact = computed(() => props.thread.contact_name ? `${props.thread.contact_name} <${props.thread.contact_email}>` : props.thread.contact_email)
const isTrash = computed(() => props.thread.in_trash && !props.thread.in_inbox && !props.thread.in_sent && !props.thread.in_spam)
const isSpam = computed(() => props.thread.in_spam && !props.thread.in_inbox)

async function act(fn: () => Promise<unknown>, done?: string, leave = false) {
  busy.value = true
  try {
    await fn()
    if (done)
      toast.success(done)
    if (leave)
      emit('gone')
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
  }
}

function markUnread() {
  return act(async () => {
    await setSeen(props.thread.id, false)
    await crm.loadMailThreads()
  }, 'Отмечено непрочитанным', true)
}
const toTrash = () => act(() => move(props.thread.id, 'trash'), 'Переписка в корзине', true)
const toSpam = () => act(() => move(props.thread.id, 'spam'), 'Перенесено в спам', true)
const restore = () => act(() => move(props.thread.id, 'inbox'), 'Возвращено во «Входящие»', true)
const takeMine = () => act(() => patchThread(props.thread.id, { manager: session.me?.id }), 'Переписка ваша')
const setManager = (v: unknown) => act(() => patchThread(props.thread.id, { manager: v === 'none' ? null : String(v) }))
const pickClient = (c: Client) => act(() => patchThread(props.thread.id, { client: c.id }), 'Клиент привязан')

const canEdit = computed(() => session.isHead || !props.thread.manager || props.thread.manager === session.me?.id)
</script>

<template>
  <section class="flex h-full min-h-0 flex-col">
    <!-- действия -->
    <div class="flex items-center gap-1 border-b px-2 py-2 lg:px-3">
      <Button type="button" variant="ghost" size="icon" class="rounded-full lg:hidden" aria-label="К списку писем" @click="emit('back')">
        <ArrowLeft />
      </Button>
      <Button type="button" variant="ghost" size="icon" class="rounded-full" title="Отметить непрочитанным" aria-label="Отметить непрочитанным" :disabled="busy || !canEdit" @click="markUnread">
        <MailOpen />
      </Button>
      <Button v-if="isSpam" type="button" variant="ghost" size="icon" class="rounded-full" title="Не спам" aria-label="Не спам" :disabled="busy || !canEdit" @click="restore">
        <ShieldCheck />
      </Button>
      <Button v-else-if="!isTrash" type="button" variant="ghost" size="icon" class="rounded-full" title="В спам" aria-label="В спам" :disabled="busy || !canEdit" @click="toSpam">
        <ShieldAlert />
      </Button>
      <Button v-if="isTrash" type="button" variant="ghost" size="icon" class="rounded-full" title="Восстановить" aria-label="Восстановить" :disabled="busy || !canEdit" @click="restore">
        <ArchiveRestore />
      </Button>
      <Button v-else type="button" variant="ghost" size="icon" class="rounded-full text-destructive hover:text-destructive" title="В корзину" aria-label="В корзину" :disabled="busy || !canEdit" @click="toTrash">
        <Trash2 />
      </Button>
      <Loader2 v-if="busy" class="ml-1 size-4 animate-spin text-muted-foreground" />

      <div class="ml-auto flex items-center gap-2">
        <RouterLink v-if="thread.deal" :to="{ query: { thread: thread.id, deal: thread.deal } }" class="inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold hover:border-foreground/30">
          <Briefcase class="size-4" /> Сделка №{{ deal?.number ?? thread.deal }}
        </RouterLink>
        <Button v-else type="button" class="h-9 gap-1.5 rounded-full" :disabled="!canEdit" @click="dealOpen = true">
          <Briefcase /> В сделку
        </Button>
      </div>
    </div>

    <!-- тема, собеседник, клиент, ответственный -->
    <div class="border-b px-4 py-3">
      <h2 class="line-clamp-2 text-lg leading-snug font-bold tracking-tight">
        {{ thread.subject || 'Без темы' }}
      </h2>
      <p class="mt-0.5 truncate text-sm text-muted-foreground">
        {{ contact || 'адрес неизвестен' }}
      </p>
      <div class="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          :class="cn('inline-flex h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs font-semibold', client ? 'bg-muted/50' : 'border-dashed text-muted-foreground hover:text-foreground')"
          :disabled="!canEdit"
          @click="clientOpen = true"
        >
          <UserRound class="size-3.5 shrink-0" />
          <span class="truncate">{{ client?.company_name || (thread.client ? crm.clientName(thread.client) : 'Привязать клиента') }}</span>
        </button>

        <Select v-if="session.isHead" :model-value="thread.manager ?? 'none'" @update:model-value="setManager">
          <SelectTrigger class="h-8 w-auto gap-1.5 rounded-full px-3 text-xs font-semibold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">
              Ничья
            </SelectItem>
            <SelectItem v-for="u in crm.managers" :key="u.id" :value="u.id">
              {{ crm.staffName(u.id) }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Button v-else-if="!thread.manager" type="button" variant="outline" class="h-8 rounded-full px-3 text-xs" :disabled="busy" @click="takeMine">
          Взять себе
        </Button>
        <span v-else class="inline-flex h-8 items-center rounded-full bg-primary/10 px-3 text-xs font-semibold text-primary">
          {{ thread.manager === session.me?.id ? 'Ваша переписка' : crm.staffName(thread.manager) }}
        </span>
      </div>
    </div>

    <!-- письма -->
    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto bg-muted/20 p-3 lg:p-4">
      <div v-if="loading" class="grid place-items-center py-16 text-muted-foreground">
        <Loader2 class="size-6 animate-spin" />
      </div>
      <div v-else class="flex flex-col gap-3">
        <button
          v-if="earlier.length && !showEarlier" type="button"
          class="flex items-center gap-2 text-sm font-semibold text-muted-foreground hover:text-foreground"
          @click="showEarlier = true"
        >
          <ChevronDown class="size-4" />
          {{ earlier.length }} {{ earlier.length === 1 ? 'предыдущее письмо' : earlier.length < 5 ? 'предыдущих письма' : 'предыдущих писем' }}
        </button>
        <template v-if="showEarlier">
          <MailMessageCard
            v-for="m in earlier" :key="m.id" :message="m"
            :collapsed="!opened.has(m.id)"
            @expand="opened = new Set([...opened, m.id])"
          />
        </template>
        <MailMessageCard v-if="latest" :message="latest" class="shadow-xs" />
        <p v-if="!latest" class="py-16 text-center text-sm text-muted-foreground">
          Писем в переписке не осталось
        </p>
      </div>
    </div>

    <!-- ответ -->
    <div v-if="!isTrash && !isSpam" class="border-t bg-background p-3">
      <MailReply :thread="thread" :to="replyTo" @sent="load()" />
    </div>

    <NewDealDialog v-model:open="dealOpen" :thread="thread" />
    <ClientPicker v-model:open="clientOpen" :initial="{ company: thread.contact_name }" @pick="pickClient" />
  </section>
</template>

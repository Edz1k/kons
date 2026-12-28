<script setup lang="ts">
import type { BotReply, BotSettings } from '~/composables/useBot'
import { cn } from '@brillex/shared/lib/utils'
import { AlertTriangle, ArrowLeft, Bot, MessageCircle, RefreshCw } from '@lucide/vue'
import { useIntervalFn } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { botApi, MODE_NAME } from '~/composables/useBot'
import { when } from '~/utils/crm'

/**
 * Чаты WhatsApp — окно Wazzup внутри CRM. Переписку, файлы, голосовые и шаблоны рисует сам Wazzup.
 * /chats — все чаты сотрудника; /chats?client=<id> — только переписка с клиентом (из сделки или карточки клиента).
 * /chats?bot=1 — бот WhatsApp: подсказки ответов, у руководителя ещё настройки и проверка бота.
 */
const route = useRoute()
const router = useRouter()
const crm = useCrmStore()
const session = useSessionStore()
const { status, configured, loadStatus, chatUrl, syncAll } = useWazzup()

const clientId = computed(() => Number(route.query.client) || null)
const url = ref('')
const error = ref('')
const syncing = ref(false)

async function load() {
  url.value = ''
  error.value = ''
  await loadStatus()
  if (!configured.value)
    return
  try {
    url.value = await chatUrl(clientId.value)
  }
  catch (e) {
    error.value = (e as Error).message
  }
}
watch(clientId, load, { immediate: true })
// ошибки доставки: при открытии «Чатов» — свежие, дальше раз в минуту
onMounted(() => loadStatus(true))
useIntervalFn(() => loadStatus(true), 60_000)

/** номера, которые сейчас не работают: Wazzup сам пишет причину в state */
const brokenChannels = computed(() => (status.value?.channels ?? []).filter(c => c.state !== 'active'))

// ── бот ────────────────────────────────────────────────────────────────
const botTab = computed(() => route.query.bot === '1')
const botSettings = ref<BotSettings | null>(null)
const botReplies = ref<BotReply[]>([])
const botError = ref('')
const pendingCount = computed(() => botReplies.value.filter(r => r.status === 'pending').length)

async function loadBot() {
  try {
    const [s, list] = await Promise.all([botApi.settings(), botApi.replies()])
    botSettings.value = s
    botReplies.value = list
    botError.value = ''
  }
  catch (e) {
    const message = (e as Error).message
    // расширение бота ещё не выложено на сервер
    botError.value = /doesn't exist|not found/i.test(message) ? 'Бот ещё не подключён на сервере' : message
  }
}
loadBot()
// новые подсказки появляются, пока менеджер на странице
useIntervalFn(loadBot, 20_000)
const setTab = (bot: boolean) => router.push({ path: '/chats', query: bot ? { bot: '1' } : {} })

async function sync() {
  syncing.value = true
  try {
    const r = await syncAll()
    toast.success(`Передано в Wazzup: сотрудников ${r.users}, клиентов ${r.contacts}`)
  }
  catch (e) {
    toast.error((e as Error).message)
  }
  finally {
    syncing.value = false
  }
}
</script>

<template>
  <div :class="cn('flex flex-col gap-3', 'h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom)-env(safe-area-inset-top))] lg:h-[calc(100dvh-8rem)]')">
    <div class="flex flex-wrap items-center gap-2">
      <Button v-if="clientId" type="button" variant="outline" size="sm" class="rounded-full" @click="router.push('/chats')">
        <ArrowLeft /> Все чаты
      </Button>
      <span v-if="clientId" class="truncate text-sm font-semibold">{{ crm.clientName(clientId) }}</span>
      <div v-else class="flex rounded-full border bg-background p-0.5">
        <button type="button" :class="cn('rounded-full px-3 py-1 text-sm font-semibold', !botTab && 'bg-foreground text-background')" @click="setTab(false)">
          Переписка
        </button>
        <button type="button" :class="cn('flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold', botTab && 'bg-foreground text-background')" @click="setTab(true)">
          <Bot class="size-4" /> Бот
          <span v-if="pendingCount" class="rounded-full bg-destructive px-1.5 text-[11px] text-white">{{ pendingCount }}</span>
        </button>
      </div>
      <small v-if="botTab && botSettings" class="text-xs text-muted-foreground">{{ MODE_NAME[botSettings.mode] }}</small>
      <Button v-if="session.isHead && configured && !botTab" type="button" variant="ghost" size="sm" class="ml-auto rounded-full" :disabled="syncing" @click="sync">
        <RefreshCw :class="syncing && 'animate-spin'" /> Передать сотрудников и клиентов в Wazzup
      </Button>
    </div>

    <p v-if="status?.delivery" class="flex items-start gap-2 rounded-2xl bg-destructive/10 p-3 text-sm text-destructive">
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>
        <b>Сообщения не доходят до клиентов.</b> WhatsApp отклоняет отправку
        ({{ status.delivery.failed }} за сутки, последнее — {{ when(status.delivery.at) }}): «{{ status.delivery.error }}».
        <template v-if="status.delivery.lastOk">Последний раз сообщение дошло {{ when(status.delivery.lastOk) }}.</template>
        Напишите в поддержку Wazzup и проверьте номер в WhatsApp Manager у Meta.
      </span>
    </p>
    <p v-for="c in brokenChannels" :key="c.channelId" class="flex items-start gap-2 rounded-2xl bg-warning/10 p-3 text-sm text-warning">
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>Номер {{ c.plainId }} ({{ c.transport }}) в Wazzup не работает: {{ c.state }}. Проверьте канал в кабинете Wazzup.</span>
    </p>

    <div v-if="botTab && !clientId" class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <p v-if="botError" class="rounded-2xl bg-destructive/10 p-4 text-sm text-destructive">
        {{ botError }}
      </p>
      <div v-else-if="botSettings" class="grid grid-cols-1 items-start gap-4 pb-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <BotReplies :replies="botReplies" @changed="loadBot" />
        <div v-if="session.isHead" class="min-w-0 space-y-4">
          <BotSettingsCard :settings="botSettings" @saved="s => (botSettings = s)" />
          <BotTest />
        </div>
      </div>
    </div>

    <div v-else class="relative min-h-0 flex-1 overflow-hidden rounded-2xl border bg-background">
      <iframe
        v-if="url" :key="url" :src="url" title="Чаты Wazzup"
        allow="microphone *; clipboard-write *" class="size-full border-0"
      />
      <div v-else class="grid size-full place-items-center p-6 text-center text-sm text-muted-foreground">
        <div class="max-w-sm space-y-3">
          <MessageCircle class="mx-auto size-8" />
          <template v-if="status && !configured">
            <b class="block text-foreground">Wazzup ещё не подключён</b>
            <p>Нужен ключ API Wazzup на сервере (WAZZUP_API_KEY). Пока кнопки WhatsApp открывают обычный WhatsApp.</p>
          </template>
          <template v-else-if="error">
            <b class="block text-foreground">Не удалось открыть чаты</b>
            <p>{{ error }}</p>
            <Button type="button" variant="outline" size="sm" class="rounded-full" @click="load">
              Попробовать ещё раз
            </Button>
          </template>
          <p v-else>
            Открываем чаты…
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  title: Чаты
</route>

<script setup lang="ts">
import { cn } from '@brillex/shared/lib/utils'
import { AlertTriangle, ArrowLeft, MessageCircle, RefreshCw } from '@lucide/vue'
import { toast } from 'vue-sonner'

/**
 * Чаты WhatsApp — окно Wazzup внутри CRM. Переписку, файлы, голосовые и шаблоны рисует сам Wazzup.
 * /chats — все чаты сотрудника; /chats?client=<id> — только переписка с клиентом (из сделки или карточки клиента).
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

/** номера, которые сейчас не работают: Wazzup сам пишет причину в state */
const brokenChannels = computed(() => (status.value?.channels ?? []).filter(c => c.state !== 'active'))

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
    <div v-if="clientId || session.isHead" class="flex flex-wrap items-center gap-2">
      <Button v-if="clientId" type="button" variant="outline" size="sm" class="rounded-full" @click="router.push('/chats')">
        <ArrowLeft /> Все чаты
      </Button>
      <span v-if="clientId" class="truncate text-sm font-semibold">{{ crm.clientName(clientId) }}</span>
      <Button v-if="session.isHead && configured" type="button" variant="ghost" size="sm" class="ml-auto rounded-full" :disabled="syncing" @click="sync">
        <RefreshCw :class="syncing && 'animate-spin'" /> Передать сотрудников и клиентов в Wazzup
      </Button>
    </div>

    <p v-for="c in brokenChannels" :key="c.channelId" class="flex items-start gap-2 rounded-2xl bg-warning/10 p-3 text-sm text-warning">
      <AlertTriangle class="mt-0.5 size-4 shrink-0" />
      <span>Номер {{ c.plainId }} ({{ c.transport }}) в Wazzup не работает: {{ c.state }}. Проверьте канал в кабинете Wazzup.</span>
    </p>

    <div class="relative min-h-0 flex-1 overflow-hidden rounded-2xl border bg-background">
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

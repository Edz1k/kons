<script setup lang="ts">
import type { BotReply } from '~/composables/useBot'
import { cn } from '@brillex/shared/lib/utils'
import { AlertTriangle, Bot, MessageCircle, Send, Sparkles, UserRoundCheck, X } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { botApi, PROVIDER_NAME } from '~/composables/useBot'
import { when } from '~/utils/crm'

/**
 * Подсказки бота: ответы, которые ждут менеджера (отправить / поправить / переписать / скрыть),
 * и последние ответы, которые бот отправил сам. Менеджер видит только чаты своих клиентов.
 */
const props = defineProps<{ replies: BotReply[] }>()
const emit = defineEmits<{ changed: [] }>()
const router = useRouter()
const crm = useCrmStore()

const drafts = reactive<Record<number, string>>({})
const asks = reactive<Record<number, string>>({})
const busy = ref<number | null>(null)

watch(() => props.replies, (list) => {
  for (const r of list) {
    if (r.status === 'pending' && drafts[r.id] === undefined)
      drafts[r.id] = r.answer ?? ''
  }
}, { immediate: true })

const pending = computed(() => props.replies.filter(r => r.status === 'pending'))
const done = computed(() => props.replies.filter(r => r.status !== 'pending').slice(0, 30))

const who = (r: BotReply) => r.contact_name || r.company_name || (r.client ? crm.clientName(r.client) : `+${r.chat_id}`)
const STATUS: Record<string, string> = { auto: 'Бот ответил сам', sent: 'Отправлено менеджером', failed: 'Бот не смог ответить' }

async function act(id: number, fn: () => Promise<unknown>, ok?: string) {
  busy.value = id
  try {
    await fn()
    if (ok)
      toast.success(ok)
    emit('changed')
  }
  catch (e) {
    toast.error((e as Error).message)
  }
  finally {
    busy.value = null
  }
}

const send = (r: BotReply) => act(r.id, () => botApi.send(r.id, drafts[r.id] ?? ''), 'Ответ отправлен в WhatsApp')
const dismiss = (r: BotReply) => act(r.id, () => botApi.dismiss(r.id))
function rewrite(r: BotReply) {
  return act(r.id, async () => {
    const res = await botApi.rewrite(r.id, asks[r.id] ?? '', drafts[r.id] ?? '')
    drafts[r.id] = res.answer
    asks[r.id] = ''
  })
}
const openChat = (r: BotReply) => router.push(r.client ? { path: '/chats', query: { client: r.client } } : '/chats')
</script>

<template>
  <section class="space-y-3">
    <h2 class="flex items-center gap-2 font-bold">
      <Sparkles class="size-5" /> Ждут ответа
      <Badge v-if="pending.length" class="rounded-full">
        {{ pending.length }}
      </Badge>
    </h2>

    <p v-if="!pending.length" class="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">
      Подсказок нет. Когда клиент напишет в WhatsApp, бот подготовит ответ здесь.
    </p>

    <article v-for="r in pending" :key="r.id" class="min-w-0 space-y-2.5 rounded-2xl border bg-background p-4">
      <div class="flex min-w-0 items-center gap-2 text-sm">
        <b class="truncate">{{ who(r) }}</b>
        <small class="shrink-0 text-xs text-muted-foreground">{{ when(r.created_at) }}</small>
        <Button type="button" variant="ghost" size="sm" class="ml-auto shrink-0" @click="openChat(r)">
          <MessageCircle /> Чат
        </Button>
      </div>
      <p class="rounded-xl bg-muted px-3 py-2 text-sm break-words whitespace-pre-line">
        {{ r.question }}
      </p>
      <p v-if="r.handoff" class="flex items-start gap-1.5 text-xs font-semibold text-warning">
        <UserRoundCheck class="mt-0.5 size-3.5 shrink-0" /> Нужен менеджер{{ r.reason ? `: ${r.reason}` : '' }}
      </p>
      <Textarea v-model="drafts[r.id]" rows="4" class="text-sm" />
      <div class="flex flex-wrap gap-2">
        <Input v-model="asks[r.id]" class="h-9 min-w-40 flex-1 text-sm" placeholder="Как переписать: короче, предложи синий…" @keydown.enter.prevent="rewrite(r)" />
        <Button type="button" variant="outline" size="sm" class="h-9" :disabled="busy === r.id" @click="rewrite(r)">
          <Sparkles /> Переписать
        </Button>
      </div>
      <div class="flex items-center gap-2">
        <small class="text-[10px] text-muted-foreground">{{ PROVIDER_NAME[r.provider] }} · {{ r.model }}</small>
        <Button type="button" variant="ghost" size="sm" class="ml-auto" :disabled="busy === r.id" @click="dismiss(r)">
          <X /> Скрыть
        </Button>
        <Button type="button" size="sm" :disabled="busy === r.id || !drafts[r.id]?.trim()" @click="send(r)">
          <Send /> Отправить
        </Button>
      </div>
    </article>

    <template v-if="done.length">
      <h2 class="flex items-center gap-2 pt-2 font-bold">
        <Bot class="size-5" /> Последние ответы
      </h2>
      <ul class="divide-y rounded-2xl border bg-background">
        <li v-for="r in done" :key="r.id" class="min-w-0 space-y-1 px-4 py-3 text-sm">
          <div class="flex min-w-0 items-center gap-2">
            <b class="truncate">{{ who(r) }}</b>
            <span :class="cn('shrink-0 text-xs', r.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')">{{ STATUS[r.status] }} · {{ when(r.sent_at ?? r.created_at) }}</span>
          </div>
          <p class="line-clamp-2 break-words text-muted-foreground">
            {{ r.question }}
          </p>
          <p v-if="r.answer" class="line-clamp-3 break-words whitespace-pre-line">
            {{ r.answer }}
          </p>
          <p v-if="r.status === 'failed'" class="flex items-start gap-1.5 text-xs text-destructive">
            <AlertTriangle class="mt-0.5 size-3.5 shrink-0" /> {{ r.error }}
          </p>
          <p v-else-if="r.handoff" class="flex items-start gap-1.5 text-xs font-semibold text-warning">
            <UserRoundCheck class="mt-0.5 size-3.5 shrink-0" /> Передал менеджеру{{ r.reason ? `: ${r.reason}` : '' }}
          </p>
        </li>
      </ul>
    </template>
  </section>
</template>

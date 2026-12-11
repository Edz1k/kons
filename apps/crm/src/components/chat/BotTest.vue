<script setup lang="ts">
import type { BotProvider } from '~/composables/useBot'
import { cn } from '@brillex/shared/lib/utils'
import { FlaskConical, Send, UserRoundCheck } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { botApi, PROVIDER_NAME } from '~/composables/useBot'

/**
 * Проверка бота без WhatsApp: руководитель пишет как клиент и видит, что ответил бы бот.
 * Никому ничего не отправляется. Нейросеть и модель — из сохранённых настроек.
 */
const messages = ref<{ role: 'user' | 'assistant', content: string, handoff?: boolean, reason?: string, by?: string }[]>([])
const text = ref('')
const busy = ref(false)

async function sendTest() {
  const content = text.value.trim()
  if (!content || busy.value)
    return
  messages.value.push({ role: 'user', content })
  text.value = ''
  busy.value = true
  try {
    const r = await botApi.test(messages.value.map(m => ({ role: m.role, content: m.content })))
    messages.value.push({ role: 'assistant', content: r.reply, handoff: r.handoff, reason: r.reason, by: `${PROVIDER_NAME[r.provider as BotProvider]} · ${r.model}` })
  }
  catch (e) {
    toast.error((e as Error).message)
    messages.value.pop()
    text.value = content
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-3 rounded-2xl border bg-background p-4">
    <div class="flex items-center gap-2">
      <h2 class="flex items-center gap-2 font-bold">
        <FlaskConical class="size-5" /> Проверить бота
      </h2>
      <Button v-if="messages.length" type="button" variant="ghost" size="sm" class="ml-auto" @click="messages = []">
        Очистить
      </Button>
    </div>
    <p class="text-xs text-muted-foreground">
      Напишите как клиент — бот ответит здесь. В WhatsApp ничего не уходит. Сначала сохраните настройки.
    </p>

    <div v-if="messages.length" class="space-y-2 rounded-xl bg-muted/50 p-3">
      <div v-for="(m, i) in messages" :key="i" :class="cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')">
        <div :class="cn('max-w-[85%] rounded-2xl px-3 py-2 text-sm whitespace-pre-line', m.role === 'user' ? 'bg-primary text-primary-foreground' : 'border bg-background')">
          {{ m.content }}
          <span v-if="m.handoff" class="mt-1.5 flex items-start gap-1 text-xs font-semibold text-warning">
            <UserRoundCheck class="mt-0.5 size-3.5 shrink-0" /> Позовёт менеджера{{ m.reason ? `: ${m.reason}` : '' }}
          </span>
          <small v-if="m.by" class="mt-1 block text-[10px] text-muted-foreground">{{ m.by }}</small>
        </div>
      </div>
      <p v-if="busy" class="text-xs text-muted-foreground">
        Бот думает…
      </p>
    </div>

    <form class="flex gap-2" @submit.prevent="sendTest">
      <Input v-model="text" class="h-11" placeholder="Например: есть термобутылки чёрные? нужно 50 шт" :disabled="busy" />
      <Button type="submit" size="icon" class="size-11 shrink-0" :disabled="busy || !text.trim()">
        <Send />
      </Button>
    </form>
  </section>
</template>

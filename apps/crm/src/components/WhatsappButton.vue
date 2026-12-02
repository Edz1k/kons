<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { MessageCircle } from '@lucide/vue'
import { whatsappHref } from '~/utils/crm'

/**
 * Кнопка WhatsApp. Wazzup подключён и клиент известен — переписка открывается в CRM (/chats?client=<id>),
 * иначе — обычный WhatsApp по номеру (wa.me).
 */
const props = defineProps<{
  client?: number | null
  phone?: string | null
  variant?: 'outline' | 'ghost'
  class?: HTMLAttributes['class']
}>()

const { configured, loadStatus } = useWazzup()
loadStatus()

const wa = computed(() => whatsappHref(props.phone))
const inCrm = computed(() => configured.value && Boolean(props.client) && Boolean(wa.value))
</script>

<template>
  <Button
    v-if="inCrm" as-child :variant="variant ?? 'outline'" size="icon"
    class="rounded-full text-success" :class="[props.class]" aria-label="Чат WhatsApp в CRM"
  >
    <RouterLink :to="{ path: '/chats', query: { client } }">
      <MessageCircle />
    </RouterLink>
  </Button>
  <Button
    v-else-if="wa" as="a" :href="wa" target="_blank" rel="noopener" :variant="variant ?? 'outline'" size="icon"
    class="rounded-full text-success" :class="[props.class]" aria-label="WhatsApp"
  >
    <MessageCircle />
  </Button>
</template>

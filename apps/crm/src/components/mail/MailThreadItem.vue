<script setup lang="ts">
import type { MailThread } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { CornerUpLeft, Paperclip } from '@lucide/vue'
import { mailDate } from '~/utils/mail'

/** Строка списка писем: кто, когда, тема, начало последнего письма, чья переписка. */
const props = defineProps<{ thread: MailThread, selected?: boolean }>()
defineEmits<{ select: [] }>()

const crm = useCrmStore()
const session = useSessionStore()

const title = computed(() => (props.thread.client ? crm.clientName(props.thread.client) : null) || props.thread.contact_name || props.thread.contact_email || 'Без адреса')
const unread = computed(() => props.thread.unread > 0)
const owner = computed(() => !props.thread.manager ? 'ничья' : props.thread.manager === session.me?.id ? 'ваша' : crm.staffName(props.thread.manager))
</script>

<template>
  <button
    type="button"
    :class="cn(
      'relative flex w-full items-start gap-3 rounded-xl border border-transparent p-3 text-left transition-colors',
      selected ? 'border-border bg-muted' : 'hover:bg-muted/50',
    )"
    @click="$emit('select')"
  >
    <span v-if="unread" class="absolute top-1/2 left-1 size-1.5 -translate-y-1/2 rounded-full bg-primary" aria-label="Не прочитано" />
    <MailAvatar :name="thread.contact_name || title" :email="thread.contact_email" />
    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
      <span class="flex items-center gap-2">
        <span :class="cn('min-w-0 flex-1 truncate text-sm', unread ? 'font-bold text-foreground' : 'font-medium text-foreground/80')">{{ title }}</span>
        <Paperclip v-if="thread.has_attachments" class="size-3.5 shrink-0 text-muted-foreground" />
        <span :class="cn('shrink-0 text-[11px] tabular-nums', unread ? 'font-semibold text-primary' : 'text-muted-foreground')">{{ mailDate(thread.last_date) }}</span>
      </span>
      <span :class="cn('truncate text-xs', unread ? 'font-semibold text-foreground' : 'text-foreground/75')">
        {{ thread.subject || 'Без темы' }}
        <span v-if="thread.message_count > 1" class="font-normal text-muted-foreground">({{ thread.message_count }})</span>
      </span>
      <span class="flex items-center gap-1 text-[11px] leading-relaxed text-muted-foreground">
        <CornerUpLeft v-if="thread.last_direction === 'out'" class="size-3 shrink-0" />
        <span class="line-clamp-1 flex-1">{{ thread.snippet || '…' }}</span>
        <span :class="cn('ml-1 shrink-0 rounded-full px-1.5 text-[10px] font-semibold', !thread.manager ? 'bg-warning/15 text-warning' : thread.manager === session.me?.id ? 'bg-primary/10 text-primary' : 'bg-muted')">{{ owner }}</span>
      </span>
    </span>
  </button>
</template>

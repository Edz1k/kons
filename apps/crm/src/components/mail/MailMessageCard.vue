<script setup lang="ts">
import type { MailMessage } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Download, FileText } from '@lucide/vue'
import { accessToken } from '~/api/directus'
import { attachmentUrl, fileSize, mailDateFull } from '~/utils/mail'

/** Одно письмо в переписке: от кого, кому, когда, текст и вложения. Свёрнутое — одна строка с началом текста. */
const props = defineProps<{ message: MailMessage, collapsed?: boolean, plain?: boolean }>()
defineEmits<{ expand: [] }>()

const crm = useCrmStore()
const token = ref<string | null>(null)
onMounted(async () => {
  token.value = await accessToken()
})

const out = computed(() => props.message.direction === 'out')
const who = computed(() => out.value
  ? (props.message.sent_by ? `${crm.staffName(props.message.sent_by)} · Brillex` : (props.message.from_name || 'Brillex'))
  : (props.message.from_name || props.message.from_email || 'Без имени'))
const recipients = computed(() => [...(props.message.to_list ?? []), ...(props.message.cc_list ?? [])].map(a => a.name ? `${a.name} <${a.address}>` : a.address).join(', '))
const files = computed(() => (props.message.attachments ?? []).filter(a => !a.inline || !a.cid))
</script>

<template>
  <article :class="cn(plain ? 'px-1' : 'rounded-2xl border bg-background p-4', collapsed && 'cursor-pointer hover:bg-muted/40')" @click="collapsed && $emit('expand')">
    <header class="flex items-start gap-3" :class="collapsed ? '' : 'mb-4'">
      <MailAvatar :name="out ? 'Brillex' : who" :email="out ? 'brillex' : message.from_email" class="size-9" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center justify-between gap-2">
          <span class="truncate text-sm font-semibold">{{ who }}</span>
          <time class="shrink-0 text-xs text-muted-foreground">{{ mailDateFull(message.date) }}</time>
        </div>
        <p v-if="collapsed" class="truncate text-xs text-muted-foreground">
          {{ message.snippet }}
        </p>
        <p v-else class="truncate text-xs text-muted-foreground">
          <template v-if="!out">
            {{ message.from_email }} ·
          </template>
          кому: {{ recipients || '—' }}
        </p>
      </div>
    </header>

    <template v-if="!collapsed">
      <MailBody :message="message" />
      <div v-if="files.length" class="mt-4 flex flex-wrap gap-2">
        <a
          v-for="f in files" :key="f.part"
          :href="attachmentUrl(message.id, f.part, token)"
          class="group flex max-w-64 items-center gap-2.5 rounded-xl border bg-muted/30 p-2 pr-3 text-left hover:border-foreground/30"
          @click.stop
        >
          <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-background"><FileText class="size-4 text-muted-foreground" /></span>
          <span class="min-w-0">
            <b class="block truncate text-xs">{{ f.filename }}</b>
            <small class="text-[11px] text-muted-foreground">{{ fileSize(f.size) }}</small>
          </span>
          <Download class="ml-1 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
        </a>
      </div>
    </template>
  </article>
</template>

<script setup lang="ts">
import type { MailFile } from '~/composables/useMailFiles'
import { cn } from '@brillex/shared/lib/utils'
import { FileText, Loader2, X } from '@lucide/vue'
import { fileSize } from '~/utils/mail'

/** Выбранные вложения письма: имя, размер, загрузка, удалить. */
defineProps<{ files: MailFile[] }>()
defineEmits<{ remove: [key: string] }>()
</script>

<template>
  <ul v-if="files.length" class="flex flex-wrap gap-1.5">
    <li
      v-for="f in files" :key="f.key"
      :class="cn('flex max-w-56 items-center gap-1.5 rounded-lg border bg-background py-1 pr-1 pl-2 text-xs', f.error && 'border-destructive/40 text-destructive')"
    >
      <Loader2 v-if="!f.id && !f.error" class="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      <FileText v-else class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="truncate font-medium">{{ f.name }}</span>
      <span class="shrink-0 text-muted-foreground">{{ fileSize(f.size) }}</span>
      <button type="button" class="grid size-5 shrink-0 place-items-center rounded-md hover:bg-muted" aria-label="Убрать вложение" @click="$emit('remove', f.key)">
        <X class="size-3.5" />
      </button>
    </li>
  </ul>
</template>

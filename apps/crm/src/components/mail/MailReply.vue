<script setup lang="ts">
import type { MailThread } from '~/types/crm'
import { Loader2, Paperclip, SendHorizontal } from '@lucide/vue'
import { toast } from 'vue-sonner'

/**
 * Ответ в переписку (снизу экрана письма, как в почтовых клиентах).
 * Подпись менеджера и цитата прошлого письма добавятся на сервере. Ctrl/⌘ + Enter — отправить.
 */
const props = defineProps<{ thread: MailThread, to: string | null }>()
const emit = defineEmits<{ sent: [] }>()

const { send } = useMail()
const { files, busy: uploading, add, remove, ids, clear } = useMailFiles()
const text = ref('')
const sending = ref(false)
const picker = ref<HTMLInputElement | null>(null)

// другая переписка — черновик не тащим
watch(() => props.thread.id, () => {
  text.value = ''
  clear()
})

async function submit() {
  if (!text.value.trim() || !props.to || sending.value || uploading.value)
    return
  sending.value = true
  try {
    await send({ thread: props.thread.id, to: [props.to], text: text.value, files: ids() })
    toast.success('Письмо отправлено')
    text.value = ''
    clear()
    emit('sent')
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    sending.value = false
  }
}
</script>

<template>
  <form class="overflow-hidden rounded-2xl border bg-muted/30 focus-within:border-foreground/30" @submit.prevent="submit">
    <Textarea
      v-model="text"
      class="max-h-48 min-h-20 resize-none rounded-none border-0 bg-transparent px-4 py-3 text-sm shadow-none focus-visible:ring-0"
      :placeholder="to ? `Ответ для ${to}…` : 'Не знаем, кому отвечать — напишите новое письмо'"
      :disabled="!to"
      @keydown.enter.meta.prevent="submit"
      @keydown.enter.ctrl.prevent="submit"
    />
    <div v-if="files.length" class="px-3 pb-2">
      <MailFileChips :files="files" @remove="remove" />
    </div>
    <div class="flex items-center gap-2 border-t bg-background/60 px-3 py-2">
      <input ref="picker" type="file" multiple class="hidden" @change="(e) => { add((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = '' }">
      <Button type="button" variant="ghost" size="icon" class="rounded-full" aria-label="Прикрепить файл" title="Прикрепить файл" :disabled="!to" @click="picker?.click()">
        <Paperclip />
      </Button>
      <span class="hidden text-xs text-muted-foreground sm:inline">Подпись и цитата добавятся сами · Ctrl+Enter — отправить</span>
      <Button type="submit" size="sm" class="ml-auto gap-1.5 rounded-full px-4" :disabled="!text.trim() || !to || sending || uploading">
        <Loader2 v-if="sending" class="animate-spin" />
        <SendHorizontal v-else />
        Отправить
      </Button>
    </div>
  </form>
</template>

<script setup lang="ts">
import type { Client } from '~/types/crm'
import { Loader2, Paperclip, SendHorizontal, UserRound } from '@lucide/vue'
import { toast } from 'vue-sonner'

/**
 * Новое письмо от zakaz@brillex.kz. Получателя можно взять из карточки клиента —
 * тогда переписка сразу привяжется к клиенту (и к сделке, если пишем из сделки).
 */
const props = defineProps<{ initial?: { client?: number | null, deal?: number | null, to?: string | null, subject?: string | null } }>()
const emit = defineEmits<{ sent: [thread: number] }>()
const open = defineModel<boolean>('open', { required: true })

const crm = useCrmStore()
const { send, patchThread } = useMail()
const { files, busy: uploading, add, remove, ids, clear } = useMailFiles()

const form = reactive({ to: '', subject: '', text: '', client: null as number | null })
const pickerOpen = ref(false)
const sending = ref(false)
const picker = ref<HTMLInputElement | null>(null)

const firstEmail = (s: string | null | undefined) => String(s ?? '').split(/[\s,;]+/).find(x => x.includes('@')) ?? ''

watch(open, (v) => {
  if (!v)
    return
  const client = props.initial?.client ? crm.clientById.get(props.initial.client) ?? null : null
  Object.assign(form, {
    to: props.initial?.to ?? firstEmail(client?.email),
    subject: props.initial?.subject ?? '',
    text: '',
    client: client?.id ?? null,
  })
  clear()
}, { immediate: true })

const client = computed(() => (form.client ? crm.clientById.get(form.client) ?? null : null))

function pick(c: Client) {
  form.client = c.id
  const email = firstEmail(c.email)
  if (email)
    form.to = email
  else
    toast.warning('В карточке клиента нет email — впишите адрес вручную')
}

async function submit() {
  if (sending.value || uploading.value)
    return
  sending.value = true
  try {
    const to = form.to.split(/[\s,;]+/).filter(Boolean)
    const thread = await send({ to, subject: form.subject.trim(), text: form.text, files: ids(), client: form.client })
    if (props.initial?.deal)
      await patchThread(thread, { deal: props.initial.deal }).catch(() => {})
    toast.success('Письмо отправлено')
    open.value = false
    emit('sent', thread)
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
  <Dialog v-model:open="open">
    <DialogContent class="gap-3 sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Новое письмо</DialogTitle>
        <DialogDescription>От zakaz@brillex.kz · подпись добавится сама</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="submit">
        <button type="button" class="flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left hover:border-foreground/30" @click="pickerOpen = true">
          <span class="grid size-9 shrink-0 place-items-center rounded-full bg-muted"><UserRound class="size-4.5 text-muted-foreground" /></span>
          <span class="min-w-0 flex-1">
            <b class="block truncate text-sm">{{ client?.company_name || 'Клиент — не обязательно' }}</b>
            <small class="block truncate text-xs text-muted-foreground">{{ client ? 'Переписка привяжется к клиенту' : 'Выберите, чтобы подставить email и привязать переписку' }}</small>
          </span>
        </button>
        <Input v-model="form.to" class="h-11" type="text" inputmode="email" autocomplete="off" placeholder="Кому: адрес или несколько через запятую" required />
        <Input v-model="form.subject" class="h-11" maxlength="250" placeholder="Тема" />
        <Textarea v-model="form.text" class="min-h-40 text-sm" placeholder="Текст письма" required @keydown.enter.meta.prevent="submit" @keydown.enter.ctrl.prevent="submit" />
        <MailFileChips :files="files" @remove="remove" />
        <DialogFooter class="items-center gap-2 sm:justify-between">
          <div>
            <input ref="picker" type="file" multiple class="hidden" @change="(e) => { add((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = '' }">
            <Button type="button" variant="outline" class="rounded-full" @click="picker?.click()">
              <Paperclip /> Прикрепить
            </Button>
          </div>
          <div class="flex gap-2">
            <Button type="button" variant="ghost" @click="open = false">
              Отмена
            </Button>
            <Button type="submit" class="gap-1.5 rounded-full px-5" :disabled="sending || uploading || !form.to.trim() || !form.text.trim()">
              <Loader2 v-if="sending" class="animate-spin" />
              <SendHorizontal v-else />
              Отправить
            </Button>
          </div>
        </DialogFooter>
      </form>
      <ClientPicker v-model:open="pickerOpen" @pick="pick" />
    </DialogContent>
  </Dialog>
</template>

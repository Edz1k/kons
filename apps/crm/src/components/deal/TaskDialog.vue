<script setup lang="ts">
import type { Deal } from '~/types/crm'
import { Loader2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { taskWhen } from '~/utils/crm'

/**
 * Новая задача по сделке: что сделать, дата и время. В это время придёт напоминание (расширение crm-tasks).
 * Открывается и с доски сделок (кнопка «Задача» на карточке), и из самой сделки.
 * Руководитель выбирает, кому напомнить (по умолчанию — менеджеру сделки); менеджер ставит себе.
 */
const props = defineProps<{ deal: Deal }>()
const emit = defineEmits<{ saved: [] }>()
const open = defineModel<boolean>('open', { default: false })

const session = useSessionStore()
const crm = useCrmStore()

const busy = ref(false)
const form = reactive({ date: '', time: '', text: '', assignee: '' })

const pad = (n: number) => String(n).padStart(2, '0')
const dateOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const timeOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const assignees = computed(() => [...new Set([props.deal.manager, ...crm.managers.map(u => u.id)].filter((id): id is string => Boolean(id)))])

// каждый раз — чистая форма: через час, ровно в начале часа
watch(open, (v) => {
  if (!v)
    return
  const d = new Date(Date.now() + 60 * 60 * 1000)
  d.setMinutes(0, 0, 0)
  Object.assign(form, { date: dateOf(d), time: timeOf(d), text: '', assignee: props.deal.manager ?? session.me?.id ?? '' })
})

function quick(kind: 'hour' | 'tomorrow' | 'monday') {
  const d = new Date()
  if (kind === 'hour') {
    d.setTime(Date.now() + 60 * 60 * 1000)
  }
  else {
    d.setDate(d.getDate() + (kind === 'tomorrow' ? 1 : ((8 - d.getDay()) % 7 || 7)))
    d.setHours(10, 0, 0, 0)
  }
  Object.assign(form, { date: dateOf(d), time: timeOf(d) })
}

async function save() {
  const due = new Date(`${form.date}T${form.time || '10:00'}`)
  if (!form.text.trim())
    return toast.error('Напишите, что нужно сделать')
  if (Number.isNaN(due.getTime()))
    return toast.error('Укажите дату и время')
  busy.value = true
  try {
    await api('/items/crm_tasks', {
      method: 'POST',
      body: { deal: props.deal.id, text: form.text.trim(), due_at: due.toISOString(), ...(session.isHead && form.assignee ? { assignee: form.assignee } : {}) },
    })
    open.value = false
    toast.success(`Задача на ${taskWhen(due.toISOString())} — напомним`)
    await crm.loadTasks().catch(() => {})
    emit('saved')
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Задача по сделке №{{ deal.number }}</DialogTitle>
        <DialogDescription>{{ deal.title || crm.clientName(deal.client) }} · в назначенное время придёт напоминание</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <Textarea v-model="form.text" maxlength="500" rows="3" placeholder="Что сделать: «позвонить, уточнить макет»" autofocus />
        <div class="grid grid-cols-2 gap-2">
          <label class="min-w-0 space-y-1">
            <span class="text-[11px] font-semibold text-muted-foreground uppercase">Дата</span>
            <Input v-model="form.date" type="date" class="h-11" required />
          </label>
          <label class="min-w-0 space-y-1">
            <span class="text-[11px] font-semibold text-muted-foreground uppercase">Время</span>
            <Input v-model="form.time" type="time" class="h-11" required />
          </label>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <Button type="button" variant="outline" size="sm" class="rounded-full" @click="quick('hour')">
            Через час
          </Button>
          <Button type="button" variant="outline" size="sm" class="rounded-full" @click="quick('tomorrow')">
            Завтра в 10:00
          </Button>
          <Button type="button" variant="outline" size="sm" class="rounded-full" @click="quick('monday')">
            В понедельник
          </Button>
        </div>
        <label v-if="session.isHead" class="block space-y-1">
          <span class="text-[11px] font-semibold text-muted-foreground uppercase">Кому напомнить</span>
          <Select v-model="form.assignee">
            <SelectTrigger class="h-11 w-full"><SelectValue placeholder="Выберите сотрудника" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="id in assignees" :key="id" :value="id">{{ id === session.me?.id ? 'Себе' : crm.staffName(id) }}</SelectItem>
            </SelectContent>
          </Select>
        </label>
        <Button type="submit" class="h-11 w-full" :disabled="busy">
          <Loader2 v-if="busy" class="animate-spin" /> Поставить задачу
        </Button>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import type { Deal, Task } from '~/types/crm'
import { AlarmClock, Plus, Trash2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { taskLate, taskWhen } from '~/utils/crm'

/**
 * Задачи по сделке — напоминание себе: «позвонить 12 декабря в 15:00».
 * В назначенное время ответственному приходит уведомление (расширение crm-tasks).
 * Менеджер ставит задачи в своей сделке себе; руководитель — в любой и кому угодно.
 */
const props = defineProps<{ deal: Deal, readonly?: boolean }>()

const session = useSessionStore()
const crm = useCrmStore()
const { confirm } = useConfirm()

const tasks = ref<Task[]>([])
const open = ref(false)

const active = computed(() => tasks.value.filter(t => !t.done_at))
const done = computed(() => tasks.value.filter(t => t.done_at).slice(0, 5))
/** отметить и удалить может тот, кому задача, и руководитель (так же решает сервер) */
const canTouch = (t: Task) => session.isHead || t.assignee === session.me?.id

async function load() {
  tasks.value = await api<Task[]>('/items/crm_tasks', {
    query: { fields: 'id,deal,text,due_at,assignee,done_at', filter: JSON.stringify({ deal: { _eq: props.deal.id } }), sort: 'due_at', limit: 100 },
  }).catch(() => [])
}
watch(() => props.deal.id, load, { immediate: true })
// задачу поставили с доски или пришло живое обновление — перечитываем
watch(() => crm.tasks.filter(t => t.deal === props.deal.id).map(t => `${t.id}:${t.due_at}`).join(), load)

async function toggle(t: Task) {
  try {
    await api(`/items/crm_tasks/${t.id}`, { method: 'PATCH', body: { done_at: t.done_at ? null : new Date().toISOString() } })
    await Promise.all([load(), crm.loadTasks().catch(() => {})])
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}

async function remove(t: Task) {
  if (!(await confirm({ title: 'Удалить задачу?', description: t.text, action: 'Удалить', danger: true })))
    return
  try {
    await api(`/items/crm_tasks/${t.id}`, { method: 'DELETE' })
    await Promise.all([load(), crm.loadTasks().catch(() => {})])
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}
</script>

<template>
  <section class="space-y-2">
    <h3 class="flex items-center text-xs font-bold tracking-wide text-muted-foreground uppercase">
      Задачи
      <Button v-if="!props.readonly" type="button" variant="ghost" size="sm" class="ml-auto h-8 gap-1.5 rounded-full normal-case" @click="open = true">
        <Plus /> Задача
      </Button>
    </h3>

    <ul v-if="tasks.length" class="divide-y rounded-2xl border bg-background">
      <li v-for="t in [...active, ...done]" :key="t.id" class="flex items-start gap-3 p-3">
        <input
          type="checkbox" :checked="Boolean(t.done_at)" :disabled="!canTouch(t)" class="mt-0.5 size-5 shrink-0 accent-foreground"
          :aria-label="t.done_at ? 'Вернуть в работу' : 'Выполнена'" @change="toggle(t)"
        >
        <span class="min-w-0 flex-1">
          <span class="block text-sm break-words whitespace-pre-line" :class="t.done_at && 'text-muted-foreground line-through'">{{ t.text }}</span>
          <small class="flex items-center gap-1 text-xs" :class="taskLate(t) ? 'font-semibold text-destructive' : 'text-muted-foreground'">
            <AlarmClock class="size-3" /> {{ taskWhen(t.due_at) }}<template v-if="taskLate(t)"> · просрочена</template>
            <template v-if="t.assignee && t.assignee !== session.me?.id"> · {{ crm.staffName(t.assignee) }}</template>
          </small>
        </span>
        <Button v-if="canTouch(t)" type="button" variant="ghost" size="icon" class="size-8 shrink-0 rounded-full text-muted-foreground" aria-label="Удалить задачу" @click="remove(t)">
          <Trash2 />
        </Button>
      </li>
    </ul>
    <p v-else class="rounded-2xl border border-dashed p-3 text-xs text-muted-foreground">
      Задач нет. {{ props.readonly ? '' : 'Поставьте себе напоминание: что сделать и когда.' }}
    </p>

    <TaskDialog v-model:open="open" :deal="deal" @saved="load" />
  </section>
</template>

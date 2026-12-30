<script setup lang="ts">
import type { SalaryDept, SalaryPerson } from '~/composables/useSalary'
import { toast } from 'vue-sonner'

/** Кому платим: имя и где работает. Сотрудников CRM подсказываем, но добавить можно любого. */
const props = defineProps<{ person: SalaryPerson | null, suggestions: string[], dept: SalaryDept | null }>()
const emit = defineEmits<{ saved: [] }>()
const open = defineModel<boolean>('open', { required: true })

const busy = ref(false)
const name = ref('')
const dept = ref<SalaryDept | null>(null)
watch(open, (v) => {
  if (!v)
    return
  name.value = props.person?.name ?? ''
  // на странице уже выбрали «Цех» — значит, и добавляют в цех
  dept.value = props.person?.dept ?? props.dept
})

async function save() {
  if (busy.value)
    return
  if (!dept.value)
    return void toast.error('Выберите: офис или цех')
  busy.value = true
  try {
    await salaryApi.savePerson(props.person?.id ?? null, { name: name.value, dept: dept.value })
    emit('saved')
    open.value = false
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
    <DialogContent class="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>{{ person ? 'Изменить' : 'Добавить человека' }}</DialogTitle>
        <DialogDescription>Доступа в CRM это не даёт, только запись для зарплаты</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <div v-if="!person && suggestions.length" class="flex flex-wrap gap-2" role="group" aria-label="Сотрудники CRM">
          <button
            v-for="s in suggestions" :key="s" type="button" class="h-10 rounded-full border px-4 text-sm font-semibold"
            :class="name === s ? 'border-primary bg-primary text-primary-foreground' : 'bg-background'" :aria-pressed="name === s" @click="name = s"
          >
            {{ s }}
          </button>
        </div>
        <Input v-model="name" class="h-11" maxlength="100" placeholder="Имя" aria-label="Имя" required />
        <div class="grid grid-cols-2 gap-2" role="group" aria-label="Где работает">
          <button
            v-for="d in SALARY_DEPTS" :key="d.id" type="button" class="h-11 rounded-lg border text-sm font-semibold"
            :class="dept === d.id ? 'border-foreground bg-foreground text-background' : 'bg-background'" :aria-pressed="dept === d.id" @click="dept = d.id"
          >
            {{ d.name }}
          </button>
        </div>
        <Button type="submit" class="h-11 w-full" :disabled="busy">
          {{ person ? 'Сохранить' : 'Добавить' }}
        </Button>
      </form>
    </DialogContent>
  </Dialog>
</template>

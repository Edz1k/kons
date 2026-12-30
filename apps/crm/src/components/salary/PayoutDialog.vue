<script setup lang="ts">
import type { SalaryPayout, SalaryPerson } from '~/composables/useSalary'
import { toast } from 'vue-sonner'
import { today } from '~/utils/crm'

/** Выдали деньги: новая запись или правка. CRM деньги не переводит, только записывает. */
const props = defineProps<{ person: SalaryPerson | null, payout: SalaryPayout | null }>()
const emit = defineEmits<{ saved: [day: string] }>()
const open = defineModel<boolean>('open', { required: true })

const busy = ref(false)
const form = reactive({ amount: '', day: '', note: '' })
let key = ''

watch(open, (v) => {
  if (!v)
    return
  key = crypto.randomUUID()
  Object.assign(form, { amount: props.payout ? String(props.payout.amount) : '', day: props.payout?.paid_on ?? today(), note: props.payout?.note ?? '' })
})

async function save() {
  if (busy.value || !props.person)
    return
  const amount = Number(String(form.amount).replace(/\s/g, '').replace(',', '.'))
  if (!(amount > 0))
    return void toast.error('Проверьте сумму')
  busy.value = true
  try {
    await salaryApi.savePayout(props.payout?.id ?? null, { person: props.person.id, amount, paid_on: form.day, note: form.note, key })
    toast.success('Записано')
    emit('saved', form.day)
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
        <DialogTitle>{{ payout ? 'Изменить выплату' : 'Выдали деньги' }}</DialogTitle>
        <DialogDescription>{{ person?.name }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-3" @submit.prevent="save">
        <label class="block space-y-1 text-sm font-semibold">
          Сумма, ₸
          <Input v-model="form.amount" class="h-11" inputmode="decimal" maxlength="15" placeholder="150 000" required />
        </label>
        <label class="block space-y-1 text-sm font-semibold">
          Когда выдали
          <Input v-model="form.day" type="date" class="h-11" :max="today()" required />
        </label>
        <label class="block space-y-1 text-sm font-semibold">
          За что
          <Input v-model="form.note" class="h-11" maxlength="300" placeholder="Аванс, зарплата, премия" />
        </label>
        <Button type="submit" class="h-11 w-full" :disabled="busy">
          {{ busy ? 'Записываем…' : 'Записать' }}
        </Button>
      </form>
    </DialogContent>
  </Dialog>
</template>

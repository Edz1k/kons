<script setup lang="ts">
import { balance, money, today } from '~/utils/crm'

/** Сделку закрывают, а клиент не доплатил: оплатил всё (одно нажатие), внести часть или закрыть с долгом. */
const { deal, answer } = useCloseDeal()
const { addPayment } = useDealActions()

const paying = ref(false)
const busy = ref(false)
const debt = ref(0)
const form = reactive({ amount: '', paid_on: today(), note: '' })

watch(deal, (d) => {
  if (!d)
    return
  paying.value = false
  debt.value = balance(d)
  Object.assign(form, { amount: '', paid_on: today(), note: '' })
})

const amount = computed(() => Number(String(form.amount).replace(/\s/g, '').replace(',', '.')) || 0)
const rest = computed(() => Math.round(debt.value - amount.value))

async function pay(sum: number, note = '') {
  const id = deal.value?.id
  if (!id || busy.value || !(sum > 0))
    return
  busy.value = true
  const saved = await addPayment(id, { amount: sum, paid_on: form.paid_on, note })
  busy.value = false
  // не сохранилось — окно остаётся, ошибку уже показали; сделку без оплаты не закрываем
  if (saved !== null)
    answer(true)
}

function onOpenChange(open: boolean) {
  if (!open && !busy.value)
    answer(false)
}
</script>

<template>
  <Dialog :open="Boolean(deal)" @update:open="onOpenChange">
    <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{{ paying ? 'Внести оплату' : 'Клиент не доплатил' }}</DialogTitle>
        <DialogDescription>
          {{ paying ? `Долг по сделке: ${money(debt)}` : `Долг по сделке: ${money(debt)}. Если закрыть с долгом, сделка останется в «Долгах».` }}
        </DialogDescription>
      </DialogHeader>

      <div v-if="!paying" class="grid gap-2">
        <Button type="button" class="h-11" :disabled="busy" @click="pay(debt)">
          {{ busy ? 'Сохраняем…' : `Оплачено полностью: ${money(debt)}` }}
        </Button>
        <Button type="button" variant="outline" class="h-11" :disabled="busy" @click="paying = true">
          Внести другую сумму
        </Button>
        <Button type="button" variant="outline" class="h-11" :disabled="busy" @click="answer(true)">
          Закрыть с долгом
        </Button>
        <Button type="button" variant="ghost" class="h-11" :disabled="busy" @click="answer(false)">
          Отмена
        </Button>
      </div>

      <form v-else class="space-y-3" @submit.prevent="pay(amount, form.note.trim())">
        <div class="grid grid-cols-2 gap-2">
          <label class="min-w-0 space-y-1">
            <span class="text-[11px] font-semibold text-muted-foreground uppercase">Сумма, ₸</span>
            <Input v-model="form.amount" inputmode="decimal" class="h-11 tabular-nums" placeholder="Сколько оплатил" required />
          </label>
          <label class="min-w-0 space-y-1">
            <span class="text-[11px] font-semibold text-muted-foreground uppercase">Дата</span>
            <Input v-model="form.paid_on" type="date" class="h-11" required />
          </label>
        </div>
        <Input v-model="form.note" class="h-11" maxlength="100" placeholder="Комментарий: наличные, Kaspi…" aria-label="Комментарий" />
        <p v-if="amount > 0 && rest !== 0" class="rounded-xl bg-warning/10 px-3 py-2 text-xs font-semibold text-warning">
          {{ rest > 0 ? `Останется долг ${money(rest)}, сделка будет в «Долгах»` : `Это больше долга на ${money(-rest)}` }}
        </p>
        <div class="grid gap-2">
          <Button type="submit" class="h-11" :disabled="busy || !(amount > 0)">
            {{ busy ? 'Сохраняем…' : rest > 0 ? 'Внести и закрыть с долгом' : 'Внести и закрыть сделку' }}
          </Button>
          <Button type="button" variant="ghost" class="h-11" :disabled="busy" @click="paying = false">
            Назад
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>

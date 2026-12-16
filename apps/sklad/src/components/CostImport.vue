<script setup lang="ts">
import type { CostPlan } from '~/utils/costs'
import { FileSpreadsheet } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { planCosts } from '~/utils/costs'
import { art, marginPct, money, nameOf, num } from '~/utils/format'
import { readSheets } from '~/utils/sheet'

/**
 * Загрузка себестоимости из Excel (админ склада). Сначала показываем, что изменится, запись — отдельной кнопкой.
 * Пустые ячейки пропускаем: загрузка ничего не стирает.
 */
const open = defineModel<boolean>('open', { required: true })
const warehouse = useWarehouseStore()

const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const fileName = ref('')
const plan = shallowRef<CostPlan | null>(null)
const error = ref('')
const saving = ref(false)

/** продаём дешевле, чем купили — чаще всего это опечатка в файле */
const belowPrice = computed(() => plan.value?.changes.filter(c => (marginPct(c.variant.product?.price, c.to) ?? 0) < 0) ?? [])
const cents = (v: number) => `${v.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} ₸`

watch(open, (value) => {
  if (!value)
    return
  plan.value = null
  error.value = ''
  fileName.value = ''
})

async function choose(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // тот же файл после правок можно выбрать ещё раз
  if (!file)
    return
  plan.value = null
  error.value = ''
  fileName.value = file.name
  try {
    const sheets = await readSheets(file)
    await warehouse.load(true) // сравниваем со свежими данными
    plan.value = planCosts(sheets, warehouse.variants)
  }
  catch (e) {
    error.value = (e as Error).message
  }
}

async function save() {
  const changes = plan.value?.changes ?? []
  if (!changes.length || saving.value)
    return
  saving.value = true
  error.value = ''
  try {
    // одним запросом: либо записалось всё, либо ничего
    await api('/items/product_variants', { method: 'PATCH', body: changes.map(c => ({ id: c.variant.id, cost_price: c.to })) })
    await warehouse.load(true)
    warehouse.afterChange()
    toast.success(`Себестоимость загружена: ${num(changes.length)} поз.`)
    open.value = false
  }
  catch (e) {
    error.value = `Не записано ничего: ${(e as Error).message}`
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Себестоимость из Excel</DialogTitle>
        <DialogDescription>
          Файл .xlsx или CSV с колонками «Штрихкод» и «Себестоимость». Сначала покажем, что изменится. Пустые ячейки пропускаются.
        </DialogDescription>
      </DialogHeader>

      <input ref="fileInput" type="file" class="hidden" accept=".xlsx,.csv" aria-label="Файл Excel" @change="choose">
      <Button type="button" variant="outline" class="h-14 w-full rounded-2xl" :disabled="saving" @click="fileInput?.click()">
        <FileSpreadsheet /> <span class="truncate">{{ fileName || 'Выбрать файл' }}</span>
      </Button>

      <div v-if="plan" class="min-w-0 space-y-3 text-sm">
        <p>
          <b>Изменится: {{ num(plan.changes.length) }}</b>
          <span class="text-muted-foreground"> · без изменений: {{ num(plan.same) }} · пустых: {{ num(plan.blank) }}</span>
        </p>
        <div v-if="plan.errors.length || plan.unknown.length" class="rounded-2xl bg-destructive/10 p-3 text-destructive">
          <b>Эти строки не загрузим</b>
          <ul class="mt-1 max-h-28 list-inside list-disc overflow-y-auto">
            <li v-for="e in plan.errors" :key="e">
              {{ e }}
            </li>
            <li v-for="u in plan.unknown" :key="u">
              {{ u }}: такого штрихкода на складе нет
            </li>
          </ul>
        </div>
        <p v-if="belowPrice.length" class="rounded-2xl bg-warning/10 p-3 text-warning">
          У {{ num(belowPrice.length) }} поз. себестоимость выше цены сайта — они отмечены красным. Проверьте, не опечатка ли.
        </p>
        <ul v-if="plan.changes.length" class="max-h-72 divide-y overflow-y-auto rounded-2xl border">
          <li v-for="c in plan.changes" :key="c.variant.id" class="flex items-center gap-3 px-3 py-2">
            <span class="min-w-0 flex-1">
              <b class="block truncate">{{ nameOf(c.variant) }}</b>
              <small class="text-xs text-muted-foreground">{{ c.variant.barcode }}<template v-if="art(c.variant)"> · арт. {{ art(c.variant) }}</template><template v-if="c.variant.product?.price"> · цена {{ money(c.variant.product.price) }}</template></small>
            </span>
            <span class="shrink-0 text-right tabular-nums" :class="belowPrice.includes(c) && 'text-destructive'">
              <small class="text-muted-foreground">{{ c.from === null ? 'не было' : cents(c.from) }} →</small> <b>{{ cents(c.to) }}</b>
            </span>
          </li>
        </ul>
        <p v-else class="text-muted-foreground">
          Записывать нечего: {{ plan.same ? 'на складе уже те же цифры' : 'в файле не заполнена себестоимость' }}.
        </p>
      </div>
      <p v-if="error" role="alert" class="text-sm font-medium text-destructive">
        {{ error }}
      </p>

      <DialogFooter>
        <Button type="button" variant="outline" @click="open = false">
          Закрыть
        </Button>
        <Button type="button" :disabled="!plan?.changes.length || saving" @click="save">
          {{ saving ? 'Записываем…' : `Загрузить${plan?.changes.length ? ` · ${num(plan.changes.length)} поз.` : ''}` }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

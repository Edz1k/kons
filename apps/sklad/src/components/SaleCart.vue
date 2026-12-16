<script setup lang="ts">
import type { SaleLine } from '~/stores/ui'
import { cn } from '@brillex/shared/lib/utils'
import { Minus, Plus, Trash2 } from '@lucide/vue'
import { api, ApiError } from '~/api/directus'
import { art, costOf, money, nameOf, num, parseMoney } from '~/utils/format'

/**
 * Продажа со склада: набранные товары, цена, покупатель. Сервер одной операцией списывает товар и создаёт
 * закрытую сделку в CRM — с ценой продажи и себестоимостью. Прибыль здесь видит только админ склада.
 */
const emit = defineEmits<{ done: [result: { ok: boolean, title: string, text: string }] }>()
const ui = useUiStore()
const session = useSessionStore()
const warehouse = useWarehouseStore()

const form = reactive({ name: '', phone: '', note: '' })
/** без ответа по умолчанию: от него зависит, попадёт ли сумма в долги */
const paid = ref<boolean | null>(null)
const busy = ref(false)
const error = ref('')

const rows = computed(() => ui.sale.map((line) => {
  const variant = warehouse.byBarcode(line.barcode) ?? null
  const price = parseMoney(line.price)
  const ok = Number.isInteger(line.qty) && line.qty > 0 && Boolean(price)
  return { line, variant, price, sum: ok ? line.qty * price! : 0, short: (variant?.stock ?? 0) < line.qty, cost: costOf(variant) }
}))
const total = computed(() => Math.round(rows.value.reduce((a, r) => a + r.sum, 0)))
const units = computed(() => rows.value.reduce((a, r) => a + (Number(r.line.qty) || 0), 0))
/** null — себестоимость указана не у всех */
const profit = computed(() => (rows.value.some(r => r.cost === null) ? null : total.value - rows.value.reduce((a, r) => a + r.line.qty * r.cost!, 0)))

const remove = (line: SaleLine) => (ui.sale = ui.sale.filter(l => l.barcode !== line.barcode))

function problem() {
  for (const r of rows.value) {
    const name = r.variant ? nameOf(r.variant) : r.line.barcode
    if (!Number.isInteger(r.line.qty) || r.line.qty <= 0)
      return `${name}: количество — целое число больше нуля`
    if (!r.price)
      return `${name}: укажите цену продажи`
    if (r.variant?.stock === null)
      return `${name}: остаток не пересчитан, сначала проведите приход`
    if (r.short)
      return `${name}: на складе только ${num(r.variant?.stock)} шт`
  }
  return paid.value === null ? 'Отметьте, оплачена ли продажа' : ''
}

async function submit() {
  if (busy.value)
    return
  error.value = problem()
  if (error.value)
    return
  busy.value = true
  try {
    const r = await api<{ number: number, total: number, client_found: boolean, balances: { barcode: string, stock: number }[] }>('/warehouse/sales', {
      method: 'POST',
      body: {
        lines: rows.value.map(x => ({ barcode: x.line.barcode, quantity: x.line.qty, price: x.price })),
        client_name: form.name,
        client_phone: form.phone,
        note: form.note,
        paid: paid.value,
      },
    })
    for (const b of r.balances)
      warehouse.patch(b.barcode, { stock: b.stock })
    const client = !form.phone.trim() ? '' : r.client_found ? ' Клиент найден по телефону.' : ' Клиента с таким телефоном в CRM нет — сделка без клиента.'
    emit('done', { ok: true, title: `Продажа на ${money(r.total)} проведена`, text: `В CRM сделка №${r.number}, товар списан.${client}` })
    ui.sale = []
    Object.assign(form, { name: '', phone: '', note: '' })
    paid.value = null
    warehouse.afterChange()
  }
  catch (e) {
    error.value = `Не проведено: ${(e as Error).message}`
    const details = e instanceof ApiError ? e.details as { barcode?: string, available?: number } | undefined : undefined
    if (details?.barcode && details.available !== undefined)
      warehouse.patch(details.barcode, { stock: details.available })
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <p v-if="!rows.length" class="rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
    Отсканируйте или найдите товары, которые продаёте. Товар спишется, а в CRM сразу появится сделка.
    Если сделка в CRM уже есть, проводите «Списание», иначе она задвоится.
  </p>
  <form v-else class="space-y-4" autocomplete="off" @submit.prevent="submit">
    <ul class="divide-y rounded-2xl border">
      <li v-for="r in rows" :key="r.line.barcode" class="space-y-2 p-3">
        <div class="flex items-start gap-2">
          <div class="min-w-0 flex-1">
            <b class="block text-[15px] leading-snug">{{ r.variant ? nameOf(r.variant) : r.line.barcode }}</b>
            <small :class="cn('text-xs', r.short ? 'font-semibold text-destructive' : 'text-muted-foreground')">
              {{ r.line.barcode }}<template v-if="r.variant && art(r.variant)"> · арт. {{ art(r.variant) }}</template> · на складе {{ r.variant?.stock == null ? '?' : num(r.variant.stock) }}
            </small>
          </div>
          <Button type="button" variant="ghost" size="icon" class="size-10" :aria-label="`Убрать: ${r.variant ? nameOf(r.variant) : r.line.barcode}`" @click="remove(r.line)">
            <Trash2 />
          </Button>
        </div>
        <div class="flex items-center gap-2">
          <div class="flex h-12 w-36 shrink-0 overflow-hidden rounded-xl border">
            <button type="button" class="w-11 shrink-0 active:bg-muted" aria-label="Меньше" @click="r.line.qty = Math.max(1, (r.line.qty || 0) - 1)">
              <Minus class="mx-auto size-4" />
            </button>
            <input v-model.number="r.line.qty" type="number" inputmode="numeric" min="1" step="1" size="1" aria-label="Количество" class="w-0 min-w-0 flex-1 border-x bg-transparent text-center text-lg font-bold tabular-nums outline-none">
            <button type="button" class="w-11 shrink-0 active:bg-muted" aria-label="Больше" @click="r.line.qty = (r.line.qty || 0) + 1">
              <Plus class="mx-auto size-4" />
            </button>
          </div>
          <span class="text-muted-foreground">×</span>
          <Input v-model="r.line.price" class="h-12 min-w-0 flex-1 rounded-xl text-base tabular-nums" inputmode="decimal" placeholder="Цена, ₸" aria-label="Цена за штуку, ₸" />
        </div>
        <div class="flex items-baseline justify-between gap-2 text-xs">
          <span v-if="r.cost !== null && r.price && r.price < r.cost" class="font-semibold text-destructive">Дешевле себестоимости ({{ money(r.cost) }})</span>
          <span v-else class="text-muted-foreground">Цена за штуку, ₸</span>
          <b class="shrink-0 text-sm tabular-nums">{{ money(r.sum) }}</b>
        </div>
      </li>
    </ul>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <Label class="mb-1.5" for="sale-name">Покупатель</Label>
        <Input id="sale-name" v-model="form.name" class="h-12 rounded-xl text-base" maxlength="120" placeholder="Имя или компания" />
      </div>
      <div>
        <Label class="mb-1.5" for="sale-phone">Телефон</Label>
        <Input id="sale-phone" v-model="form.phone" type="tel" inputmode="tel" class="h-12 rounded-xl text-base" maxlength="60" placeholder="Найдём клиента в CRM" />
      </div>
    </div>
    <div>
      <Label class="mb-1.5" for="sale-note">Комментарий</Label>
      <Input id="sale-note" v-model="form.note" class="h-12 rounded-xl text-base" maxlength="500" placeholder="Необязательно" />
    </div>
    <div class="grid grid-cols-2 gap-1 rounded-2xl bg-muted p-1" role="radiogroup" aria-label="Оплата">
      <button
        v-for="o in [{ v: true, t: 'Оплачено' }, { v: false, t: 'Ещё не оплачено' }]" :key="o.t" type="button" role="radio" :aria-checked="paid === o.v"
        :class="cn('h-11 rounded-xl text-sm font-bold transition', paid === o.v ? 'bg-foreground text-background shadow-sm' : 'text-foreground/60')"
        @click="paid = o.v"
      >
        {{ o.t }}
      </button>
    </div>

    <div v-if="session.isAdmin" class="flex justify-between text-sm">
      <span class="text-muted-foreground">Заработаем</span>
      <b v-if="profit !== null" class="tabular-nums" :class="profit < 0 ? 'text-destructive' : 'text-success'">{{ money(profit) }}<template v-if="total"> · {{ Math.round(profit / total * 100) }}%</template></b>
      <span v-else class="text-warning">себестоимость указана не у всех</span>
    </div>
    <p v-if="error" role="alert" class="rounded-2xl bg-destructive/10 p-3 text-sm font-medium text-destructive">
      {{ error }}
    </p>
    <Button type="submit" class="h-14 w-full rounded-2xl text-lg font-bold" :disabled="busy">
      {{ busy ? 'Проводим…' : `Продать ${num(units)} шт · ${money(total)}` }}
    </Button>
  </form>
</template>

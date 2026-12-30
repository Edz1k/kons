<script setup lang="ts">
import type { SalaryDept, SalaryPayout, SalaryPerson } from '~/composables/useSalary'
import { Banknote, ChevronDown, Pencil, Plus, Trash2 } from '@lucide/vue'
import { toast } from 'vue-sonner'
import { fdate, money, plural, today } from '~/utils/crm'

/** Зарплаты: кому, когда и сколько выдали. Только руководители — и в меню, и на сервере (crm-salary). */
const crm = useCrmStore()
const { confirm } = useConfirm()

/** Первый и последний день месяца; shift −1 — прошлый. */
function monthRange(shift: number) {
  const [y, m] = today().split('-').map(Number) as [number, number]
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  return { from: iso(new Date(Date.UTC(y, m - 1 + shift, 1))), to: iso(new Date(Date.UTC(y, m + shift, 0))) }
}
const PRESETS = [{ name: 'Этот месяц', ...monthRange(0) }, { name: 'Прошлый месяц', ...monthRange(-1) }]
const from = ref(PRESETS[0]!.from)
const to = ref(PRESETS[0]!.to)
const wrongDates = computed(() => !from.value || !to.value || from.value > to.value)

const people = ref<SalaryPerson[]>([])
const payouts = ref<SalaryPayout[]>([])
const loaded = ref(false)
const failed = ref(false)
const showRemoved = ref(false)
const dept = ref<SalaryDept | null>(null)
const deptName = (id: SalaryDept) => SALARY_DEPTS.find(d => d.id === id)!.name
const opened = ref<number | null>(null)
let request = 0

async function load() {
  if (wrongDates.value)
    return
  const mine = ++request
  try {
    const data = await salaryApi.load(from.value, to.value)
    // пока ждали, выбрали другой период — старый ответ не показываем
    if (mine !== request)
      return
    people.value = data.people
    payouts.value = data.payouts
    failed.value = false
  }
  catch (error) {
    if (mine !== request)
      return
    // суммы за прошлый период под новыми датами обманут
    payouts.value = []
    failed.value = true
    toast.error((error as Error).message)
  }
  loaded.value = true
}
load()
watch([from, to], load)
useEventListener(document, 'visibilitychange', () => document.visibilityState === 'visible' && load())

const sum = (list: SalaryPayout[]) => list.reduce((a, p) => a + p.amount, 0)
const inDept = computed(() => people.value.filter(p => !dept.value || p.dept === dept.value))
const rows = computed(() => inDept.value
  .map(person => ({ person, list: payouts.value.filter(p => p.person === person.id) }))
  // убранного показываем, если в этом периоде ему платили: иначе итог не сойдётся со списком
  .filter(r => r.person.active || r.list.length || showRemoved.value))
const hidden = computed(() => inDept.value.length - rows.value.length)
const total = computed(() => rows.value.reduce((a, r) => a + sum(r.list), 0))
const suggestions = computed(() => {
  const used = new Set(people.value.map(p => p.name.toLowerCase()))
  return crm.managers.map(u => crm.staffName(u.id)).filter(name => !used.has(name.toLowerCase()))
})

const payoutOpen = ref(false)
const personOpen = ref(false)
const person = ref<SalaryPerson | null>(null)
const payout = ref<SalaryPayout | null>(null)
function editPayout(who: SalaryPerson, what: SalaryPayout | null) {
  person.value = who
  payout.value = what
  payoutOpen.value = true
}
function editPerson(who: SalaryPerson | null) {
  person.value = who
  personOpen.value = true
}
function saved(day: string) {
  opened.value = person.value?.id ?? null
  if (day < from.value || day > to.value)
    toast(`Дата ${fdate(day)} не входит в выбранный период, поэтому в списке её не видно`)
  load()
}

async function act(fn: () => Promise<unknown>, done: string) {
  try {
    await fn()
    toast.success(done)
  }
  catch (error) {
    toast.error((error as Error).message)
  }
  await load()
}
async function removePayout(who: SalaryPerson, p: SalaryPayout) {
  if (await confirm({ title: `Удалить выплату ${money(p.amount)}?`, description: `${who.name}, ${fdate(p.paid_on)}. Запись не вернуть.`, action: 'Удалить', danger: true }))
    act(() => salaryApi.removePayout(p.id), 'Выплата удалена')
}
async function removePerson(who: SalaryPerson) {
  if (!who.used) {
    if (await confirm({ title: `Удалить: ${who.name}?`, description: 'Выплат не было, удалять можно.', action: 'Удалить', danger: true }))
      act(() => salaryApi.removePerson(who.id), 'Удалено')
  }
  else if (await confirm({ title: `Убрать из списка: ${who.name}?`, description: 'Прошлые выплаты останутся в истории. Вернуть можно в любой момент.', action: 'Убрать' })) {
    act(() => salaryApi.savePerson(who.id, { active: false }), 'Убрано из списка')
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <section class="mb-4 rounded-2xl border bg-background p-4">
      <div class="mb-3 flex flex-wrap gap-2" role="group" aria-label="Период">
        <button
          v-for="p in PRESETS" :key="p.name" type="button" class="chip" :data-active="from === p.from && to === p.to"
          :aria-pressed="from === p.from && to === p.to" @click="from = p.from; to = p.to"
        >
          {{ p.name }}
        </button>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <label class="min-w-0 space-y-1 text-xs font-semibold text-muted-foreground">
          С какого числа
          <Input v-model="from" type="date" class="h-11 text-foreground" />
        </label>
        <label class="min-w-0 space-y-1 text-xs font-semibold text-muted-foreground">
          По какое число
          <Input v-model="to" type="date" class="h-11 text-foreground" />
        </label>
      </div>
      <div class="mt-3 grid grid-cols-3 gap-1 rounded-full bg-muted p-1" role="group" aria-label="Кого показать">
        <button
          v-for="d in [{ id: null, name: 'Все' }, ...SALARY_DEPTS]" :key="d.name" type="button" class="h-10 rounded-full text-sm font-semibold"
          :class="dept === d.id ? 'bg-background shadow-sm' : 'text-muted-foreground'" :aria-pressed="dept === d.id" @click="dept = d.id"
        >
          {{ d.name }}
        </button>
      </div>
      <p v-if="wrongDates" class="mt-3 text-sm font-semibold text-destructive">
        Проверьте даты: «с» должна быть не позже «по»
      </p>
      <div v-else class="mt-4 flex items-end justify-between gap-3">
        <span class="text-sm text-muted-foreground">Всего выдали{{ dept ? `, ${deptName(dept).toLowerCase()}` : '' }}</span>
        <b class="text-2xl font-extrabold tabular-nums">{{ !loaded || failed ? '—' : money(total) }}</b>
      </div>
    </section>

    <div class="mb-3 flex items-center justify-between gap-2">
      <button v-if="hidden || showRemoved" type="button" class="h-10 text-sm font-semibold text-muted-foreground" @click="showRemoved = !showRemoved">
        {{ showRemoved ? 'Скрыть убранных' : `Показать убранных · ${hidden}` }}
      </button>
      <Button type="button" variant="outline" class="ml-auto h-10 rounded-full" @click="editPerson(null)">
        <Plus /> Добавить человека
      </Button>
    </div>

    <ul v-if="!wrongDates && rows.length" class="space-y-3">
      <li v-for="{ person: who, list } in rows" :key="who.id" class="rounded-2xl border bg-background">
        <div class="flex items-center gap-2 p-3">
          <button type="button" class="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left" :aria-expanded="opened === who.id" @click="opened = opened === who.id ? null : who.id">
            <ChevronDown class="size-5 shrink-0 text-muted-foreground transition" :class="opened === who.id && 'rotate-180'" />
            <span class="min-w-0 flex-1">
              <b class="block truncate text-sm">{{ who.name }}</b>
              <small class="text-xs text-muted-foreground">{{ deptName(who.dept) }} · {{ failed ? 'не загрузилось' : list.length ? `${list.length} ${plural(list.length, 'выплата', 'выплаты', 'выплат')}` : 'за этот период не выдавали' }}{{ who.active ? '' : ' · убран из списка' }}</small>
            </span>
            <b v-if="list.length" class="shrink-0 tabular-nums">{{ money(sum(list)) }}</b>
          </button>
          <Button v-if="who.active" type="button" size="sm" class="h-10 shrink-0 rounded-full" @click="editPayout(who, null)">
            Выдать
          </Button>
        </div>

        <div v-if="opened === who.id" class="border-t px-4 pb-3">
          <ul class="divide-y">
            <li v-for="p in list" :key="p.id" class="flex items-center gap-1 py-2">
              <span class="min-w-0 flex-1 wrap-anywhere">
                <b class="block text-sm tabular-nums">{{ money(p.amount) }}</b>
                <small class="text-xs text-muted-foreground">{{ [fdate(p.paid_on), p.note, p.author && `записал(а) ${p.author}`].filter(Boolean).join(' · ') }}</small>
              </span>
              <Button type="button" variant="ghost" size="icon" class="size-11 rounded-full" aria-label="Изменить выплату" @click="editPayout(who, p)">
                <Pencil class="size-4" />
              </Button>
              <Button type="button" variant="ghost" size="icon" class="size-11 rounded-full text-destructive hover:text-destructive" aria-label="Удалить выплату" @click="removePayout(who, p)">
                <Trash2 class="size-4" />
              </Button>
            </li>
          </ul>
          <div class="flex flex-wrap gap-2 pt-2">
            <Button type="button" variant="ghost" size="sm" class="h-10" @click="editPerson(who)">
              Имя, офис или цех
            </Button>
            <Button v-if="who.active" type="button" variant="ghost" size="sm" class="h-10 text-destructive hover:text-destructive" @click="removePerson(who)">
              {{ who.used ? 'Убрать из списка' : 'Удалить' }}
            </Button>
            <Button v-else type="button" variant="ghost" size="sm" class="h-10" @click="act(() => salaryApi.savePerson(who.id, { active: true }), 'Возвращено в список')">
              Вернуть в список
            </Button>
          </div>
        </div>
      </li>
    </ul>
    <div v-else-if="loaded && !failed && !wrongDates" class="grid place-items-center gap-2 py-16 text-center text-muted-foreground">
      <Banknote class="size-10 opacity-40" />
      <p class="text-sm">
        {{ dept ? `${deptName(dept)}: пока никого нет.` : 'Пока никого нет.' }} Нажмите «Добавить человека»
      </p>
    </div>

    <PayoutDialog v-model:open="payoutOpen" :person="person" :payout="payout" @saved="saved" />
    <PersonDialog v-model:open="personOpen" :person="person" :suggestions="suggestions" :dept="dept" @saved="load" />
  </div>
</template>

<route lang="yaml">
meta:
  title: Зарплаты
  head: true
</route>

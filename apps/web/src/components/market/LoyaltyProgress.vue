<script setup lang="ts">
import type { LoyaltyProgress } from '~/services/loyalty'
import { computed, onMounted, ref } from 'vue'
import { fetchLoyalty } from '~/services/loyalty'
import { useAuthStore } from '~/stores/auth'

const authStore = useAuthStore()
const data = ref<LoyaltyProgress | null>(null)

const money = (v: number) => `${new Intl.NumberFormat('ru-RU').format(Math.round(v))} ₸`

onMounted(async () => {
  try {
    await authStore.init()
    if (!authStore.isAuthenticated)
      return
    await authStore.refreshSessionIfNeeded()
    data.value = await fetchLoyalty(authStore.accessToken)
  }
  catch {
    // нет программы или сервер недоступен — блок просто не показываем
    data.value = null
  }
})

/** «20000» в настройках CRM — это сумма: показываем как «20 000 ₸». */
function rewardText(reward: string) {
  return /^\d[\d\s]*$/.test(reward.trim()) ? money(Number(reward.replace(/\s/g, ''))) : reward
}

const program = computed(() => data.value?.enabled ? data.value : null)

/** Ближайший недостигнутый уровень. */
const next = computed(() => program.value?.levels.find(l => !l.reached) ?? null)

/** Прогресс до следующего уровня — от предыдущего достигнутого. */
const percent = computed(() => {
  const p = program.value
  if (!p)
    return 0
  if (!next.value)
    return 100
  const prev = [...p.levels].reverse().find(l => l.reached)?.amount ?? 0
  return Math.max(0, Math.min(100, ((p.total - prev) / (next.value.amount - prev)) * 100))
})
</script>

<template>
  <div
    v-if="program"
    class="border border-primary/30 rounded-[24px] bg-primary/5 p-5 md:p-6"
  >
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <div class="text-sm text-primary font-extrabold tracking-[0.18em] uppercase">
          Бонусная программа
        </div>
        <div class="mt-2 text-3xl font-black tracking-tight">
          {{ money(program.total) }}
        </div>
        <div class="mt-1 text-sm text-slate-500">
          Вы купили у нас в {{ program.year }} году{{ program.orders ? ` · заказов: ${program.orders}` : '' }}
        </div>
      </div>
    </div>

    <div class="mt-5">
      <div class="h-3 overflow-hidden rounded-full bg-white">
        <div
          class="h-full rounded-full bg-primary transition-all duration-700"
          :style="{ width: `${percent}%` }"
        />
      </div>
      <p class="mt-3 text-sm text-slate-700 leading-6">
        <template v-if="next">
          <template v-if="next.reward">
            До вознаграждения <b>{{ rewardText(next.reward) }}</b> осталось
          </template>
          <template v-else>
            До следующего уровня осталось
          </template>
          <b class="text-primary">{{ money(next.amount - program.total) }}</b>
        </template>
        <template v-else>
          Вы прошли все уровни программы — спасибо, что выбираете нас!
        </template>
      </p>
    </div>

    <ul class="mt-5 flex flex-col gap-2">
      <li
        v-for="level in program.levels"
        :key="level.amount"
        class="flex items-center gap-3 rounded-2xl bg-white px-4 py-3 text-sm"
        :class="level.reached ? '' : 'text-slate-500'"
      >
        <span
          class="grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold"
          :class="level.reached ? 'bg-primary text-white' : 'border border-slate-200 bg-slate-50 text-slate-400'"
        >
          <span v-if="level.reached" class="icon-[mdi--check-bold]" aria-hidden="true" />
          <span v-else class="icon-[mdi--gift-outline]" aria-hidden="true" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="font-semibold">от {{ money(level.amount) }}</span>
          <span v-if="level.reward"> — {{ rewardText(level.reward) }}</span>
        </span>
        <span
          v-if="level.given"
          class="shrink-0 rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-700 font-semibold"
        >
          Получено
        </span>
        <span
          v-else-if="level.reached"
          class="shrink-0 rounded-full bg-amber-50 px-2.5 py-1 text-xs text-amber-700 font-semibold"
        >
          Ждёт вас
        </span>
      </li>
    </ul>

    <p class="mt-4 text-xs text-slate-500 leading-5">
      Программа действует в течение календарного года: считаем заказы, выполненные с 1 января по 31 декабря
      {{ program.year }} года, с учётом скидки. Вознаграждение получаете, если наберёте сумму уровня за этот год.
      1 января сумма обнуляется, и уровни можно пройти заново. Вознаграждение передаст ваш менеджер.
    </p>
  </div>
</template>

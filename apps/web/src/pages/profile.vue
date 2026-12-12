<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '~/stores/auth'
import { useReservationsStore } from '~/stores/reservations'

usePageSeo({ title: 'Личный кабинет', noindex: true })

const router = useRouter()
const authStore = useAuthStore()
const reservationsStore = useReservationsStore()
const {
  user,
  profile,
  loading,
  isAuthenticated,
  discountPercent,
} = storeToRefs(authStore)

const {
  activeItems: activeReservations,
  historyItems: pastReservations,
  orderableItems: orderableReservations,
  loading: reservationsLoading,
  saving: reservationsSaving,
  now: reservationsNow,
} = storeToRefs(reservationsStore)

const companyName = ref('')
const phone = ref('')
const reservationError = ref('')
const saving = ref(false)
const saveMessage = ref('')
const localError = ref('')

const displayName = computed(() => {
  const firstName = user.value?.first_name?.trim()
  const lastName = user.value?.last_name?.trim()
  const fullName = [firstName, lastName].filter(Boolean).join(' ')

  return fullName || user.value?.email || 'Клиент'
})

function syncForm() {
  companyName.value = profile.value?.company_name ?? ''
  phone.value = profile.value?.phone ?? ''
}

watch(profile, syncForm, { immediate: true })

onMounted(async () => {
  await authStore.init()

  if (!isAuthenticated.value) {
    await router.replace({
      path: '/login',
      query: { redirect: '/profile' },
    })

    return
  }

  await reservationsStore.load(true)
})

// ── заказ по резервам: уходит менеджеру клиента в CRM ──────────────────
const orderComment = ref('')
const orderMessage = ref('')

const orderTotal = computed(() => orderableReservations.value.reduce(
  (sum, r) => sum + (Number(r.price_at_reserve ?? 0) || 0) * r.quantity,
  0,
))

/** Из «Directus 400: {"errors":[{"message":"…"}]}» достаём сам текст. */
function errorText(e: unknown, fallback: string) {
  const raw = e instanceof Error ? e.message : ''
  const match = raw.match(/"message":"((?:[^"\\]|\\.)*)"/)
  return match ? JSON.parse(`"${match[1]}"`) as string : fallback
}

async function placeOrder() {
  reservationError.value = ''
  orderMessage.value = ''

  try {
    const result = await reservationsStore.placeOrder(orderComment.value.trim())
    orderComment.value = ''
    orderMessage.value = result?.number
      ? `Заказ №${result.number} оформлен. Менеджер свяжется с вами в ближайшее время.`
      : 'Заказ оформлен. Менеджер свяжется с вами в ближайшее время.'
  }
  catch (e) {
    reservationError.value = errorText(e, 'Не удалось оформить заказ, попробуйте ещё раз')
  }
}

async function cancelReservation(id: number) {
  reservationError.value = ''

  try {
    await reservationsStore.cancel(id)
  }
  catch (e) {
    reservationError.value = e instanceof Error
      ? e.message
      : 'Не удалось отменить резерв'
  }
}

async function save() {
  saving.value = true
  saveMessage.value = ''
  localError.value = ''

  try {
    await authStore.saveProfile({
      company_name: companyName.value.trim(),
      phone: phone.value.trim(),
    })
    saveMessage.value = 'Профиль обновлён'
  }
  catch (e) {
    localError.value = e instanceof Error ? e.message : 'Не удалось сохранить профиль'
  }
  finally {
    saving.value = false
  }
}

async function logout() {
  await authStore.logout()
  await router.replace('/login')
}
</script>

<template>
  <section class="bg-white px-4 py-12 text-navy lg:px-8 md:px-6">
    <div class="mx-auto max-w-3xl">
      <div class="mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <p class="text-sm text-primary font-extrabold tracking-[0.18em] uppercase">
            Личный кабинет
          </p>
          <h1 class="mt-3 text-3xl font-black tracking-tight md:text-4xl">
            {{ displayName }}
          </h1>
        </div>

        <button
          type="button"
          class="w-fit border border-slate-200 rounded-2xl px-4 py-3 text-sm font-semibold transition hover:bg-slate-50"
          @click="logout"
        >
          Выйти
        </button>
      </div>

      <div
        v-if="loading"
        class="border border-slate-200 rounded-[24px] bg-white p-6 text-sm text-slate-400 shadow-xs"
      >
        Загружаем профиль...
      </div>

      <div v-else class="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)]">
        <div class="border border-slate-200 rounded-[24px] bg-slate-50 p-5">
          <div class="text-sm text-slate-500">
            Ваша скидка
          </div>
          <div class="mt-2 text-4xl text-primary font-black">
            {{ discountPercent }}%
          </div>
          <div class="mt-3 text-sm text-slate-500 leading-6">
            Скидка применяется к товарам в наличии после входа в аккаунт.
          </div>
        </div>

        <form
          class="border border-slate-200 rounded-[24px] bg-white p-5 shadow-xs md:p-6"
          @submit.prevent="save"
        >
          <div class="grid gap-4 md:grid-cols-2">
            <label class="block">
              <span class="text-sm text-slate-600 font-medium">Компания</span>
              <input
                v-model="companyName"
                type="text"
                class="mt-2 w-full border border-slate-200 rounded-2xl px-4 py-3 text-sm outline-hidden transition focus:border-primary focus:ring-2 focus:ring-primary/10"
                placeholder="Название компании"
              >
            </label>

            <label class="block">
              <span class="text-sm text-slate-600 font-medium">Телефон</span>
              <input
                v-model="phone"
                type="tel"
                class="mt-2 w-full border border-slate-200 rounded-2xl px-4 py-3 text-sm outline-hidden transition focus:border-primary focus:ring-2 focus:ring-primary/10"
                placeholder="+7 (700) 000-00-00"
              >
            </label>
          </div>

          <p class="mt-5 text-sm text-slate-500">
            {{ user?.email }}
          </p>

          <p
            v-if="localError"
            class="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-600"
          >
            {{ localError }}
          </p>

          <p
            v-if="saveMessage"
            class="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
          >
            {{ saveMessage }}
          </p>

          <button
            type="submit"
            class="mt-6 rounded-2xl bg-primary px-5 py-3 text-sm text-white font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 hover:opacity-90"
            :disabled="saving"
          >
            {{ saving ? 'Сохраняем...' : 'Сохранить' }}
          </button>
        </form>
      </div>

      <LoyaltyProgress v-if="!loading" class="mt-5" />

      <div class="mt-10">
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 class="text-2xl font-black tracking-tight">
              Мои резервы
            </h2>
            <p class="mt-2 text-sm text-slate-500 leading-6">
              Товар держим 3 дня. Менеджер свяжется с вами, чтобы подтвердить покупку.
            </p>
          </div>

          <RouterLink
            to="/market"
            class="w-fit border border-slate-200 rounded-2xl px-4 py-2.5 text-sm font-semibold transition hover:bg-slate-50"
          >
            В каталог
          </RouterLink>
        </div>

        <p
          v-if="reservationError"
          class="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-600"
        >
          {{ reservationError }}
        </p>

        <div
          v-if="reservationsLoading && !activeReservations.length"
          class="mt-5 border border-slate-200 rounded-[24px] bg-white p-6 text-sm text-slate-400 shadow-xs"
        >
          Загружаем резервы...
        </div>

        <div
          v-else-if="!activeReservations.length && !pastReservations.length"
          class="mt-5 border border-slate-200 rounded-[24px] bg-slate-50 p-6 text-sm text-slate-500 leading-6"
        >
          Активных резервов нет. Откройте карточку товара и нажмите «Зарезервировать на 3 дня».
        </div>

        <div v-else class="mt-5 flex flex-col gap-4">
          <ReservationCard
            v-for="reservation in activeReservations"
            :key="reservation.id"
            :reservation="reservation"
            :now="reservationsNow"
            :busy="reservationsSaving"
            @cancel="cancelReservation"
          />
        </div>

        <p
          v-if="orderMessage"
          class="mt-5 rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
        >
          {{ orderMessage }}
        </p>

        <div
          v-if="orderableReservations.length"
          class="mt-5 border border-primary/30 rounded-[24px] bg-primary/5 p-5 md:p-6"
        >
          <div class="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div class="text-lg font-black">
                Определились с товаром?
              </div>
              <p class="mt-1 text-sm text-slate-600 leading-6">
                {{ orderableReservations.length === 1 ? '1 позиция' : `Позиций: ${orderableReservations.length}` }}<template v-if="orderTotal">
                  на {{ new Intl.NumberFormat('ru-RU').format(orderTotal) }} ₸
                </template>. Заказ получит ваш менеджер и свяжется, чтобы согласовать нанесение и оплату.
              </p>
            </div>
          </div>

          <textarea
            v-model="orderComment"
            rows="2"
            maxlength="1000"
            class="mt-4 w-full border border-slate-200 rounded-2xl bg-white px-4 py-3 text-sm outline-hidden transition focus:border-primary focus:ring-2 focus:ring-primary/10"
            placeholder="Комментарий к заказу: логотип, сроки, доставка (необязательно)"
          />

          <button
            type="button"
            class="mt-3 w-full rounded-2xl bg-primary px-5 py-3.5 text-base text-white font-semibold transition sm:w-auto disabled:cursor-not-allowed disabled:opacity-60 hover:opacity-90"
            :disabled="reservationsSaving"
            @click="placeOrder"
          >
            {{ reservationsSaving ? 'Оформляем…' : 'Оформить заказ' }}
          </button>
        </div>

        <div v-if="pastReservations.length" class="mt-8">
          <h3 class="text-sm text-slate-500 font-extrabold tracking-[0.18em] uppercase">
            История
          </h3>

          <div class="mt-4 flex flex-col gap-4">
            <ReservationCard
              v-for="reservation in pastReservations"
              :key="reservation.id"
              :reservation="reservation"
              :now="reservationsNow"
              :busy="reservationsSaving"
              @cancel="cancelReservation"
            />
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<route lang="yaml">
meta:
  hideContactForm: true
</route>

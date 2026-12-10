<script setup lang="ts">
import type { Product } from '~/types/product'
import { computed, ref, watch } from 'vue'
import { fileUrl, IMAGE_WIDTH } from '~/services/directus'
import { useAuthStore } from '~/stores/auth'
import { useReservationsStore } from '~/stores/reservations'
import {
  formatReservedUntil,
  productReservedQty,
  productReservedUntil,
  variantAvailableStock,
} from '~/utils/stock'

const props = defineProps<{
  product: Product
}>()

const authStore = useAuthStore()
const reservationsStore = useReservationsStore()
const previewVariantId = ref<string | null>(null)

const productLink = computed(() => `/product/${props.product.slug}`)
const variants = computed(() => props.product.product_variants ?? [])
const isPartnerProduct = computed(() => Boolean(props.product.is_partner))

watch(
  () => props.product.id,
  () => {
    previewVariantId.value = null
  },
)

function sortImages<T extends { sort?: number | null }>(images: T[] = []): T[] {
  return [...images].sort((a, b) => {
    const aSort = typeof a.sort === 'number' ? a.sort : Number.POSITIVE_INFINITY
    const bSort = typeof b.sort === 'number' ? b.sort : Number.POSITIVE_INFINITY
    return aSort - bSort
  })
}

const visibleColorOptions = computed(() => {
  const options = variants.value
    .filter(variant => isPartnerProduct.value || variantAvailableStock(variant) > 0)
    .map((variant) => {
      const label = variant.color?.name
        ?? variant.variation_description
        ?? variant.sku
        ?? 'Вариант'

      return {
        key: String(variant.color?.id ?? variant.color?.slug ?? variant.id),
        variantId: String(variant.id),
        label,
        hex: variant.color?.hex,
        thumb: variantThumb(variant),
        stock: variantAvailableStock(variant),
      }
    })

  const uniqueOptions = new Map<string, typeof options[number]>()

  options.forEach((option) => {
    const key = option.hex
      ? `hex:${option.hex.toLowerCase()}`
      : `label:${option.label.toLowerCase()}`

    if (!uniqueOptions.has(key))
      uniqueOptions.set(key, option)
  })

  return Array.from(uniqueOptions.values())
})

const colorPreviewOptions = computed(() => visibleColorOptions.value.slice(0, 5))
const hiddenColorsCount = computed(() => Math.max(visibleColorOptions.value.length - colorPreviewOptions.value.length, 0))

const activeVariant = computed(() => {
  if (!variants.value.length)
    return null

  if (previewVariantId.value) {
    const previewVariant = variants.value.find(variant => String(variant.id) === previewVariantId.value)

    if (previewVariant)
      return previewVariant
  }

  if (isPartnerProduct.value)
    return variants.value.find(variant => variant.is_default) ?? variants.value[0] ?? null

  const defaultVariant = variants.value.find(variant => variant.is_default)

  if (defaultVariant && variantAvailableStock(defaultVariant) > 0)
    return defaultVariant

  const firstInStockVariant = variants.value.find(variant => variantAvailableStock(variant) > 0)

  if (firstInStockVariant)
    return firstInStockVariant

  return defaultVariant ?? variants.value[0] ?? null
})

// артикул выбранного цвета — меняется вместе с фото при наведении на кружок цвета
const activeSku = computed(() => (activeVariant.value?.sku || activeVariant.value?.external_sku || '').trim())

const imageUrl = computed(() => {
  const variantImage = sortImages(activeVariant.value?.images)?.[0]?.directus_files_id

  if (variantImage)
    return fileUrl(variantImage, { width: IMAGE_WIDTH.card })

  const externalVariantImage = activeVariant.value?.external_images_urls?.[0]

  if (externalVariantImage)
    return externalVariantImage

  const productImage = sortImages(props.product.images)?.[0]?.directus_files_id

  if (productImage)
    return fileUrl(productImage, { width: IMAGE_WIDTH.card })

  return props.product.preview_image ?? null
})

const isInStock = computed(() => {
  if (isPartnerProduct.value)
    return true

  if (!variants.value.length)
    return false

  return variants.value.some(variant => variantAvailableStock(variant) > 0)
})

const reservedQty = computed(() => productReservedQty(props.product))

const reservedUntilText = computed(() =>
  formatReservedUntil(productReservedUntil(props.product)),
)

/** Есть ли среди активных резервов клиента резерв на этот товар. */
const isMyReservation = computed(() =>
  reservationsStore.reservationsForProduct(props.product.id).length > 0,
)

const restockDateText = computed(() => {
  if (isInStock.value)
    return ''

  const restockDate = activeVariant.value?.restock_date

  if (!restockDate)
    return ''

  const date = new Date(restockDate)

  if (Number.isNaN(date.getTime()))
    return restockDate

  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
  }).format(date)
})

const badgeText = computed(() => {
  if (isPartnerProduct.value)
    return 'Под заказ'

  if (isInStock.value)
    return 'В наличии'

  if (reservedQty.value > 0) {
    return reservedUntilText.value
      ? `В резерве до ${reservedUntilText.value}`
      : 'В резерве'
  }

  if (restockDateText.value)
    return `Ожидается ${restockDateText.value}`

  return 'Нет в наличии'
})

const stockClasses = computed(() => {
  if (isPartnerProduct.value)
    return 'bg-amber-500/15 text-amber-700 ring-1 ring-amber-500/30'

  if (isInStock.value)
    return 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30'

  if (reservedQty.value > 0)
    return 'bg-blue-500/15 text-blue-700 ring-1 ring-blue-500/30'

  return 'bg-rose-500/15 text-rose-700 ring-1 ring-rose-500/30'
})

const dotClasses = computed(() => {
  if (isPartnerProduct.value)
    return 'bg-amber-500'

  if (isInStock.value)
    return 'bg-emerald-500'

  return reservedQty.value > 0 ? 'bg-blue-500' : 'bg-rose-500'
})

const discountedPrice = computed(() => {
  if (isPartnerProduct.value || !authStore.hasDiscount)
    return null

  const price = Number(props.product.price ?? 0)

  if (Number.isNaN(price) || price <= 0)
    return null

  return Math.round(price * (100 - authStore.discountPercent) / 100)
})

function formatPrice(v?: string | number) {
  if (v === undefined || v === null || v === '')
    return ''

  const n = typeof v === 'string' ? Number(v) : v

  if (Number.isNaN(n))
    return String(v)

  return new Intl.NumberFormat('ru-RU').format(n)
}

// маленькое фото цвета вместо кружка — как в каталогах поставщиков
function variantThumb(variant: NonNullable<Product['product_variants']>[number]) {
  const id = sortImages(variant.images)?.[0]?.directus_files_id
  if (id)
    return fileUrl(id, { width: IMAGE_WIDTH.thumb })
  return variant.external_images_urls?.find(Boolean) ?? null
}

function getColorOptionStyle(hex?: string) {
  if (!hex)
    return { background: 'linear-gradient(135deg, #f8fafc 0%, #cbd5e1 100%)' }

  return { background: hex }
}

function previewVariant(variantId: string) {
  previewVariantId.value = variantId
}

function resetVariantPreview() {
  previewVariantId.value = null
}
</script>

<template>
  <RouterLink
    :to="productLink"
    class="group relative overflow-hidden border border-white/10 rounded-2xl bg-white/5 transition-all duration-300 hover:border-white/20 hover:bg-white/10 hover:shadow-2xl hover:-translate-y-1"
    @mouseleave="resetVariantPreview"
  >
    <div class="pointer-events-none absolute inset-0 opacity-0 transition duration-300 group-hover:opacity-100">
      <div class="absolute inset-0 from-black/30 via-transparent to-transparent bg-gradient-to-t" />
    </div>

    <div class="absolute left-3 top-3 z-10 flex flex-col items-start gap-2">
      <span
        class="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-semibold backdrop-blur-md"
        :class="stockClasses"
      >
        <span
          class="h-1.5 w-1.5 rounded-full"
          :class="dotClasses"
        />
        {{ badgeText }}
      </span>

      <span
        v-if="!isPartnerProduct && reservedQty > 0 && isInStock"
        class="inline-flex items-center gap-2 rounded-full bg-blue-500/15 px-3 py-1 text-xs text-blue-700 font-semibold ring-1 ring-blue-500/30 backdrop-blur-md"
      >
        <div class="icon-[mdi--bookmark] text-sm" />
        {{ isMyReservation ? 'Ваш резерв' : `${reservedQty} шт. в резерве` }}
      </span>
    </div>

    <div class="relative aspect-square w-full overflow-hidden">
      <img
        v-if="imageUrl"
        :src="imageUrl"
        class="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
        :alt="product.title"
        loading="lazy"
      >

      <div
        v-else
        class="h-full w-full flex items-center justify-center bg-white/5"
      >
        <div class="text-center">
          <div class="text-sm font-semibold opacity-80">
            Нет фото
          </div>
          <div class="mt-1 text-xs opacity-50">
            {{ product.slug }}
          </div>
        </div>
      </div>
    </div>

    <div class="p-4">
      <div class="flex items-start justify-between gap-3">
        <h3 class="line-clamp-2 text-lg font-semibold leading-snug">
          {{ product.title }}
        </h3>

        <span class="mt-1 shrink-0 text-xs opacity-50 transition group-hover:opacity-80">
          →
        </span>
      </div>

      <div class="mt-2 flex items-center justify-between">
        <div class="text-sm opacity-70">
          {{ product.category?.title || 'Brillex' }}
        </div>

        <div class="text-base font-bold tracking-tight">
          <div v-if="!isPartnerProduct" class="text-right">
            <template v-if="discountedPrice !== null">
              <div class="text-xs line-through opacity-45">
                {{ formatPrice(product.price) }} ₸
              </div>
              <div class="text-primary">
                {{ formatPrice(discountedPrice) }} ₸
              </div>
            </template>

            <span v-else>
              {{ formatPrice(product.price) }} ₸
            </span>
          </div>

          <span v-else class="text-sm text-amber-600 font-medium">
            Цена по запросу
          </span>
        </div>
      </div>

      <div
        v-if="visibleColorOptions.length"
        class="mt-4 min-h-8 flex items-center justify-between gap-3 border border-white/10 rounded-xl bg-white/5 px-3 py-2"
      >
        <div class="min-w-0 text-xs font-medium opacity-70">
          {{ visibleColorOptions.length === 1 ? '1 цвет' : `${visibleColorOptions.length} цветов` }}
        </div>

        <div class="flex shrink-0 items-center gap-1">
          <span
            v-for="option in colorPreviewOptions"
            :key="option.key"
            role="button"
            tabindex="0"
            class="group/swatch relative size-9 cursor-pointer rounded-lg bg-white ring-1 ring-black/10 transition focus:outline-hidden hover:ring-2 hover:ring-primary focus:ring-2 focus:ring-primary"
            :class="previewVariantId === option.variantId ? 'ring-2 ring-primary' : ''"
            :aria-label="isPartnerProduct ? option.label : `${option.label}: ${formatPrice(option.stock)} шт в наличии`"
            @mouseenter="previewVariant(option.variantId)"
            @focus="previewVariant(option.variantId)"
          >
            <img v-if="option.thumb" :src="option.thumb" :alt="option.label" class="size-full rounded-lg object-cover" loading="lazy">
            <span v-else class="block size-full rounded-lg" :style="getColorOptionStyle(option.hex)" />
            <span class="pointer-events-none absolute bottom-full right-0 z-20 mb-1.5 hidden whitespace-nowrap rounded-lg bg-black px-2 py-1 text-xs text-white font-medium shadow-lg group-hover/swatch:block group-focus/swatch:block">
              {{ option.label }}<template v-if="!isPartnerProduct"> · {{ formatPrice(option.stock) }} шт</template>
            </span>
          </span>

          <span
            v-if="hiddenColorsCount"
            class="h-9 min-w-9 rounded-lg bg-black/70 px-1.5 text-center text-xs text-white font-semibold leading-9 ring-1 ring-black/10"
            :title="`Еще ${hiddenColorsCount}`"
          >
            +{{ hiddenColorsCount }}
          </span>
        </div>
      </div>

      <div class="mt-4 flex items-center justify-between">
        <div v-if="activeSku" class="min-w-0 truncate text-xs">
          <span class="opacity-60">Арт.</span>
          <Transition name="sku" mode="out-in">
            <span :key="activeSku" class="ml-1 inline-block font-mono font-semibold tabular-nums opacity-90">{{ activeSku }}</span>
          </Transition>
        </div>

        <div v-else class="text-xs opacity-60">
          Нажмите, чтобы открыть
        </div>

        <div
          class="inline-flex items-center gap-2 border border-white/10 rounded-full bg-white/5 px-3 py-1 text-xs font-semibold opacity-80 transition group-hover:border-white/20 group-hover:bg-white/10 group-hover:opacity-100"
        >
          Подробнее
          <span class="transition group-hover:translate-x-0.5">
            →
          </span>
        </div>
      </div>
    </div>
  </RouterLink>
</template>

<style scoped>
.sku-enter-active,
.sku-leave-active {
  transition:
    opacity 0.15s ease,
    transform 0.15s ease;
}

.sku-enter-from {
  opacity: 0;
  transform: translateY(4px);
}

.sku-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>

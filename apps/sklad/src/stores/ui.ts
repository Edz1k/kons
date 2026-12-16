import type { OpType, Variant } from '~/types/warehouse'
import { defineStore } from 'pinia'

export type LabelFormat = 'a4' | 'thermal'

/** Строка продажи. Товар держим по штрихкоду: список склада перечитывается, и объект варианта устаревает. */
export interface SaleLine { barcode: string, qty: number, price: string }

/** Оболочка: открытая карточка товара, переход в «Операции» с товаром, печать этикеток. */
export const useUiStore = defineStore('ui', () => {
  const drawerBarcode = ref<string | null>(null)
  const openItem = (barcode: string) => (drawerBarcode.value = barcode)
  const closeItem = () => (drawerBarcode.value = null)

  /** Карточка → «Операции»: какой товар и какую операцию подставить. */
  const opsPreset = shallowRef<{ variant: Variant, type: OpType } | null>(null)

  /** Набранная продажа: не теряется, если кладовщик заглянул в остатки или карточку товара. */
  const sale = ref<SaleLine[]>([])

  const labelFormat = ref<LabelFormat>('a4')
  const printList = ref<Variant[]>([])

  /** Кладёт этикетки в область печати (components/PrintArea.vue), она рисует штрихкоды и вызывает печать. */
  function printLabels(list: Variant[], format: LabelFormat = labelFormat.value) {
    if (!list.length)
      return
    labelFormat.value = format
    printList.value = [...list]
  }

  return { drawerBarcode, openItem, closeItem, opsPreset, sale, labelFormat, printList, printLabels }
})

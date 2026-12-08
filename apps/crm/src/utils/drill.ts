/** Расшифровка окошек «Сводки»: что показать в списке справа (components/StatsDrill.vue). */
import type { Deal, Payment } from '~/types/crm'
import { balance, money, STAGE_NAME } from '~/utils/crm'

export interface DrillPayment extends Payment {
  /** доля товара в сумме сделки; null — позиций нет */
  share: number | null
}
export interface DrillTab {
  name: string
  deals?: Deal[]
  payments?: DrillPayment[]
  /** под сделкой: стадия, причина отказа, долг */
  note?: (d: Deal) => string | null
}
export interface Drill {
  title: string
  description?: string
  tabs: DrillTab[]
}

/** подписи под сделкой */
export const notes = {
  stage: (d: Deal) => `Стадия: ${STAGE_NAME[d.stage]}`,
  debt: (d: Deal) => `Должны ${money(balance(d))}`,
  lost: (d: Deal) => [d.lost_reason || 'Без причины', d.lost_note].filter(Boolean).join(' — '),
}

import type { DirectusResponse } from '~/types/product'
import { directusRequest } from '~/services/directus'

export interface LoyaltyLevel {
  amount: number
  reward: string
  /** Сумма покупок дошла до уровня. */
  reached: boolean
  /** Менеджер отметил, что вознаграждение выдано. */
  given: boolean
}

export type LoyaltyProgress
  = | { enabled: false }
    | { enabled: true, year: number, total: number, orders: number, levels: LoyaltyLevel[] }

/** Бонусная программа клиента за текущий календарный год: сумма закрытых заказов и уровни. Считает сервер (как «Сводка» в CRM). */
export async function fetchLoyalty(token: string, signal?: AbortSignal) {
  const response = await directusRequest<DirectusResponse<LoyaltyProgress>>('/crm/loyalty', { token, signal })
  return response.data
}

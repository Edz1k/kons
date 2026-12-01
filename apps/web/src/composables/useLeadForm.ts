import { getGaClientId, getMetrikaClientId } from '~/utils/analytics'
import { getAttributionFields } from '~/utils/attribution'

export interface LeadFormPayload {
  /** contact — общая форма внизу страниц, product — окно «Оставить заявку» у товара */
  form: 'contact' | 'product'
  name: string
  phone: string
  company?: string
  text?: string
  product_title?: string
  variant_name?: string
  sku?: string
  quantity?: string | number
}

const ENDPOINT = `${import.meta.env.VITE_DIRECTUS_URL}/crm/site-lead`

/**
 * Заявка с сайта → «Входящие» CRM (crm.brillex.kz), расширение Directus directus-extension-crm.
 *
 * Вместе с контактами уходит источник визита (utm_*, ID кликов рекламы, страница входа, реферер)
 * и ClientID Метрики и GA4 — в CRM видно, какая реклама принесла заявку.
 * Ошибку пробрасываем: форма должна показать её человеку, а не делать вид, что всё отправилось.
 */
export function useLeadForm() {
  async function sendLead(data: LeadFormPayload) {
    const [ymClientId, gaClientId] = await Promise.all([getMetrikaClientId(), getGaClientId()])

    const body = JSON.stringify({
      ...getAttributionFields(),
      ym_client_id: ymClientId,
      ga_client_id: gaClientId,
      page: (window.location.pathname + window.location.search).slice(0, 300),
      ...data,
    })

    // один повтор при обрыве связи или сбое сервера; на 4xx (не тот адрес, лимит заявок) не повторяем
    for (let attempt = 0; ; attempt++) {
      let response: Response | null = null
      try {
        response = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      }
      catch (error) {
        if (attempt === 0) {
          await new Promise(resolve => setTimeout(resolve, 1500))
          continue
        }
        throw error
      }

      if (response.ok)
        return

      if (response.status >= 500 && attempt === 0) {
        await new Promise(resolve => setTimeout(resolve, 1500))
        continue
      }

      const json = await response.json().catch(() => null) as { errors?: { message?: string }[] } | null
      throw new Error(json?.errors?.[0]?.message || `Ошибка ${response.status}`)
    }
  }

  return { sendLead }
}

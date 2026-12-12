/**
 * Действия над сделкой. Каждое изменение сразу уходит в Directus; правила (стадии, цех, отказ, история)
 * проверяет сервер (directus-extension-crm-rules). После любого ответа — свежая сделка с сервера,
 * чтобы увидеть то, что сервер дописал сам (очередь цеха, история, переход в «Отгрузку»).
 */
import type { Deal, DealItem } from '~/types/crm'
import { toast } from 'vue-sonner'
import { accessToken, api, API_BASE, CRM_FILES_FOLDER } from '~/api/directus'

export function useDealActions() {
  const crm = useCrmStore()
  const session = useSessionStore()

  async function run<T>(dealId: number, request: () => Promise<T>, success?: string) {
    try {
      const result = await request()
      if (success)
        toast.success(success)
      return result
    }
    catch (error) {
      toast.error((error as Error).message)
      return null
    }
    finally {
      await crm.refreshDeal(dealId)
    }
  }

  async function patchDeal(id: number, data: Partial<Deal>, success?: string) {
    const result = await run(id, () => api(`/items/crm_deals/${id}`, { method: 'PATCH', body: data }), success)
    // смена стадии запускает на сервере заявку складу и запись в историю — они дописываются чуть позже ответа
    if (result !== null && 'stage' in data)
      setTimeout(() => crm.refreshDeal(id), 1500)
    return result
  }

  async function createDeal(data: Partial<Deal>) {
    // поле «менеджер» пишет только руководитель; сделку менеджера сервер сам закрепляет за ним (пресет $CURRENT_USER),
    // а лишнее поле в запросе Directus отклоняет целиком («Нет доступа»)
    const { manager, ...rest } = data
    const body = session.isHead ? data : rest
    void manager
    try {
      const deal = await api<{ id: number }>('/items/crm_deals', { method: 'POST', body, query: { fields: 'id' } })
      await crm.refreshDeal(deal.id)
      return deal.id
    }
    catch (error) {
      toast.error((error as Error).message)
      return null
    }
  }

  /** Удалить сделку целиком — только руководитель (сервер проверяет сам). Позиции, оплаты и история уходят вместе с ней. */
  async function deleteDeal(deal: Deal) {
    try {
      await api(`/items/crm_deals/${deal.id}`, { method: 'DELETE' })
      crm.deals = crm.deals.filter(d => d.id !== deal.id)
      crm.leads.forEach((l) => {
        if (l.deal === deal.id)
          l.deal = null
      })
      toast.success(`Сделка №${deal.number} удалена`)
      return true
    }
    catch (error) {
      toast.error((error as Error).message)
      return false
    }
  }

  const addItem = (deal: Deal) => run(deal.id, () => api('/items/crm_deal_items', {
    method: 'POST',
    body: { deal: deal.id, sort: (deal.items?.length ?? 0) + 1, name: '', quantity: 1, price: 0, technique_price: 0 },
  }))

  const patchItem = (dealId: number, id: number, data: Partial<DealItem>) =>
    run(dealId, () => api(`/items/crm_deal_items/${id}`, { method: 'PATCH', body: data }))

  const deleteItem = (dealId: number, id: number) =>
    run(dealId, () => api(`/items/crm_deal_items/${id}`, { method: 'DELETE' }))

  const addPayment = (dealId: number, data: { amount: number, paid_on: string, note: string }) =>
    run(dealId, () => api('/items/crm_payments', { method: 'POST', body: { deal: dealId, ...data } }), 'Оплата внесена')

  const deletePayment = (dealId: number, id: number) =>
    run(dealId, () => api(`/items/crm_payments/${id}`, { method: 'DELETE' }), 'Платёж удалён')

  const addComment = (dealId: number, text: string) =>
    run(dealId, () => api('/items/crm_deal_log', { method: 'POST', body: { deal: dealId, text } }))

  /** Фото готового заказа в файлы Directus. */
  async function uploadPhoto(file: File) {
    const form = new FormData()
    form.append('title', file.name)
    form.append('folder', CRM_FILES_FOLDER)
    form.append('file', file)
    const token = await accessToken()
    const response = await fetch(`${API_BASE}/files`, { method: 'POST', body: form, headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!response.ok)
      throw new Error('Не удалось загрузить фото')
    return (await response.json()).data.id as string
  }

  return { patchDeal, createDeal, deleteDeal, addItem, patchItem, deleteItem, addPayment, deletePayment, addComment, uploadPhoto }
}

import type { Deal } from '~/types/crm'

/**
 * Закрывают сделку с долгом — спрашиваем: внести оплату или закрыть так.
 * Окно одно на приложение — components/deal/CloseDealDialog.vue в layouts/default.vue.
 */
const deal = shallowRef<Deal | null>(null)
let resolver: ((close: boolean) => void) | null = null

export function useCloseDeal() {
  /** true — сделку закрываем (оплата, если её вносили, уже сохранена). */
  function askClose(target: Deal) {
    resolver?.(false)
    deal.value = target
    return new Promise<boolean>(resolve => (resolver = resolve))
  }

  function answer(close: boolean) {
    deal.value = null
    resolver?.(close)
    resolver = null
  }

  return { deal, askClose, answer }
}

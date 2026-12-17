import { api } from '~/api/directus'

/**
 * WhatsApp через Wazzup: запросы к расширению crm-wazzup. Ключ API живёт только на сервере.
 * Пока Wazzup не подключён (нет ключа), кнопки WhatsApp открывают wa.me, как раньше.
 */
export interface WazzupChannel {
  channelId: string
  transport: string
  plainId: string
  state: string
}

/** Последнее исходящее за сутки не доставлено: что ответил WhatsApp, сколько таких и когда последний раз доходило. */
export interface WazzupDelivery {
  error: string
  at: string
  failed: number
  lastOk: string | null
}

export interface WazzupStatus {
  configured: boolean
  channels: WazzupChannel[]
  delivery?: WazzupDelivery | null
}

const status = ref<WazzupStatus | null>(null)
let loading: Promise<WazzupStatus | null> | null = null

export function useWazzup() {
  function loadStatus(force = false) {
    if (!loading || force) {
      loading = api<WazzupStatus>('/crm-wazzup/status')
        .catch(() => ({ configured: false, channels: [] }))
        .then(s => (status.value = s))
    }
    return loading
  }

  const configured = computed(() => Boolean(status.value?.configured))

  /** Ссылка на окно чатов Wazzup: все чаты сотрудника или только переписка с клиентом. */
  const chatUrl = (client?: number | null) =>
    api<{ url: string }>('/crm-wazzup/iframe', { method: 'POST', body: client ? { client } : {} }).then(r => r.url)

  const syncAll = () => api<{ users: number, contacts: number }>('/crm-wazzup/sync', { method: 'POST' })

  return { status, configured, loadStatus, chatUrl, syncAll }
}

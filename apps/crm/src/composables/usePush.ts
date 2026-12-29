import { api, hasSession } from '~/api/directus'

export interface PushPrefs { kinds: string[], quiet_from: number, quiet_to: number }

/** Адрес этого телефона лежит в подписке браузера; сервер хранит его в расширении crm-push. */
function toBytes(key: string) {
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

async function subscription() {
  if (!supported())
    return null
  const registration = await navigator.serviceWorker.getRegistration()
  return await registration?.pushManager.getSubscription() ?? null
}

function send(sub: PushSubscription) {
  const { endpoint, keys } = sub.toJSON()
  return api('/crm-push/device', { method: 'POST', body: { endpoint, keys } })
}

/** Число на иконке CRM на экране телефона. Ноль убирает его. */
export function setIconBadge(count: number) {
  const done = count ? navigator.setAppBadge?.(count) : navigator.clearAppBadge?.()
  done?.catch(() => {})
}

/** Выход из CRM: этот телефон больше не получает чужих уведомлений. Сбой выходу не мешает. */
export async function forgetPushDevice() {
  setIconBadge(0)
  try {
    const sub = await subscription()
    if (!sub)
      return
    if (hasSession())
      await api('/crm-push/device/remove', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {})
    await sub.unsubscribe()
  }
  catch {}
}

/** Уведомления на этом устройстве: включить, выключить, выбрать темы и тихие часы. */
export function usePush() {
  const state = ref<'loading' | 'install' | 'unsupported' | 'denied' | 'off' | 'on' | 'error'>('loading')
  const busy = ref(false)
  const prefs = ref<PushPrefs | null>(null)
  let key = ''

  async function load() {
    state.value = 'loading'
    if (!supported()) {
      state.value = isIos() && !isInstalled() ? 'install' : 'unsupported'
      return
    }
    try {
      const config = await api<{ key: string, prefs: PushPrefs }>('/crm-push/config')
      key = config.key
      prefs.value = config.prefs
      const sub = await subscription()
      if (Notification.permission === 'denied') {
        state.value = 'denied'
      }
      else if (sub && Notification.permission === 'granted') {
        await send(sub)
        state.value = 'on'
      }
      else {
        state.value = 'off'
      }
    }
    catch {
      state.value = 'error'
    }
  }

  async function run(fn: () => Promise<unknown>) {
    busy.value = true
    try {
      await fn()
    }
    finally {
      busy.value = false
    }
  }

  const enable = () => run(async () => {
    // разрешение спрашиваем первым: iPhone требует, чтобы это шло сразу за нажатием
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      state.value = permission === 'denied' ? 'denied' : 'off'
      return
    }
    const registration = await navigator.serviceWorker.getRegistration()
    if (!registration)
      throw new Error('Закройте CRM, откройте снова и попробуйте ещё раз')
    const ready = await navigator.serviceWorker.ready
    const sub = await ready.pushManager.getSubscription()
      ?? await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) })
    await send(sub)
    state.value = 'on'
    await api('/crm-push/test', { method: 'POST' })
  })

  const disable = () => run(async () => {
    const sub = await subscription()
    if (sub) {
      await api('/crm-push/device/remove', { method: 'POST', body: { endpoint: sub.endpoint } })
      await sub.unsubscribe()
    }
    state.value = 'off'
  })

  const savePrefs = (next: PushPrefs) => run(async () => {
    prefs.value = await api<PushPrefs>('/crm-push/prefs', { method: 'POST', body: next })
  })

  return { state, busy, prefs, load, enable, disable, savePrefs }
}

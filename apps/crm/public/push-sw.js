/* Уведомления на телефон: показать окошко и открыть нужный раздел. Подключается в sw.js (vite.config.ts → importScripts). */
globalThis.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data?.json() ?? {}
  }
  catch {}
  // окошко показываем всегда: iPhone отключает уведомления, если пришедшее не показать
  const shown = globalThis.registration.showNotification(data.title || 'CRM Brillex', {
    body: data.body || 'Новое уведомление',
    tag: data.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    lang: 'ru',
    data: { url: data.url || '/' },
  })
  // число на иконке; где его не умеют показывать, окошко всё равно приходит
  const badge = Number.isInteger(data.badge) && navigator.setAppBadge ? navigator.setAppBadge(data.badge).catch(() => {}) : null
  event.waitUntil(Promise.all([shown, badge]))
})

globalThis.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const target = new URL(event.notification.data?.url || '/', globalThis.location.origin)
  const url = target.origin === globalThis.location.origin ? target : new URL('/', globalThis.location.origin)
  event.waitUntil((async () => {
    const windows = await globalThis.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const open = windows[0]
    if (open) {
      // CRM уже открыта: переходим внутри неё, чтобы не потерять несохранённое
      open.postMessage({ type: 'crm-open', path: url.pathname + url.search })
      return open.focus()
    }
    return globalThis.clients.openWindow(url.href)
  })())
})

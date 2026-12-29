/** Что показать на экране блокировки: коротко, без имён, телефонов и сумм — подробности только внутри CRM. */

export const KINDS = ['lead', 'chat', 'ready', 'task', 'mail', 'system']
export const DEFAULT_PREFS = { kinds: KINDS, quiet_from: 21, quiet_to: 8 }

/** Заявки на оплату (crm-pay): узнаём по началу текста, сумму и поставщика на экран не выносим. */
const PAY = [
  ['Оплата на согласование', 'Нужно согласовать оплату'],
  ['Оплата согласована', 'Ваша заявка на оплату согласована'],
  ['Оплата отклонена', 'Ваша заявка на оплату отклонена'],
  ['Оплата проведена', 'Счёт поставщика оплачен'],
]

export function message(n) {
  const deal = n.deal_number ? ` №${n.deal_number}` : ''
  const text = String(n.text ?? '')
  const lead = () => {
    if (n.deal)
      return `Клиент написал по сделке${deal}`
    if (text.startsWith('Поставщик '))
      return 'Пишет поставщик'
    return /снова пишет/.test(text) ? 'Клиент снова пишет, заявка ждёт' : 'Новая заявка'
  }
  const bodies = {
    lead,
    call: lead,
    chat: () => 'Клиент ждёт ответа в WhatsApp',
    ready: () => n.deal ? `Заказ готов: сделка${deal}` : 'Заказ готов',
    task: () => n.deal ? `Задача по сделке${deal}` : 'Напоминание о задаче',
    mail: () => 'Новое письмо',
  }
  const pay = PAY.find(([start]) => text.startsWith(start))
  const body = pay?.[1] ?? bodies[n.kind]?.() ?? (n.deal ? `Новое по сделке${deal}` : 'Новое уведомление')
  return { title: 'CRM Brillex', body, url: link(n), tag: `crm-${n.id}` }
}

/** Куда ведёт нажатие — те же правила, что у колокольчика в CRM (layouts/default.vue). */
export function link(n) {
  if (n.kind === 'system' && /^Оплата (?:на согласование|согласована|отклонена|проведена)/.test(n.text ?? ''))
    return '/payments'
  if (n.mail_thread)
    return `/mail?thread=${n.mail_thread}`
  if (n.deal)
    return `/deals?deal=${n.deal}`
  if (n.lead)
    return '/inbox'
  if (n.kind === 'lead')
    return '/suppliers'
  return n.kind === 'chat' ? '/chats?bot=1' : '/'
}

/** Тихие часы по Алматы; 21 → 8 переходит через полночь, одинаковые часы — тишины нет. */
export function isQuiet(prefs, now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Almaty', hour: '2-digit', hourCycle: 'h23' }).format(now))
  const { quiet_from: a, quiet_to: b } = prefs
  return a === b ? false : a < b ? hour >= a && hour < b : hour >= a || hour < b
}

export function cleanPrefs(raw) {
  const hour = (v, d) => (Number.isInteger(v) && v >= 0 && v <= 23 ? v : d)
  return {
    kinds: Array.isArray(raw?.kinds) ? KINDS.filter(k => raw.kinds.includes(k)) : KINDS,
    quiet_from: hour(raw?.quiet_from, DEFAULT_PREFS.quiet_from),
    quiet_to: hour(raw?.quiet_to, DEFAULT_PREFS.quiet_to),
  }
}

/** Адрес телефона выдаёт только служба браузера: на чужие адреса сервер ничего не отправляет. */
export function isPushService(endpoint) {
  try {
    const { protocol, hostname, port } = new URL(endpoint)
    return protocol === 'https:' && !port && (hostname === 'fcm.googleapis.com'
      || ['.push.apple.com', '.push.services.mozilla.com', '.notify.windows.com'].some(d => hostname.endsWith(d)))
  }
  catch {
    return false
  }
}

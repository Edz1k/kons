/**
 * Входящие WhatsApp → сделки CRM.
 *
 *  - новый номер: клиент (имя из WhatsApp, телефон) и сделка «Новая» из источника WhatsApp, без менеджера;
 *    уведомление всем менеджерам и руководителям — кто первый возьмёт;
 *  - знакомый клиент без открытой сделки: новая сделка на его менеджера, уведомление ему;
 *  - у клиента уже есть открытая сделка: новую не создаём, сообщение — в историю сделки и уведомление менеджеру.
 *    Чтобы переписка не забивала историю, по одной сделке пишем не чаще раза в QUIET_MS.
 *
 * Только личные чаты WhatsApp и только входящие (isEcho = false); правки и удаления сообщений не считаем.
 * Сообщения обрабатываются по одному: два сообщения подряд от нового номера не создадут две сделки.
 */

const QUIET_MS = 30 * 60 * 1000
const OPEN_STAGES_EXCLUDED = ['done', 'lost']

const digits = s => String(s ?? '').replace(/\D/g, '')
const phoneKeys = s => String(s ?? '').split(/[,;]/).map(x => digits(x).slice(-10)).filter(x => x.length === 10)
function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

const KIND = {
  image: 'фото',
  audio: 'голосовое',
  video: 'видео',
  document: 'файл',
  vcard: 'контакт',
  geo: 'геолокация',
  missing_call: 'пропущенный звонок',
}

/** Что написал клиент — одной строкой для истории и уведомления. */
export function describe(m) {
  const text = clip(m.text, 300)
  const kind = KIND[m.type]
  if (kind && text)
    return `[${kind}] ${text}`
  return text || (kind ? `[${kind}]` : '[сообщение]')
}

/** Входящее личное сообщение WhatsApp, которое надо разобрать. */
export function isIncoming(m) {
  return Boolean(m)
    && m.isEcho === false
    && m.chatType === 'whatsapp'
    && !m.isEdited && !m.isDeleted
    && m.type !== 'system'
    && digits(m.chatId).length >= 10
}

/**
 * @param {object} deps
 * @param {import('knex').Knex} deps.database
 * @param {(collection: string, data: object) => Promise<number|string>} deps.create  создать запись с событиями Directus
 * @param {() => Promise<string[]>} deps.staffIds  кому сообщать о ничьей сделке
 * @param {{ info: Function, error: Function }} deps.logger
 */
export function createIncoming({ database, create, staffIds, logger }) {
  const seen = new Set() // messageId уже разобранных — Wazzup может прислать повторно
  const lastNote = new Map() // dealId → когда последний раз писали в историю
  let queue = Promise.resolve()

  function remember(id) {
    seen.add(id)
    if (seen.size > 5000)
      seen.delete(seen.values().next().value)
  }

  async function notify(recipients, deal, text) {
    for (const recipient of new Set(recipients.filter(Boolean)))
      await create('crm_notifications', { recipient, deal, kind: 'lead', text: clip(text, 250) })
  }

  async function handle(m) {
    if (!isIncoming(m) || (m.messageId && seen.has(m.messageId)))
      return
    if (m.messageId)
      remember(m.messageId)

    const chatId = digits(m.chatId)
    const key = chatId.slice(-10)
    const said = describe(m)
    const waName = clip(m.contact?.name, 150)

    const clients = await database('customer_profiles').whereNotNull('phone').select('id', 'company_name', 'contact_name', 'phone', 'manager')
    let client = clients.find(c => phoneKeys(c.phone).includes(key)) ?? null
    if (!client) {
      const name = waName || `+${chatId}`
      const id = await create('customer_profiles', { company_name: name, contact_name: waName || null, phone: `+${chatId}` })
      client = { id, company_name: name, manager: null }
      logger.info(`[crm-wazzup] новый клиент из WhatsApp: ${id}`)
    }
    const who = client.company_name || client.contact_name || `+${chatId}`

    const open = await database('crm_deals')
      .where({ client: client.id })
      .whereNotIn('stage', OPEN_STAGES_EXCLUDED)
      .orderBy('id', 'desc')
      .first('id', 'number', 'manager')

    if (!open) {
      const id = await create('crm_deals', { client: client.id, manager: client.manager ?? null, stage: 'new', source: 'wa', title: clip(`WhatsApp: ${who}`, 200) })
      const deal = await database('crm_deals').where({ id }).first('number')
      await create('crm_deal_log', { deal: id, text: `Написал в WhatsApp: «${said}»` })
      lastNote.set(Number(id), Date.now())
      const recipients = client.manager ? [client.manager] : await staffIds()
      await notify(recipients, id, `Новая сделка №${deal?.number ?? id} из WhatsApp: ${who} — ${said}`)
      logger.info(`[crm-wazzup] сделка ${id} из WhatsApp`)
      return
    }

    const last = lastNote.get(open.id) ?? 0
    if (Date.now() - last < QUIET_MS)
      return
    lastNote.set(open.id, Date.now())
    await create('crm_deal_log', { deal: open.id, text: `WhatsApp: «${said}»` })
    const recipients = open.manager ? [open.manager] : client.manager ? [client.manager] : await staffIds()
    await notify(recipients, open.id, `${who} пишет в WhatsApp по сделке №${open.number}: ${said}`)
  }

  /** Разобрать пачку сообщений из вебхука; ошибки одного сообщения не мешают остальным. */
  return function receive(messages) {
    for (const m of Array.isArray(messages) ? messages : []) {
      queue = queue.then(() => handle(m)).catch(error => logger.error(error, '[crm-wazzup] входящее сообщение'))
    }
    return queue
  }
}

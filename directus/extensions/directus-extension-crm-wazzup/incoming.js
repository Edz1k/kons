/**
 * Входящие WhatsApp → заявки и сделки CRM.
 *
 *  - новый номер: клиент (имя из WhatsApp, телефон) и заявка во «Входящих» без менеджера;
 *    уведомление всем менеджерам и руководителям — кто первый нажмёт «Взять себе», тот и ведёт.
 *    с «Взять себе» клиент закрепляется за ним и сразу появляется его сделка «Новая» (CRM, страница «Входящие»);
 *  - знакомый клиент без открытой сделки: заявка сразу его менеджеру (или ничья, если клиент ничей);
 *  - у клиента уже есть неразобранная заявка: вторую не создаём, напоминаем тому, кто её ведёт;
 *  - номер есть в журнале поставщиков (crm_suppliers): заявки нет, сообщаем только руководителям;
 *  - у клиента есть открытая сделка: сообщение — в историю сделки и уведомление менеджеру.
 *    Чтобы переписка не забивала историю и уведомления, по одной заявке/сделке пишем не чаще раза в QUIET_MS.
 *
 * Только личные чаты WhatsApp и только входящие (isEcho = false); правки и удаления сообщений не считаем.
 * Сообщения обрабатываются по одному: два сообщения подряд от нового номера не создадут две заявки.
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
 * @param {() => Promise<string[]>} deps.headIds  руководители: только им — о поставщиках
 * @param {{ info: Function, error: Function }} deps.logger
 */
export function createIncoming({ database, create, staffIds, headIds, logger }) {
  const seen = new Set() // messageId уже разобранных — Wazzup может прислать повторно
  const lastNote = new Map() // «deal:id» / «lead:id» → когда последний раз писали
  let queue = Promise.resolve()

  function remember(id) {
    seen.add(id)
    if (seen.size > 5000)
      seen.delete(seen.values().next().value)
  }

  /**
   * @param {string[]} recipients  кому
   * @param {{ deal?: number, lead?: number }} target  куда ведёт уведомление
   * @param {string} text
   */
  async function notify(recipients, target, text) {
    for (const recipient of new Set(recipients.filter(Boolean)))
      await create('crm_notifications', { recipient, ...target, kind: 'lead', text: clip(text, 250) })
  }

  /** Не чаще раза в QUIET_MS по одному ключу: true — можно писать. */
  function due(key) {
    if (Date.now() - (lastNote.get(key) ?? 0) < QUIET_MS)
      return false
    lastNote.set(key, Date.now())
    return true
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
    // журнала может ещё не быть — тогда поставщиков нет
    const suppliers = await database('crm_suppliers').whereNotNull('phone').select('id', 'name', 'phone').catch(() => [])
    const supplier = suppliers.find(s => phoneKeys(s.phone).includes(key)) ?? null
    if (!client && !supplier) {
      const name = waName || `+${chatId}`
      const id = await create('customer_profiles', { company_name: name, contact_name: waName || null, phone: `+${chatId}` })
      client = { id, company_name: name, manager: null }
      logger.info(`[crm-wazzup] новый клиент из WhatsApp: ${id}`)
    }
    const who = supplier?.name || client.company_name || client.contact_name || `+${chatId}`

    const open = client && await database('crm_deals')
      .where({ client: client.id })
      .whereNotIn('stage', OPEN_STAGES_EXCLUDED)
      .orderBy('id', 'desc')
      .first('id', 'number', 'manager')

    if (open) {
      if (!due(`deal:${open.id}`))
        return
      await create('crm_deal_log', { deal: open.id, text: `WhatsApp: «${said}»` })
      const recipients = open.manager ? [open.manager] : client.manager ? [client.manager] : await staffIds()
      await notify(recipients, { deal: open.id }, `${who} пишет в WhatsApp по сделке №${open.number}: ${said}`)
      return
    }

    if (supplier) {
      if (due(`supplier:${supplier.id}`))
        await notify(await headIds(), {}, `Поставщик ${who} пишет в WhatsApp: ${said}`)
      return
    }

    // неразобранная заявка уже есть — вторую не заводим, напоминаем
    const pending = await database('crm_leads').where({ client: client.id, status: 'new' }).orderBy('id', 'desc').first('id', 'manager')
    if (pending) {
      if (!due(`lead:${pending.id}`))
        return
      const recipients = pending.manager ? [pending.manager] : await staffIds()
      await notify(recipients, { lead: pending.id }, `${who} снова пишет в WhatsApp: ${said}`)
      return
    }

    const manager = client.manager ?? null
    // кнопка WhatsApp на сайте дописывает в сообщение «(с сайта, Google)» — запоминаем, откуда пришёл клиент
    const tag = /\(с сайта(?:,\s*([^()]{1,60}))?\)\s*$/i.exec(String(m.text ?? ''))
    const id = await create('crm_leads', {
      ...(tag ? { form: 'whatsapp', utm_source: tag[1]?.trim() || null } : {}),
      source: 'wa',
      status: 'new',
      sender: [waName, `+${chatId}`].filter(Boolean).join(', ').slice(0, 255),
      text: said,
      company: client.company_name ?? null,
      client: client.id,
      manager,
      chat_type: 'whatsapp',
      chat_id: chatId,
    })
    lastNote.set(`lead:${id}`, Date.now())
    await notify(manager ? [manager] : await staffIds(), { lead: id }, manager
      ? `Заявка из WhatsApp от вашего клиента ${who}: ${said}`
      : `Новая заявка из WhatsApp: ${who} — ${said}. Возьмите во «Входящих»`)
    logger.info(`[crm-wazzup] заявка ${id} из WhatsApp`)
  }

  /** Разобрать пачку сообщений из вебхука; ошибки одного сообщения не мешают остальным. */
  return function receive(messages) {
    for (const m of Array.isArray(messages) ? messages : []) {
      queue = queue.then(() => handle(m)).catch(error => logger.error(error, '[crm-wazzup] входящее сообщение'))
    }
    return queue
  }
}

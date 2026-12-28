/**
 * CRM: WhatsApp и другие мессенджеры через Wazzup (API v3, https://wazzup24.ru/help/api-ru/).
 *
 *   GET  /crm-wazzup/status           подключён ли Wazzup и какие каналы (номера) в нём
 *   POST /crm-wazzup/iframe           ссылка на окно чатов Wazzup { client? } — без client все чаты сотрудника,
 *                                     с client — только переписка с этим клиентом
 *   GET  /crm-wazzup/unanswered       сколько чатов сотрудника ждут ответа
 *   POST /crm-wazzup/sync             (руководитель) передать в Wazzup всех сотрудников и клиентов с телефоном;
 *                                     то же самое — при каждом старте Directus
 *   POST /crm-wazzup/webhook?token=…  вебхук Wazzup: входящие WhatsApp → клиент и заявка во «Входящих» (см. incoming.js)
 *   POST /crm-wazzup/webhook/connect  (руководитель) подписать Wazzup на вебхук; сам подписывается и при старте
 *   /crm-wazzup/bot/…                  бот WhatsApp на ChatGPT / Claude: настройки, проверка, подсказки (см. bot.js)
 *
 * Своего секрета у вебхука Wazzup нет — адрес защищён токеном в ссылке. Токен выводится из ключа API,
 * поэтому сменили ключ — сменился и адрес вебхука (при старте Directus подпишется заново).
 *
 * Сотрудник CRM = пользователь Wazzup с тем же id (uuid Directus). Клиент = контакт Wazzup «client-<id>»,
 * ответственный — его менеджер в CRM: тогда чат клиента в Wazzup видит его менеджер. У ничьих клиентов ответственный —
 * руководитель, их чаты менеджеры не видят. В кабинете Wazzup менеджерам нужна роль «Менеджер» (видит только своё).
 * Перед тем как открыть окно, сотрудника и клиента передаём в Wazzup заново — так данные не расходятся.
 *
 * Ключ API — в окружении Directus: WAZZUP_API_KEY (Wazzup → «Интеграция с CRM» → API).
 * Ссылка на карточку клиента в контакте Wazzup — CRM_PUBLIC_URL (по умолчанию https://crm.brillex.kz).
 */
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import process from 'node:process'
import { createBot } from './bot.js'
import { createIncoming } from './incoming.js'

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»
const API = 'https://api.wazzup24.com/v3'
const BATCH = 100 // Wazzup принимает не больше 100 пользователей/контактов за запрос

const digits = s => String(s ?? '').replace(/\D/g, '')

/** Телефоны клиента → номера WhatsApp для Wazzup: только цифры, с кодом страны (8701… → 7701…, 701… → 7701…). */
function whatsappIds(phone) {
  const ids = String(phone ?? '').split(/[,;]/).map((p) => {
    let d = digits(p)
    if (d.length === 11 && d[0] === '8')
      d = `7${d.slice(1)}`
    if (d.length === 10)
      d = `7${d}`
    return d.length >= 11 && d.length <= 15 ? d : ''
  })
  return [...new Set(ids.filter(Boolean))]
}

const personName = u => [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim() || u?.email || 'Сотрудник'
const clientName = c => String(c?.company_name || c?.contact_name || `Клиент ${c?.id}`).slice(0, 200)

class WazzupError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
  }
}

export default {
  id: 'crm-wazzup',
  handler: (router, { services, database, getSchema, logger, emitter }) => {
    const key = () => process.env.WAZZUP_API_KEY?.trim() || ''
    const crmUrl = (process.env.CRM_PUBLIC_URL ?? 'https://crm.brillex.kz').replace(/\/+$/, '')
    const publicUrl = (process.env.PUBLIC_URL ?? 'https://cms.brillex.kz').replace(/\/+$/, '')
    const hookToken = () => createHmac('sha256', key()).update('crm-wazzup-webhook').digest('hex').slice(0, 40)
    const hookUrl = () => `${publicUrl}/crm-wazzup/webhook?token=${hookToken()}`

    async function wazzup(method, path, body) {
      if (!key())
        throw new WazzupError('Wazzup не подключён: нет ключа API на сервере', 503)
      const response = await fetch(`${API}${path}`, {
        method,
        headers: { 'Authorization': `Bearer ${key()}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      }).catch((error) => {
        throw new WazzupError(`Wazzup не отвечает: ${error.message}`)
      })
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      }
      catch {}
      if (!response.ok || data?.error) {
        const code = data?.error?.code ?? data?.error ?? data?.description ?? `HTTP ${response.status}`
        logger.warn(`[crm-wazzup] ${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
        throw new WazzupError(response.status === 401 || response.status === 403
          ? 'Wazzup не принял ключ API — проверьте WAZZUP_API_KEY'
          : `Wazzup: ${typeof code === 'string' ? code : JSON.stringify(code)}`)
      }
      return data
    }

    const inBatches = async (path, rows) => {
      for (let i = 0; i < rows.length; i += BATCH)
        await wazzup('POST', path, rows.slice(i, i + BATCH))
    }

    /** Сотрудники CRM: менеджеры и администраторы, активные. */
    async function staff(ids) {
      return database('directus_users as u')
        .where('u.status', 'active')
        .where(q => q
          .where('u.role', ROLE_MANAGER)
          .orWhereExists(function () {
            this.select(1).from('directus_access as a').join('directus_policies as p', 'p.id', 'a.policy').where('p.admin_access', true).where(w => w.whereColumn('a.user', 'u.id').orWhereColumn('a.role', 'u.role'))
          }))
        .modify(q => ids && q.whereIn('u.id', ids))
        .select('u.id', 'u.first_name', 'u.last_name', 'u.email', 'u.role')
    }

    const userRow = u => ({ id: String(u.id), name: personName(u).slice(0, 150) })

    /**
     * Ответственный за ничьих клиентов в Wazzup — руководитель (первый по почте), не менеджер:
     * тогда ничей чат менеджеры не видят, пока кто-то не возьмёт заявку.
     */
    async function headId() {
      const row = await database('directus_users as u')
        .where('u.status', 'active')
        .whereExists(function () {
          this.select(1).from('directus_access as a').join('directus_policies as p', 'p.id', 'a.policy').where('p.admin_access', true).where(w => w.whereColumn('a.user', 'u.id').orWhereColumn('a.role', 'u.role'))
        })
        .orderByRaw('lower(u.email)')
        .first('u.id')
      return row?.id ?? null
    }

    function contactRow(client, fallbackManager) {
      const chats = whatsappIds(client.phone)
      if (!chats.length)
        return null
      return {
        id: `client-${client.id}`,
        responsibleUserId: String(client.manager || fallbackManager),
        name: clientName(client),
        contactData: chats.map(chatId => ({ chatType: 'whatsapp', chatId })),
        uri: `${crmUrl}/clients?client=${client.id}`,
      }
    }

    const fail = (res, status, message) => res.status(status).json({ errors: [{ message }] })
    const allowed = acc => Boolean(acc?.user && (acc.admin || acc.role === ROLE_MANAGER || acc.roles?.includes?.(ROLE_MANAGER)))

    const route = fn => async (req, res) => {
      if (!allowed(req.accountability))
        return fail(res, 403, 'Чаты доступны руководителю и менеджерам CRM')
      try {
        await fn(req, res)
      }
      catch (error) {
        const status = error?.status ?? (error?.name === 'ForbiddenError' || error?.code === 'FORBIDDEN' ? 403 : 500)
        // свои ошибки (Wazzup, бот, нейросеть) уже с понятным текстом
        const known = error instanceof WazzupError || error?.expose
        if (status >= 500 && !known)
          logger.error(error, `[crm-wazzup] ${req.method} ${req.path}`)
        if (!res.headersSent)
          fail(res, status, status === 403 && !known ? 'Нет доступа к этому клиенту' : error?.message ?? 'Ошибка Wazzup')
      }
    }

    router.get('/status', route(async (_req, res) => {
      if (!key())
        return res.json({ data: { configured: false, channels: [] } })
      const channels = await wazzup('GET', '/channels')
      res.json({
        data: {
          configured: true,
          channels: (channels ?? []).map(c => ({ channelId: c.channelId, transport: c.transport, plainId: c.plainId, state: c.state })),
          delivery: await deliveryProblem(),
        },
      })
    }))

    router.post('/iframe', route(async (req, res) => {
      const me = req.accountability.user
      const clientId = req.body?.client ? Number(req.body.client) : null
      let client = null
      if (clientId) {
        // права Directus: менеджер видит только тех клиентов, что ему положено
        const schema = await getSchema()
        client = await new services.ItemsService('customer_profiles', { schema, accountability: req.accountability, knex: database })
          .readOne(clientId, { fields: ['id', 'company_name', 'contact_name', 'phone', 'manager'] })
        if (!whatsappIds(client.phone).length)
          return fail(res, 400, 'У клиента нет телефона для WhatsApp')
        // менеджер пишет только своему клиенту: закреплён за ним, есть его сделка или он взял заявку клиента
        if (!req.accountability.admin && client.manager !== me) {
          const mine = await database('crm_deals').where({ client: client.id, manager: me }).first('id')
            ?? await database('crm_leads').where({ client: client.id, manager: me, status: 'new' }).first('id')
          if (!mine) {
            return fail(res, 403, client.manager
              ? 'Писать этому клиенту может его менеджер или руководитель'
              : 'Клиент ещё ничей — возьмите его заявку во «Входящих», тогда откроется переписка')
          }
        }
      }

      // сотрудник и (если есть) менеджер клиента должны быть в Wazzup до контакта и окна
      const people = await staff([...new Set([me, client?.manager].filter(Boolean))])
      if (!people.some(u => u.id === me)) {
        const self = await database('directus_users').where({ id: me }).first('id', 'first_name', 'last_name', 'email')
        people.push(self)
      }
      await wazzup('POST', '/users', people.map(userRow))

      const body = { user: userRow(people.find(u => u.id === me)), scope: 'global' }
      if (client) {
        await wazzup('POST', '/contacts', [contactRow(client, me)])
        const chats = whatsappIds(client.phone)
        Object.assign(body, {
          scope: 'card',
          filter: chats.map(chatId => ({ chatType: 'whatsapp', chatId, name: clientName(client) })),
          activeChat: { chatType: 'whatsapp', chatId: chats[0] },
        })
      }
      const data = await wazzup('POST', '/iframe', body)
      if (!data?.url)
        throw new WazzupError('Wazzup не вернул ссылку на окно чатов')
      res.json({ data: { url: data.url } })
    }))

    router.get('/unanswered', route(async (req, res) => {
      if (!key())
        return res.json({ data: { count: 0 } })
      const data = await wazzup('GET', `/unanswered/${encodeURIComponent(req.accountability.user)}`).catch(() => null)
      res.json({ data: { count: Number(data?.counterV2) || 0 } })
    }))

    /** Всех сотрудников и клиентов с телефоном — в Wazzup; ответственный — менеджер клиента, у ничьих — руководитель. */
    async function syncAll() {
      const people = await staff()
      await inBatches('/users', people.map(userRow))
      const known = new Set(people.map(u => u.id))
      const fallback = await headId()
      const clients = await database('customer_profiles').whereNotNull('phone').select('id', 'company_name', 'contact_name', 'phone', 'manager')
      // ничей клиент или закреплён за уволенным сотрудником — за руководителем
      const rows = clients.map(c => contactRow(known.has(c.manager) ? c : { ...c, manager: null }, fallback)).filter(Boolean)
      await inBatches('/contacts', rows)
      logger.info(`[crm-wazzup] передано: сотрудников ${people.length}, клиентов ${rows.length}`)
      return { users: people.length, contacts: rows.length }
    }

    router.post('/sync', route(async (req, res) => {
      if (!req.accountability.admin)
        return fail(res, 403, 'Передать всех в Wazzup может руководитель')
      res.json({ data: await syncAll() })
    }))

    // ── ответственный в Wazzup = менеджер клиента в CRM ─────────────────
    // С ролью «Менеджер» в Wazzup сотрудник видит только чаты, где он ответственный. Поэтому, как только
    // клиент закрепился (сделка, «Взять себе» по заявке, руководитель сменил менеджера), сообщаем это Wazzup.
    async function pushResponsible(clientId, fallbackManager = null) {
      if (!key() || !clientId)
        return
      const c = await database('customer_profiles').where({ id: clientId }).first('id', 'company_name', 'contact_name', 'phone', 'manager')
      const manager = c?.manager ?? fallbackManager ?? await headId()
      const row = c && manager ? contactRow({ ...c, manager }, manager) : null
      if (!row)
        return
      const [person] = await staff([manager])
      if (!person)
        return
      await wazzup('POST', '/users', [userRow(person)])
      await wazzup('POST', '/contacts', [row])
    }
    // после правил CRM: они закрепляют клиента за менеджером своим обработчиком того же события
    const later = fn => setTimeout(() => fn().catch(error => logger.warn(`[crm-wazzup] ответственный не передан: ${error.message}`)), 1500).unref?.()
    const each = async (keys, fn) => {
      for (const id of keys ?? [])
        await fn(id)
    }

    emitter.onAction('crm_leads.items.update', ({ keys, payload }) => {
      if (payload?.manager) {
        later(() => each(keys, async (id) => {
          const l = await database('crm_leads').where({ id }).first('client', 'manager')
          await pushResponsible(l?.client, l?.manager)
        }))
      }
    })
    emitter.onAction('crm_deals.items.create', ({ key: id }) => later(async () => {
      const d = await database('crm_deals').where({ id }).first('client')
      await pushResponsible(d?.client)
    }))
    emitter.onAction('crm_deals.items.update', ({ keys, payload }) => {
      if (payload?.manager || payload?.client) {
        later(() => each(keys, async (id) => {
          const d = await database('crm_deals').where({ id }).first('client')
          await pushResponsible(d?.client)
        }))
      }
    })
    // новый клиент (в том числе с нового номера WhatsApp) — сразу в Wazzup, ответственный — руководитель
    emitter.onAction('customer_profiles.items.create', ({ key: id }) => later(() => pushResponsible(id)))
    emitter.onAction('customer_profiles.items.update', ({ keys, payload }) => {
      if (payload?.manager)
        later(() => each(keys, id => pushResponsible(id)))
    })

    // ── входящие WhatsApp ──────────────────────────────────────────────────
    const staffIds = async () => (await staff()).map(u => u.id)
    const headIds = async () => (await staff()).filter(u => u.role !== ROLE_MANAGER).map(u => u.id)
    // через ItemsService: срабатывают правила CRM и живые обновления (заявка сразу появляется во «Входящих»)
    const create = async (collection, data) => new services.ItemsService(collection, { schema: await getSchema(), knex: database }).createOne(data)
    const receive = createIncoming({ database, logger, staffIds, headIds, create })

    // ── бот WhatsApp ───────────────────────────────────────────────────────
    const bot = createBot({ database, logger, wazzup, staffIds, create })
    bot.routes(router, route)
    bot.init().catch(error => logger.error(error, '[crm-bot] таблицы бота не созданы'))

    function tokenOk(token) {
      const a = Buffer.from(String(token ?? ''))
      const b = Buffer.from(hookToken())
      return key() && a.length === b.length && timingSafeEqual(a, b)
    }

    router.post('/webhook', (req, res) => {
      if (!tokenOk(req.query?.token))
        return fail(res, 403, 'Нет доступа')
      // Wazzup ждёт ответ до 30 с — отвечаем сразу, разбираем после (по одному, в очереди)
      res.status(200).json({ ok: true })
      if (req.body?.messages) {
        receive(req.body.messages)
        bot.record(req.body.messages)
      }
      if (req.body?.statuses)
        receiveStatuses(req.body.statuses)
    })

    // ── статусы доставки ─────────────────────────────────────────────────
    // Wazzup присылает статус каждого исходящего (отправлено / доставлено / прочитано / ошибка).
    // Храним последний статус сообщения: по ошибкам видно, что номер перестал отправлять и почему.
    let deliveryReady = null
    const deliveryTable = () => (deliveryReady ??= database.raw(`create table if not exists crm_wa_delivery (
      message_id text primary key, channel_id text, status text not null, error text,
      updated_at timestamptz not null default now())`).catch((error) => {
      deliveryReady = null
      throw error
    }))
    /** Ошибка Wazzup/Meta → понятная строка: код и описание, иначе как пришло. */
    function errorText(e) {
      if (!e)
        return 'без описания'
      if (typeof e !== 'object')
        return String(e).slice(0, 500)
      const parts = [e.error ?? e.code, e.description ?? e.message].filter(Boolean)
      return (parts.length ? parts.join(': ') : JSON.stringify(e)).slice(0, 500)
    }
    async function receiveStatuses(list) {
      for (const st of Array.isArray(list) ? list : []) {
        if (!st?.messageId)
          continue
        try {
          await deliveryTable()
          const at = new Date(st.timestamp ?? Date.now())
          const error = st.status === 'error' ? errorText(st.error) : null
          await database('crm_wa_delivery')
            .insert({ message_id: String(st.messageId), channel_id: st.channelId ?? null, status: String(st.status ?? ''), error, updated_at: Number.isNaN(at.getTime()) ? new Date() : at })
            .onConflict('message_id')
            .merge()
          if (error)
            logger.warn(`[crm-wazzup] сообщение не доставлено: ${error} | ${JSON.stringify(st.error ?? null).slice(0, 500)}`)
        }
        catch (error) {
          logger.error(error, '[crm-wazzup] статус доставки не сохранён')
        }
      }
    }
    /** Последнее за сутки — ошибка? Тогда номер, скорее всего, не отправляет: что пишет WhatsApp и когда последний раз доходило. */
    async function deliveryProblem() {
      try {
        await deliveryTable()
        const dayAgo = new Date(Date.now() - 86400000)
        const last = await database('crm_wa_delivery').where('updated_at', '>=', dayAgo).orderBy('updated_at', 'desc').first('status', 'error', 'updated_at')
        if (last?.status !== 'error')
          return null
        const ok = await database('crm_wa_delivery').whereIn('status', ['delivered', 'read']).orderBy('updated_at', 'desc').first('updated_at')
        const [{ n }] = await database('crm_wa_delivery').where({ status: 'error' }).where('updated_at', '>=', dayAgo).count({ n: '*' })
        return { error: last.error, at: last.updated_at, failed: Number(n), lastOk: ok?.updated_at ?? null }
      }
      catch {
        return null
      }
    }

    async function connectWebhook() {
      const current = await wazzup('GET', '/webhooks').catch(() => null)
      if (current?.webhooksUri === hookUrl() && current?.subscriptions?.messagesAndStatuses)
        return false
      await wazzup('PATCH', '/webhooks', { webhooksUri: hookUrl(), subscriptions: { messagesAndStatuses: true } })
      logger.info('[crm-wazzup] вебхук Wazzup подключён')
      return true
    }

    router.post('/webhook/connect', route(async (req, res) => {
      if (!req.accountability.admin)
        return fail(res, 403, 'Подключить вебхук может руководитель')
      res.json({ data: { changed: await connectWebhook() } })
    }))

    // при старте Wazzup проверяет адрес тестовым запросом — ждём, пока Directus начнёт принимать запросы
    if (key()) {
      setTimeout(() => connectWebhook().catch(error => logger.warn(`[crm-wazzup] вебхук не подключён: ${error.message}`)), 30000).unref?.()
      // при старте сверяем ответственных: кто-то мог сменить менеджера, пока Directus был выключен
      setTimeout(() => syncAll().catch(error => logger.warn(`[crm-wazzup] клиенты не переданы: ${error.message}`)), 45000).unref?.()
    }

    logger.info(`[crm-wazzup] Wazzup ${key() ? 'подключён' : 'не подключён: нет WAZZUP_API_KEY'}`)
  },
}

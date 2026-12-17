import { describe } from './incoming.js'
/**
 * Бот WhatsApp: отвечает клиентам как менеджер Brillex — через ChatGPT или Claude (см. llm.js).
 *
 * Режимы (выбирает руководитель в CRM → «Чаты» → «Бот»):
 *  - off      — выключен, только сохраняем переписку;
 *  - suggest  — на сообщение клиента бот готовит ответ, менеджер отправляет его кнопкой или правит;
 *  - auto     — бот сам отвечает на простые вопросы; сложное передаёт менеджеру (уведомление в CRM).
 *               Если сотрудник сам писал в этот чат последние takeoverHours часов — бот не вмешивается
 *               и только готовит подсказку.
 *
 * Своя переписка: Wazzup не отдаёт историю по API, поэтому все сообщения из вебхука (входящие и исходящие)
 * складываем в crm_wa_messages — из неё бот берёт контекст. Таблицы создаются сами при старте.
 * Цены и остатки бот берёт из каталога сайта (products, product_variants) — не выдумывает.
 */
import { ask, DEFAULT_MODEL, hasKey, listModels, PROVIDERS } from './llm.js'

const WAIT_MS = 20 * 1000 // клиент часто пишет несколькими сообщениями подряд — ждём, пока закончит
const HISTORY = 30 // сообщений переписки в запросе
const HISTORY_DAYS = 7
const CATALOG_TTL = 10 * 60 * 1000
const PER_CHAT_DAY = 15 // ответов бота в одном чате за сутки — защита от зацикливания
const PER_DAY = 400 // ответов бота всего за сутки — защита баланса
const SITE = 'https://brillex.kz'

const DEFAULTS = {
  mode: 'off',
  provider: 'openai',
  models: { ...DEFAULT_MODEL },
  knowledge: '',
  takeoverHours: 12,
}

const digits = s => String(s ?? '').replace(/\D/g, '')
const phoneKeys = s => String(s ?? '').split(/[,;]/).map(x => digits(x).slice(-10)).filter(x => x.length === 10)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const money = n => `${new Intl.NumberFormat('ru-RU').format(Math.round(Number(n) || 0))} ₸`

class BotError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
    this.expose = true
  }
}

const RULES = `Ты — менеджер компании Brillex в WhatsApp. Brillex продаёт сувенирную продукцию и наносит логотипы (Алматы, Казахстан), сайт ${SITE}.

Как писать:
- Как живой вежливый менеджер: коротко, по делу, 1–4 предложения. Без длинных списков и без markdown-разметки (WhatsApp её не показывает; можно *жирный*).
- На языке клиента (русский или казахский). Обращайся на «вы», пока клиент сам не перейдёт на неформальный тон.
- Сначала ответь на вопрос, потом, если нужно, задай один уточняющий вопрос — не больше одного за раз.
- Без шаблонных фраз: «Я рад помочь», «Безусловно», «Отличный вопрос», «Надеюсь, это поможет», «Обращайтесь». Не повторяй вопрос клиента и не пересказывай очевидное.
- Эмодзи — максимум один и только если он к месту; обычно без них.
- Если клиент раздражён — спокойно, без оправданий: признай неудобство, уточни, что случилось, и предложи следующий шаг.
- Если спросят, бот ли ты, — честно скажи, что ты виртуальный помощник Brillex и можешь позвать менеджера.

Что можно говорить:
- Наличие, цвета, остатки и цены — только из раздела «Каталог». Цена в каталоге — за 1 шт без нанесения логотипа. Если у клиента есть персональная скидка (указано ниже), можно назвать цену с ней.
- Сроки, виды нанесения, тиражи, доставку, оплату, адрес и график — только из раздела «Знания компании». Чего там нет — не придумывай.
- Можно дать ссылку на товар из каталога.
- Не обещай резерв, скидку, сроки или что заказ оформлен — это делает менеджер.

Когда звать менеджера (handoff = true):
- расчёт стоимости с нанесением или тиража, если точной цены нет в «Знаниях»;
- скидки, торг, счёт, договор, оплата, оформление заказа или резерва;
- жалоба, брак, возврат, недовольство;
- клиент просит человека или звонок;
- клиент прислал фото, голосовое, видео или файл, которые нужно посмотреть;
- вопрос непонятен или ответа нет в данных.
Тогда в reply ответь на то, что можешь по данным, скажи, что передаёшь вопрос менеджеру, и сразу попроси то, что ему понадобится и чего ещё нет в переписке (для расчёта — товар, тираж, вид нанесения, к какому сроку, логотип). Например: «Передам ваш вопрос менеджеру. Подскажите, пожалуйста, какой нужен тираж и к какому сроку?» В reason — коротко для менеджера, что нужно клиенту.
Если всё ясно и ты ответил полностью — handoff = false, reason пустой.

Ответ — строго JSON: {"reply": "...", "handoff": true|false, "reason": "..."}.`

/**
 * @param {object} deps
 * @param {import('knex').Knex} deps.database
 * @param {{ info: Function, warn: Function, error: Function }} deps.logger
 * @param {(method: string, path: string, body?: object) => Promise<any>} deps.wazzup
 * @param {() => Promise<string[]>} deps.staffIds
 * @param {(collection: string, data: object) => Promise<any>} deps.create  запись с событиями Directus (живые уведомления)
 */
export function createBot({ database: db, logger, wazzup, staffIds, create }) {
  let ready = null
  let catalogCache = { at: 0, text: '' }
  const timers = new Map() // chatId → таймер ожидания
  const running = new Set() // chatId, по которым сейчас думает нейросеть

  // ── таблицы ───────────────────────────────────────────────────────────
  function init() {
    ready ??= (async () => {
      await db.raw(`create table if not exists crm_bot_settings (
        id integer primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now())`)
      await db.raw(`create table if not exists crm_wa_messages (
        id serial primary key, wazzup_id text unique, channel_id text, chat_id text not null, client integer,
        direction text not null, author text not null, author_id uuid, text text,
        created_at timestamptz not null default now())`)
      await db.raw('create index if not exists crm_wa_messages_chat on crm_wa_messages (chat_id, created_at)')
      await db.raw(`create table if not exists crm_bot_replies (
        id serial primary key, chat_id text not null, channel_id text, client integer, question text, answer text,
        handoff boolean not null default false, reason text, status text not null, provider text, model text, error text,
        created_at timestamptz not null default now(), sent_at timestamptz, sent_by uuid)`)
      await db.raw('create index if not exists crm_bot_replies_status on crm_bot_replies (status, created_at)')
      await db.raw('create index if not exists crm_bot_replies_chat on crm_bot_replies (chat_id, created_at)')
    })().catch((error) => {
      ready = null
      throw error
    })
    return ready
  }

  // ── настройки ─────────────────────────────────────────────────────────
  async function settings() {
    await init()
    const row = await db('crm_bot_settings').where({ id: 1 }).first('data')
    const data = row?.data ?? {}
    return { ...DEFAULTS, ...data, models: { ...DEFAULTS.models, ...data.models } }
  }

  async function saveSettings(patch) {
    const current = await settings()
    const next = { ...current }
    if (patch.mode !== undefined) {
      if (!['off', 'suggest', 'auto'].includes(patch.mode))
        throw new BotError('Неизвестный режим бота')
      next.mode = patch.mode
    }
    if (patch.provider !== undefined) {
      if (!PROVIDERS[patch.provider])
        throw new BotError('Неизвестная нейросеть')
      next.provider = patch.provider
    }
    if (patch.models && typeof patch.models === 'object') {
      for (const p of Object.keys(PROVIDERS)) {
        if (typeof patch.models[p] === 'string')
          next.models[p] = patch.models[p].trim().slice(0, 100)
      }
    }
    if (typeof patch.knowledge === 'string')
      next.knowledge = patch.knowledge.slice(0, 20000)
    if (patch.takeoverHours !== undefined)
      next.takeoverHours = Math.min(72, Math.max(0, Number(patch.takeoverHours) || 0))
    if (next.mode !== 'off' && !next.models[next.provider])
      throw new BotError(`Сначала выберите модель ${PROVIDERS[next.provider].name}`)
    await db('crm_bot_settings').insert({ id: 1, data: JSON.stringify(next), updated_at: new Date() }).onConflict('id').merge()
    return next
  }

  // ── каталог для ответов ───────────────────────────────────────────────
  async function catalog() {
    if (Date.now() - catalogCache.at < CATALOG_TTL)
      return catalogCache.text
    const products = await db('products as p')
      .leftJoin('Categories as c', 'c.id', 'p.category')
      .where('p.status', 'published')
      .orderBy('c.title')
      .orderBy('p.title')
      .select('p.id', 'p.title', 'p.slug', 'p.price', 'p.description', 'c.title as category')
    const variants = await db('product_variants as v')
      .leftJoin('colors as k', 'k.id', 'v.color')
      .whereIn('v.product', products.map(p => p.id))
      .orderBy('v.id')
      .select('v.product', 'k.name as color', 'v.stock', 'v.reserved_qty', 'v.restock_date', 'v.min_quantity')
    const byProduct = new Map()
    for (const v of variants)
      byProduct.set(v.product, [...(byProduct.get(v.product) ?? []), v])

    const lines = products.map((p) => {
      const colors = (byProduct.get(p.id) ?? []).map((v) => {
        const free = Math.max(0, (Number(v.stock) || 0) - (Number(v.reserved_qty) || 0))
        const name = v.color || 'без цвета'
        const min = Number(v.min_quantity) > 1 ? `, от ${v.min_quantity} шт` : ''
        if (free)
          return `${name} — ${free} шт${min}`
        return `${name} — нет в наличии${v.restock_date ? ` (ожидается ${String(v.restock_date).slice(0, 10)})` : ''}`
      })
      const about = String(p.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 220)
      return [
        `• ${p.title}${p.category ? ` (${p.category})` : ''} — ${p.price ? money(p.price) : 'цена по запросу'} — ${SITE}/product/${p.slug}`,
        colors.length ? `  Цвета: ${colors.join('; ')}` : '',
        about ? `  ${about}` : '',
      ].filter(Boolean).join('\n')
    })
    catalogCache = { at: Date.now(), text: lines.join('\n') }
    return catalogCache.text
  }

  async function systemPrompt(s) {
    return [
      RULES,
      `## Знания компании\n${s.knowledge.trim() || '(пока не заполнено — на вопросы о сроках, нанесении, доставке и оплате зови менеджера)'}`,
      `## Каталог (остатки на складе, цена за 1 шт без нанесения)\n${await catalog()}`,
    ].join('\n\n')
  }

  // ── клиент и переписка ────────────────────────────────────────────────
  async function clientByChat(chatId) {
    const key = digits(chatId).slice(-10)
    const rows = await db('customer_profiles').whereNotNull('phone').select('id', 'company_name', 'contact_name', 'phone', 'manager', 'discount_percent')
    return rows.find(c => phoneKeys(c.phone).includes(key)) ?? null
  }

  async function history(chatId) {
    const since = new Date(Date.now() - HISTORY_DAYS * 86400000)
    const rows = await db('crm_wa_messages').where({ chat_id: chatId }).where('created_at', '>=', since).orderBy('created_at', 'desc').orderBy('id', 'desc').limit(HISTORY).select('id', 'author', 'text', 'channel_id', 'created_at')
    return rows.reverse()
  }

  /** Переписка → сообщения для нейросети: клиент — user, сотрудник и бот — assistant; начинаем с клиента. */
  function toMessages(rows) {
    const out = []
    for (const r of rows) {
      const role = r.author === 'client' ? 'user' : 'assistant'
      const text = String(r.text ?? '').trim() || '[сообщение]'
      if (!out.length && role !== 'user')
        continue
      const last = out.at(-1)
      if (last?.role === role)
        last.content += `\n${text}`
      else
        out.push({ role, content: text })
    }
    return out
  }

  async function contextFor(client, extra = '') {
    const now = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Almaty', dateStyle: 'full', timeStyle: 'short' }).format(new Date())
    const lines = [`Сейчас: ${now} (Алматы).`]
    if (client) {
      lines.push(`Клиент: ${client.contact_name || client.company_name || 'без имени'}${client.company_name && client.contact_name ? `, компания «${client.company_name}»` : ''}.`)
      if (Number(client.discount_percent) > 0)
        lines.push(`Персональная скидка клиента: ${client.discount_percent}%.`)
    }
    else {
      lines.push('Клиент новый, пишет впервые.')
    }
    if (extra)
      lines.push(extra)
    return lines.join('\n')
  }

  // ── сохранение сообщений из вебхука ───────────────────────────────────
  /** Все личные сообщения WhatsApp (входящие и исходящие) — в crm_wa_messages; на входящие — бот. */
  async function record(messages) {
    let s = null
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || m.chatType !== 'whatsapp' || m.isEdited || m.isDeleted || m.type === 'system' || digits(m.chatId).length < 10)
        continue
      try {
        await init()
        const chatId = digits(m.chatId)
        const inbound = m.isEcho === false
        const client = await clientByChat(chatId)
        await db('crm_wa_messages').insert({
          wazzup_id: m.messageId ?? null,
          channel_id: m.channelId ?? null,
          chat_id: chatId,
          client: client?.id ?? null,
          direction: inbound ? 'in' : 'out',
          author: inbound ? 'client' : 'staff',
          author_id: !inbound && UUID.test(String(m.authorId ?? '')) ? m.authorId : null,
          text: (m.type === 'text' ? String(m.text ?? '') : describe(m)).slice(0, 4000),
          created_at: m.dateTime ? new Date(m.dateTime) : new Date(),
        }).onConflict('wazzup_id').ignore()
        if (!inbound)
          continue
        s ??= await settings()
        if (s.mode !== 'off')
          schedule(chatId)
      }
      catch (error) {
        logger.error(error, '[crm-bot] сообщение не сохранено')
      }
    }
  }

  function schedule(chatId) {
    clearTimeout(timers.get(chatId))
    timers.set(chatId, setTimeout(() => {
      timers.delete(chatId)
      respond(chatId).catch(error => logger.warn(`[crm-bot] чат ${chatId.slice(-4)}: ${error.message}`))
    }, WAIT_MS))
    timers.get(chatId).unref?.()
  }

  // ── ответ ─────────────────────────────────────────────────────────────
  async function channelFor(chatId, rows) {
    const known = [...rows].reverse().find(r => r.channel_id)?.channel_id
    if (known)
      return known
    const channels = await wazzup('GET', '/channels')
    const active = (channels ?? []).find(c => c.state === 'active' && ['wapi', 'whatsapp'].includes(c.transport))
    if (!active)
      throw new BotError('В Wazzup нет работающего номера WhatsApp', 503)
    return active.channelId
  }

  /** Отправить текст клиенту через Wazzup и записать в переписку. */
  async function send(chatId, channelId, text, { author, userId, client }) {
    const res = await wazzup('POST', '/message', {
      channelId,
      chatType: 'whatsapp',
      chatId,
      text,
      ...(userId ? { crmUserId: userId } : {}),
    })
    // эхо из вебхука могло прийти раньше — тогда только уточняем автора
    await db('crm_wa_messages').insert({
      wazzup_id: res?.messageId ?? null,
      channel_id: channelId,
      chat_id: chatId,
      client: client ?? null,
      direction: 'out',
      author,
      author_id: userId ?? null,
      text,
      created_at: new Date(),
    }).onConflict('wazzup_id').merge(['author', 'author_id'])
  }

  async function notifyHandoff(chatId, client, reason) {
    const deal = client
      ? await db('crm_deals').where({ client: client.id }).whereNotIn('stage', ['done', 'lost']).orderBy('id', 'desc').first('id', 'manager')
      : null
    const lead = client && !deal ? await db('crm_leads').where({ client: client.id, status: 'new' }).orderBy('id', 'desc').first('id', 'manager') : null
    const manager = deal?.manager ?? client?.manager ?? lead?.manager
    const recipients = manager ? [manager] : await staffIds()
    const who = client?.contact_name || client?.company_name || `+${chatId}`
    const text = `Бот передал вам WhatsApp: ${who}${reason ? ` — ${reason}` : ''}`.slice(0, 250)
    for (const recipient of new Set(recipients)) {
      await create('crm_notifications', { recipient, kind: 'chat', deal: deal?.id ?? null, lead: lead?.id ?? null, text })
    }
  }

  async function limitsOk(chatId) {
    const dayAgo = new Date(Date.now() - 86400000)
    const [{ n: chat }] = await db('crm_bot_replies').where({ chat_id: chatId }).where('created_at', '>=', dayAgo).count({ n: '*' })
    const [{ n: all }] = await db('crm_bot_replies').where('created_at', '>=', dayAgo).count({ n: '*' })
    return Number(chat) < PER_CHAT_DAY && Number(all) < PER_DAY
  }

  /**
   * Подготовить (и в режиме auto — отправить) ответ на последние сообщения клиента в чате.
   * force — по кнопке менеджера: без проверки режима и «последним писал клиент».
   */
  async function respond(chatId, { force = false, instruction = '', draft = '' } = {}) {
    if (running.has(chatId))
      throw new BotError('Бот уже готовит ответ в этом чате', 409)
    running.add(chatId)
    try {
      const s = await settings()
      if (!force && s.mode === 'off')
        return null
      const rows = await history(chatId)
      const last = rows.at(-1)
      if (!force && last?.author !== 'client')
        return null // кто-то уже ответил
      if (!force && !await limitsOk(chatId)) {
        logger.warn(`[crm-bot] лимит ответов: чат …${chatId.slice(-4)}`)
        return null
      }
      const messages = toMessages(rows)
      if (!messages.length)
        throw new BotError('В переписке нет сообщений клиента')
      const client = await clientByChat(chatId)
      const channelId = await channelFor(chatId, rows)
      const extra = instruction
        ? `Менеджер просит переписать черновик ответа.\nЧерновик: ${draft}\nПросьба менеджера: ${instruction}`
        : ''
      const provider = s.provider
      const model = s.models[provider]
      const question = rows.filter(r => r.author === 'client').slice(-3).map(r => r.text).join('\n').slice(0, 1000)

      let answer
      try {
        answer = await ask({ provider, model, system: await systemPrompt(s), context: await contextFor(client, extra), messages })
      }
      catch (error) {
        if (!force)
          await db('crm_bot_replies').insert({ chat_id: chatId, channel_id: channelId, client: client?.id ?? null, question, status: 'failed', provider, model, error: error.message })
        throw error
      }

      // режим auto: отвечаем сами, если сотрудник не ведёт этот чат прямо сейчас
      const since = new Date(Date.now() - s.takeoverHours * 3600000)
      const staffActive = s.takeoverHours > 0 && rows.some(r => r.author === 'staff' && new Date(r.created_at) >= since)
      const auto = !force && s.mode === 'auto' && !staffActive

      if (!force)
        await db('crm_bot_replies').where({ chat_id: chatId, status: 'pending' }).update({ status: 'stale' })
      const base = { chat_id: chatId, channel_id: channelId, client: client?.id ?? null, question, answer: answer.reply, handoff: answer.handoff, reason: answer.reason, provider, model }

      if (auto) {
        await send(chatId, channelId, answer.reply, { author: 'bot', client: client?.id })
        const [row] = await db('crm_bot_replies').insert({ ...base, status: 'auto', sent_at: new Date() }).returning('id')
        if (answer.handoff)
          await notifyHandoff(chatId, client, answer.reason)
        logger.info(`[crm-bot] ответил в чате …${chatId.slice(-4)}${answer.handoff ? ', передал менеджеру' : ''}`)
        return { id: row?.id ?? row, ...answer, status: 'auto' }
      }
      if (force)
        return { ...answer, provider, model }
      const [row] = await db('crm_bot_replies').insert({ ...base, status: 'pending' }).returning('id')
      return { id: row?.id ?? row, ...answer, status: 'pending' }
    }
    finally {
      running.delete(chatId)
    }
  }

  // ── доступ ────────────────────────────────────────────────────────────
  /** Менеджер работает с чатом своего клиента: закреплён, его сделка или его заявка. Руководитель — со всеми. */
  async function allowedClients(accountability) {
    if (accountability.admin)
      return null
    const me = accountability.user
    const own = await db('customer_profiles').where({ manager: me }).pluck('id')
    const deals = await db('crm_deals').where({ manager: me }).whereNotNull('client').pluck('client')
    const leads = await db('crm_leads').where({ manager: me, status: 'new' }).whereNotNull('client').pluck('client')
    return new Set([...own, ...deals, ...leads])
  }

  async function replyFor(accountability, id) {
    const row = await db('crm_bot_replies').where({ id: Number(id) || 0 }).first()
    if (!row)
      throw new BotError('Подсказка не найдена', 404)
    const allowed = await allowedClients(accountability)
    if (allowed && !allowed.has(row.client))
      throw new BotError('Это чат другого менеджера', 403)
    return row
  }

  // ── маршруты для CRM ──────────────────────────────────────────────────
  /**
   * @param {import('express').Router} router
   * @param {(fn: Function) => Function} route  проверка «сотрудник CRM» и ошибки
   */
  function routes(router, route) {
    const headOnly = (req) => {
      if (!req.accountability.admin)
        throw new BotError('Настраивает бота руководитель', 403)
    }

    router.get('/bot/settings', route(async (req, res) => {
      const s = await settings()
      const dayAgo = new Date(Date.now() - 86400000)
      const [{ n: today }] = await db('crm_bot_replies').whereIn('status', ['auto', 'sent']).where('created_at', '>=', dayAgo).count({ n: '*' })
      res.json({
        data: {
          ...s,
          keys: Object.fromEntries(Object.keys(PROVIDERS).map(p => [p, hasKey(p)])),
          today: Number(today) || 0,
          ...(req.accountability.admin ? {} : { knowledge: undefined }),
        },
      })
    }))

    router.patch('/bot/settings', route(async (req, res) => {
      headOnly(req)
      res.json({ data: await saveSettings(req.body ?? {}) })
    }))

    router.get('/bot/models', route(async (req, res) => {
      headOnly(req)
      const provider = String(req.query.provider ?? '')
      if (!PROVIDERS[provider])
        throw new BotError('Неизвестная нейросеть')
      res.json({ data: await listModels(provider) })
    }))

    /** Проверка бота без WhatsApp: руководитель пишет как клиент, бот отвечает, никому ничего не уходит. */
    router.post('/bot/test', route(async (req, res) => {
      headOnly(req)
      const s = await settings()
      const provider = PROVIDERS[req.body?.provider] ? req.body.provider : s.provider
      const model = String(req.body?.model || s.models[provider] || '')
      const dialog = (Array.isArray(req.body?.messages) ? req.body.messages : [])
        .slice(-HISTORY)
        .map(m => ({ role: m?.role === 'assistant' ? 'assistant' : 'user', content: String(m?.content ?? '').slice(0, 2000) }))
        .filter(m => m.content.trim())
      while (dialog.length && dialog[0].role !== 'user')
        dialog.shift()
      if (!dialog.length || dialog.at(-1).role !== 'user')
        throw new BotError('Напишите сообщение как клиент')
      const answer = await ask({ provider, model, system: await systemPrompt(s), context: await contextFor(null, 'Это проверка бота руководителем, не настоящий клиент.'), messages: dialog })
      res.json({ data: { ...answer, provider, model } })
    }))

    /** Подсказки бота: ждущие ответа и последние ответы бота — по чатам, доступным сотруднику. */
    router.get('/bot/replies', route(async (req, res) => {
      await init()
      const allowed = await allowedClients(req.accountability)
      const weekAgo = new Date(Date.now() - 7 * 86400000)
      const rows = await db('crm_bot_replies as r')
        .leftJoin('customer_profiles as c', 'c.id', 'r.client')
        .whereIn('r.status', ['pending', 'auto', 'sent', 'failed'])
        .where('r.created_at', '>=', weekAgo)
        .modify(q => allowed && q.whereIn('r.client', [...allowed]))
        .orderBy('r.created_at', 'desc')
        .limit(80)
        .select('r.id', 'r.chat_id', 'r.client', 'r.question', 'r.answer', 'r.handoff', 'r.reason', 'r.status', 'r.error', 'r.provider', 'r.model', 'r.created_at', 'r.sent_at', 'r.sent_by', 'c.company_name', 'c.contact_name')
      res.json({ data: rows })
    }))

    router.post('/bot/replies/:id/send', route(async (req, res) => {
      const row = await replyFor(req.accountability, req.params.id)
      if (row.status !== 'pending')
        throw new BotError(row.status === 'stale' ? 'Клиент уже написал ещё — обновите подсказку' : 'Эта подсказка уже обработана', 409)
      const text = String(req.body?.text ?? row.answer ?? '').trim().slice(0, 3000)
      if (!text)
        throw new BotError('Пустой ответ')
      await send(row.chat_id, row.channel_id, text, { author: 'staff', userId: req.accountability.user, client: row.client })
      await db('crm_bot_replies').where({ id: row.id }).update({ status: 'sent', answer: text, sent_at: new Date(), sent_by: req.accountability.user })
      res.json({ data: { ok: true } })
    }))

    router.post('/bot/replies/:id/rewrite', route(async (req, res) => {
      const row = await replyFor(req.accountability, req.params.id)
      if (row.status !== 'pending')
        throw new BotError('Эта подсказка уже обработана', 409)
      const instruction = String(req.body?.instruction ?? '').trim().slice(0, 500) || 'Перепиши по-другому'
      const answer = await respond(row.chat_id, { force: true, instruction, draft: String(req.body?.draft ?? row.answer ?? '') })
      await db('crm_bot_replies').where({ id: row.id }).update({ answer: answer.reply, handoff: answer.handoff, reason: answer.reason, provider: answer.provider, model: answer.model })
      res.json({ data: { answer: answer.reply, handoff: answer.handoff, reason: answer.reason } })
    }))

    router.post('/bot/replies/:id/dismiss', route(async (req, res) => {
      const row = await replyFor(req.accountability, req.params.id)
      await db('crm_bot_replies').where({ id: row.id, status: 'pending' }).update({ status: 'dismissed' })
      res.json({ data: { ok: true } })
    }))
  }

  return { init, record, routes, BotError }
}

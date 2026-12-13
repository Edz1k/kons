/**
 * CRM: правила, которые нельзя доверить браузеру. Права Directus отсекают чужое (менеджер видит свои сделки,
 * цех — только заказы в работе без денег), а здесь — то, что зависит от состояния сделки:
 *
 *  - готовность заказа подтверждает только цех: «Отгрузка» и «Закрыта» без готового производства нельзя
 *    (кроме сделок «без нанесения»); сделка без нанесения в цех не идёт;
 *  - переход в «Производство» ставит заказ в очередь цеха; «Готов» в цеху переводит сделку в «Отгрузку»
 *    и шлёт уведомление менеджеру (с пометкой, если сделали меньше, чем заказано);
 *  - отказ записывает, с какой стадии, когда и кто;
 *  - менеджер не может взять клиента или сделку другого менеджера, не дублирует клиента по телефону/Instagram;
 *  - история сделки пишется сама: стадии, макет, ответственный, оплаты, цех;
 *  - позиция получает себестоимость товара со склада, когда к ней привязали товар (для маржи руководителя).
 *
 * Производные поля пишем в action через knex — у сотрудника на них нет прав, и это правильно.
 */

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»
const ROLE_PRODUCTION = '3e640e9e-04d1-47ca-80d6-ae7098a048d3' // «CRM: производство»

const STAGE_NAME = {
  new: 'Новая',
  calc: 'Расчёт и КП',
  mock: 'Макет',
  pay: 'Предоплата',
  prod: 'Производство',
  ready: 'Отгрузка',
  done: 'Закрыта',
  lost: 'Отказ',
}
const MOCKUP_NAME = { none: 'нет макета', wait: 'макет на согласовании', ok: 'макет утверждён' }

let InvalidPayloadError = null

async function errors() {
  if (!InvalidPayloadError) {
    const e = await import('@directus/errors').catch(() => ({}))
    InvalidPayloadError = e.InvalidPayloadError ?? null
  }
}

async function invalid(message) {
  await errors()
  return InvalidPayloadError
    ? new InvalidPayloadError({ reason: message })
    : Object.assign(new Error(message), { status: 400, code: 'INVALID_PAYLOAD' })
}

async function forbidden(message) {
  await errors()
  // у ForbiddenError Directus текст фиксированный — для понятного сообщения отдаём 400 с причиной
  return InvalidPayloadError
    ? new InvalidPayloadError({ reason: message })
    : Object.assign(new Error(message), { status: 403, code: 'FORBIDDEN' })
}

/** Роль сотрудника: head (администратор), mgr, prod; null — системный вызов (расширения, миграции). */
function roleOf(accountability) {
  if (!accountability?.user)
    return null
  if (accountability.admin)
    return 'head'
  const roles = accountability.roles ?? (accountability.role ? [accountability.role] : [])
  if (roles.includes(ROLE_MANAGER))
    return 'mgr'
  if (roles.includes(ROLE_PRODUCTION))
    return 'prod'
  return 'other'
}

const digits = s => String(s ?? '').replace(/\D/g, '')
const phoneKeys = s => String(s ?? '').split(/[,;]/).map(x => digits(x).slice(-10)).filter(x => x.length === 10)
const igKeys = s => String(s ?? '').toLowerCase().split(/[,;\s]+/).map(x => x.replace(/^@/, '')).filter(x => x.length > 1)
const money = n => `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₸`

/** Пересчёт «в резерве» у вариантов — то же, что делает расширение reservations, но внутри транзакции. */
async function recalcReserved(db, variantIds) {
  const ids = [...new Set(variantIds.filter(Boolean))]
  if (!ids.length)
    return
  await db.raw(`
    update product_variants v set
      reserved_qty = coalesce((select sum(r.quantity) from reservations r where r.variant = v.id and r.status = 'active' and r.expires_at > now()), 0),
      reserved_until = (select min(r.expires_at) from reservations r where r.variant = v.id and r.status = 'active' and r.expires_at > now())
    where v.id = any(?)`, [ids])
}

/** Резервы сайта по сделке («В заказе №…»): склад выдал — confirmed, отказ — cancelled. Товар перестаёт числиться в резерве. */
async function closeOrderReservations(db, dealNumber, status, user = null) {
  const rows = await db('reservations').where({ status: 'active', manager_note: `В заказе №${dealNumber}` }).select('id', 'variant')
  if (!rows.length)
    return 0
  await db('reservations').whereIn('id', rows.map(r => r.id)).update({ status, resolved_at: new Date(), resolved_by: user })
  await recalcReserved(db, rows.map(r => r.variant))
  return rows.length
}

/** Резерв, ушедший в заказ, держим, пока склад не выдаст товар (или сделка не уйдёт в отказ), — но не дольше 30 дней. */
const ORDER_HOLD_MS = 30 * 24 * 60 * 60 * 1000

/**
 * Файлы CRM (фото готовых заказов и позиций, вложения писем) — в закрытой папке. Гость сайта и покупатель
 * видят только файлы вне её (картинки товаров); у сотрудников CRM свои права на все файлы.
 * Тот же id — в CRM (apps/crm/src/api/directus.ts → CRM_FILES_FOLDER) и в crm-kp.
 */
export const CRM_FILES_FOLDER = '4b1d7c2e-9a35-4f60-8e1b-c7a2d93f05e6'
const PUBLIC_POLICY_NAMES = ['$t:public_label', 'Customer API']
const NOT_CRM_FILE = { _or: [{ folder: { _null: true } }, { folder: { _neq: CRM_FILES_FOLDER } }] }

export default ({ filter, action }, { database: rootDb, logger, services, getSchema }) => {
  /** Старое состояние сделок между filter и action одного сохранения. */
  const before = new Map()

  const userName = async (db, id) => {
    if (!id)
      return 'Система'
    const u = await db('directus_users').where({ id }).first('first_name', 'last_name')
    return [u?.first_name, u?.last_name].filter(Boolean).join(' ') || 'Сотрудник'
  }

  async function log(db, deal, text, user) {
    await db('crm_deal_log').insert({ deal, text, user_created: user ?? null })
  }

  async function notify(db, { recipient, deal = null, lead = null, kind = 'system', text, warn = false }) {
    if (recipient)
      await db('crm_notifications').insert({ recipient, deal, lead, kind, text, warn })
  }

  /** Менеджер работает только со своими (или ничьими) клиентами. */
  async function assertClientFree(db, clientId, user) {
    if (!clientId)
      return
    const c = await db('customer_profiles').where({ id: clientId }).first('manager', 'company_name')
    if (c?.manager && c.manager !== user)
      throw await forbidden(`Клиент «${c.company_name ?? clientId}» закреплён за другим менеджером. Передать клиента может руководитель`)
  }

  // ── склад: сделка в производстве → заявка на выдачу ────────────────────
  /**
   * Пока сделка в «Производстве», у склада висит заявка «ждёт выдачи» с позициями сделки, привязанными
   * к складу (вариант товара). Позиции без привязки — в комментарии заявки, чтобы кладовщик их видел.
   * Позиции поменяли — невыданная заявка обновляется; выданную не трогаем.
   */
  async function syncWarehouseRequest(db, dealId, user) {
    const deal = await db('crm_deals').where({ id: dealId }).first()
    if (!deal || deal.stage !== 'prod' || deal.no_print)
      return
    const current = deal.warehouse_request ? await db('wh_requests').where({ id: deal.warehouse_request }).first() : null
    if (current && current.status === 'done')
      return

    const items = await db('crm_deal_items').where({ deal: dealId }).orderBy(['sort', 'id'])
    const byVariant = new Map()
    for (const i of items) {
      const q = Math.round(Number(i.quantity) || 0)
      if (i.variant && q > 0)
        byVariant.set(i.variant, (byVariant.get(i.variant) ?? 0) + q)
    }
    const free = items.filter(i => !i.variant && (i.name || '').trim()).map(i => `${i.name.trim()} — ${Math.round(Number(i.quantity) || 0)} шт`)

    if (!byVariant.size) {
      if (current?.status === 'new') {
        await db('wh_requests').where({ id: current.id }).update({ status: 'cancelled' })
        await log(db, dealId, 'Заявка складу отменена: в сделке нет товаров со склада', user)
      }
      return
    }

    const client = deal.client ? await db('customer_profiles').where({ id: deal.client }).first('company_name') : null
    const header = {
      deal_ref: String(deal.number),
      client_name: client?.company_name ?? null,
      manager_name: deal.manager ? await userName(db, deal.manager) : null,
      note: [
        deal.title,
        deal.deadline ? `Срок: ${new Date(deal.deadline).toLocaleDateString('ru-RU')}` : null,
        free.length ? `Не со склада: ${free.join('; ')}` : null,
      ].filter(Boolean).join('\n') || null,
    }
    const lines = [...byVariant].map(([variant, quantity]) => ({ variant, quantity }))

    if (current?.status === 'new') {
      await db('wh_requests').where({ id: current.id }).update(header)
      await db('wh_request_lines').where({ request: current.id }).delete()
      await db('wh_request_lines').insert(lines.map(l => ({ ...l, request: current.id })))
      return
    }
    const [created] = await db('wh_requests').insert({ ...header, status: 'new' }).returning('id')
    const requestId = created?.id ?? created
    await db('wh_request_lines').insert(lines.map(l => ({ ...l, request: requestId })))
    await db('crm_deals').where({ id: dealId }).update({ warehouse_request: requestId })
    await log(db, dealId, `Заявка складу на выдачу: ${lines.length} поз., ${lines.reduce((a, l) => a + l.quantity, 0)} шт`, user)
  }

  /** Сделку вернули из производства или отказ — невыданная заявка складу больше не нужна. */
  async function cancelWarehouseRequest(db, dealId, user) {
    const deal = await db('crm_deals').where({ id: dealId }).first('warehouse_request')
    if (!deal?.warehouse_request)
      return
    const cancelled = await db('wh_requests').where({ id: deal.warehouse_request, status: 'new' }).update({ status: 'cancelled' })
    if (cancelled) {
      await db('crm_deals').where({ id: dealId }).update({ warehouse_request: null })
      await log(db, dealId, 'Заявка складу отменена', user)
    }
  }

  async function assertOwnDeal(db, dealId, user, role) {
    if (role === 'head' || role === null)
      return
    const d = await db('crm_deals').where({ id: dealId }).first('manager', 'stage')
    if (!d)
      throw await invalid('Сделка не найдена')
    if (role === 'mgr' && d.manager !== user)
      throw await forbidden('Это сделка другого менеджера')
    if (role === 'prod' && !['pay', 'prod'].includes(d.stage))
      throw await forbidden('Заказ не в работе цеха')
  }

  // ── клиенты: менеджер не дублирует чужого клиента ──────────────────────
  async function checkClientClash(payload, keys, accountability, db) {
    if (roleOf(accountability) !== 'mgr')
      return
    const phones = phoneKeys(payload.phone)
    const igs = igKeys(payload.instagram)
    if (!phones.length && !igs.length)
      return
    const others = await db('customer_profiles')
      .whereNotNull('manager')
      .whereNot('manager', accountability.user)
      .modify(q => keys?.length && q.whereNotIn('id', keys))
      .select('id', 'phone', 'instagram')
    const clash = others.find(o => phoneKeys(o.phone).some(k => phones.includes(k)) || igKeys(o.instagram).some(k => igs.includes(k)))
    if (clash)
      throw await forbidden('Этот телефон или аккаунт уже у клиента другого менеджера. Передать клиента может руководитель')
  }

  filter('customer_profiles.items.create', async (payload, _meta, { accountability, database }) => {
    await checkClientClash(payload, [], accountability, database ?? rootDb)
    // У сотрудников есть и политика покупателя сайта; её пресет user = $CURRENT_USER привязал бы клиента,
    // которого сотрудник заводит в CRM, к его собственному аккаунту. Сайт свой профиль создаёт с явным user.
    // Фильтр срабатывает до пресетов, а значения из запроса пресеты не перекрывают.
    if (['mgr', 'prod'].includes(roleOf(accountability)) && !('user' in payload))
      return { ...payload, user: null }
    return payload
  })
  filter('customer_profiles.items.update', async (payload, meta, { accountability, database }) => {
    await checkClientClash(payload, meta.keys, accountability, database ?? rootDb)
    return payload
  })

  // ── сделки ─────────────────────────────────────────────────────────────
  filter('crm_deals.items.create', async (payload, _meta, { accountability, database }) => {
    const db = database ?? rootDb
    const role = roleOf(accountability)
    if (role === 'mgr')
      await assertClientFree(db, payload.client, accountability.user)
    if (payload.no_print && payload.stage === 'prod')
      throw await invalid('Заказ без нанесения не идёт в производство')
    if (['ready', 'done'].includes(payload.stage) && !payload.no_print && role !== null)
      throw await invalid('Готовность заказа подтверждает производство')
    return payload
  })

  action('crm_deals.items.create', async ({ key, payload }, { database, accountability }) => {
    const db = database ?? rootDb
    const user = accountability?.user ?? null
    const deal = await db('crm_deals').where({ id: key }).first()
    const patch = {}
    if (deal.stage === 'prod' && !deal.pr_state)
      patch.pr_state = 'queue'
    if (deal.stage === 'lost')
      Object.assign(patch, { lost_from: 'new', lost_at: new Date(), lost_by: user })
    if (Object.keys(patch).length)
      await db('crm_deals').where({ id: key }).update(patch)
    await log(db, key, `Сделка создана${payload.stage && payload.stage !== 'new' ? ` на стадии «${STAGE_NAME[payload.stage]}»` : ''}`, user)
    // ничейный клиент закрепляется за менеджером сделки
    if (deal.client && deal.manager)
      await db('customer_profiles').where({ id: deal.client }).whereNull('manager').update({ manager: deal.manager })
    if (deal.stage === 'prod')
      await syncWarehouseRequest(db, key, user)
  })

  filter('crm_deals.items.update', async (payload, meta, { accountability, database }) => {
    const db = database ?? rootDb
    const role = roleOf(accountability)
    const olds = await db('crm_deals').whereIn('id', meta.keys ?? [])
    for (const old of olds) {
      before.set(old.id, old)
      if (role === null)
        continue
      const stage = payload.stage ?? old.stage
      const noPrint = payload.no_print ?? old.no_print

      if (role === 'mgr' && payload.client !== undefined && payload.client !== old.client)
        await assertClientFree(db, payload.client, accountability.user)
      if (payload.no_print && !old.no_print && (old.pr_state || old.stage === 'prod'))
        throw await invalid('Заказ уже был в цеху: «Без нанесения» поставить нельзя')
      if (noPrint && stage === 'prod')
        throw await invalid('Заказ без нанесения не идёт в производство')
      if (payload.stage && payload.stage !== old.stage && ['ready', 'done'].includes(payload.stage)
        && !noPrint && old.pr_state !== 'done' && role !== 'prod') {
        throw await invalid('Готовность заказа подтверждает производство')
      }
      if (role === 'prod' && payload.pr_state === 'done' && old.pr_state !== 'work' && old.pr_state !== 'done')
        throw await invalid('Сначала возьмите заказ в работу')
    }
    return payload
  })

  action('crm_deals.items.update', async ({ keys, payload }, { database, accountability }) => {
    const db = database ?? rootDb
    const user = accountability?.user ?? null
    for (const id of keys) {
      const old = before.get(Number(id)) ?? before.get(id)
      before.delete(Number(id))
      const deal = await db('crm_deals').where({ id }).first()
      if (!deal || !old)
        continue
      const patch = {}
      const notes = []

      if (payload.stage && payload.stage !== old.stage) {
        notes.push(`Стадия: ${STAGE_NAME[old.stage]} → ${STAGE_NAME[deal.stage]}`)
        if (deal.stage === 'prod' && (!deal.pr_state || deal.pr_state === 'done'))
          patch.pr_state = 'queue'
        if (deal.stage === 'lost')
          Object.assign(patch, { lost_from: old.stage, lost_at: new Date(), lost_by: user })
        // заказ с сайта: отказ — товар возвращается в продажу; отгружен без выдачи со склада — резерв закрыт
        if (['lost', 'done'].includes(deal.stage)) {
          const closed = await closeOrderReservations(db, deal.number, deal.stage === 'lost' ? 'cancelled' : 'confirmed', user)
          if (closed)
            notes.push(`Резерв клиента на сайте ${deal.stage === 'lost' ? 'снят, товар снова в продаже' : 'закрыт'}: ${closed} поз.`)
        }
      }
      if (payload.mockup && payload.mockup !== old.mockup)
        notes.push(`Макет: ${MOCKUP_NAME[deal.mockup]}`)
      if (payload.manager !== undefined && payload.manager !== old.manager)
        notes.push(`Ответственный: ${await userName(db, deal.manager)}`)
      if (payload.deadline !== undefined && String(payload.deadline ?? '') !== String(old.deadline ?? ''))
        notes.push(deal.deadline ? `Срок: ${new Date(deal.deadline).toLocaleDateString('ru-RU')}` : 'Срок снят')

      // цех
      if (payload.pr_state && payload.pr_state !== old.pr_state) {
        if (deal.pr_state === 'work') {
          Object.assign(patch, { pr_started_at: new Date(), pr_by: user })
          notes.push(`${await userName(db, user)} взял(а) заказ в работу`)
        }
        if (deal.pr_state === 'done') {
          Object.assign(patch, { pr_finished_at: new Date(), pr_by: user, stage: 'ready' })
          const items = await db('crm_deal_items').where({ deal: id }).orderBy(['sort', 'id']).select('quantity')
          const ordered = items.reduce((a, i) => a + Number(i.quantity || 0), 0)
          const made = Array.isArray(deal.pr_quantities) || typeof deal.pr_quantities === 'string'
            ? (typeof deal.pr_quantities === 'string' ? JSON.parse(deal.pr_quantities) : deal.pr_quantities).reduce((a, q) => a + Number(q || 0), 0)
            : ordered
          const client = deal.client ? await db('customer_profiles').where({ id: deal.client }).first('company_name') : null
          const text = `№${deal.number} ${client?.company_name ?? ''} готов: ${made} из ${ordered} шт${deal.pr_note ? `. ${deal.pr_note}` : ''}`.replace(/\s+/g, ' ')
          notes.push(`Готово в цеху: ${made} из ${ordered} шт`)
          await notify(db, { recipient: deal.manager, deal: deal.id, kind: 'ready', text, warn: made < ordered })
        }
      }

      if (Object.keys(patch).length)
        await db('crm_deals').where({ id }).update(patch)
      for (const text of notes)
        await log(db, id, text, user)

      // склад: в производство — заявка на выдачу; вернули назад или отказ — невыданную отменяем
      if (payload.stage && payload.stage !== old.stage) {
        if (deal.stage === 'prod')
          await syncWarehouseRequest(db, id, user)
        else if (['new', 'calc', 'mock', 'pay', 'lost'].includes(deal.stage))
          await cancelWarehouseRequest(db, id, user)
      }

      if (deal.client && deal.manager)
        await db('customer_profiles').where({ id: deal.client }).whereNull('manager').update({ manager: deal.manager })
    }
  })

  // ── позиции, оплаты, история: только по своей сделке ───────────────────
  for (const collection of ['crm_deal_items', 'crm_payments', 'crm_deal_log']) {
    filter(`${collection}.items.create`, async (payload, _meta, { accountability, database }) => {
      const role = roleOf(accountability)
      if (role === 'prod' && collection !== 'crm_deal_log')
        throw await forbidden('Нет доступа')
      await assertOwnDeal(database ?? rootDb, payload.deal, accountability?.user, role)
      return payload
    })
  }

  // позиции сделки в производстве поменяли — обновляем невыданную заявку складу
  const dealsOfDeletedItems = new Map()
  filter('crm_deal_items.items.delete', async (keys, _meta, { database }) => {
    const rows = await (database ?? rootDb)('crm_deal_items').whereIn('id', keys).select('id', 'deal')
    for (const r of rows)
      dealsOfDeletedItems.set(r.id, r.deal)
    return keys
  })
  async function syncItemsDeals(db, dealIds, user) {
    for (const dealId of new Set(dealIds.filter(Boolean)))
      await syncWarehouseRequest(db, dealId, user)
  }

  /**
   * Себестоимость позиции (cost, видит только руководитель — см. crm-stats): выбрали товар со склада — берём
   * его себестоимость, если на складе она указана. Менеджеру поле не открыто, поэтому пишем через knex.
   * Руководитель, приславший cost сам, главнее склада. Дальше её держит в курсе склад (warehouse-guard).
   */
  async function fillItemCosts(db, keys, payload) {
    if (!payload || payload.variant === undefined || payload.variant === null || payload.cost !== undefined)
      return
    const v = await db('product_variants').where({ id: payload.variant }).first('cost_price')
    if (v?.cost_price !== null && v?.cost_price !== undefined)
      await db('crm_deal_items').whereIn('id', keys).update({ cost: v.cost_price })
  }

  action('crm_deal_items.items.create', async ({ key, payload }, { database, accountability }) => {
    const db = database ?? rootDb
    await fillItemCosts(db, [key], payload)
    const item = await db('crm_deal_items').where({ id: key }).first('deal')
    await syncItemsDeals(db, [item?.deal], accountability?.user)
  })
  action('crm_deal_items.items.update', async ({ keys, payload }, { database, accountability }) => {
    const db = database ?? rootDb
    await fillItemCosts(db, keys, payload)
    const rows = await db('crm_deal_items').whereIn('id', keys).select('deal')
    await syncItemsDeals(db, rows.map(r => r.deal), accountability?.user)
  })
  action('crm_deal_items.items.delete', async ({ keys }, { database, accountability }) => {
    const dealIds = keys.map(k => dealsOfDeletedItems.get(Number(k)) ?? dealsOfDeletedItems.get(k))
    keys.forEach(k => dealsOfDeletedItems.delete(Number(k)))
    await syncItemsDeals(database ?? rootDb, dealIds, accountability?.user)
  })

  action('crm_payments.items.create', async ({ key }, { database, accountability }) => {
    const db = database ?? rootDb
    const p = await db('crm_payments').where({ id: key }).first()
    if (p)
      await log(db, p.deal, `Оплата ${money(p.amount)}${p.note ? ` (${p.note})` : ''}`, accountability?.user)
  })

  filter('crm_payments.items.delete', async (keys, _meta, { accountability, database }) => {
    const db = database ?? rootDb
    const rows = await db('crm_payments').whereIn('id', keys)
    for (const p of rows)
      await log(db, p.deal, `Удалён платёж ${money(p.amount)}${p.note ? ` (${p.note})` : ''}`, accountability?.user)
    return keys
  })

  // ── удаление сделки: только руководитель ───────────────────────────────
  // Позиции, оплаты и история удаляются вместе со сделкой (каскад в базе); уведомления, заявки с сайта
  // и письма отвязываются. Заявку складу база не знает — невыданную отменяем, иначе склад выдаст товар
  // по сделке, которой нет. Выданную не трогаем: товар уже ушёл, документ остаётся.
  filter('crm_deals.items.delete', async (keys, _meta, { accountability, database }) => {
    const role = roleOf(accountability)
    if (role !== 'head' && role !== null)
      throw await forbidden('Удалить сделку может только руководитель')
    const db = database ?? rootDb
    const requests = await db('crm_deals').whereIn('id', keys).whereNotNull('warehouse_request').pluck('warehouse_request')
    if (requests.length)
      await db('wh_requests').whereIn('id', requests).where({ status: 'new' }).update({ status: 'cancelled' })
    return keys
  })

  // ── заявки: менеджер берёт себе, руководитель назначает ────────────────
  filter('crm_leads.items.update', async (payload, meta, { accountability, database }) => {
    const role = roleOf(accountability)
    if (role === 'mgr' && payload.manager !== undefined && payload.manager !== accountability.user)
      throw await forbidden('Заявку можно взять только себе. Назначает руководитель')
    if (payload.manager !== undefined) {
      const db = database ?? rootDb
      for (const l of await db('crm_leads').whereIn('id', meta.keys ?? []))
        before.set(`lead:${l.id}`, l)
    }
    return payload
  })

  action('crm_leads.items.update', async ({ keys, payload }, { database, accountability }) => {
    if (payload.manager === undefined)
      return
    const db = database ?? rootDb
    for (const id of keys) {
      const old = before.get(`lead:${id}`)
      before.delete(`lead:${id}`)
      // взял заявку («Взять себе» или назначил руководитель) — ничей клиент сразу закрепляется за ним
      if (payload.manager) {
        const lead = await db('crm_leads').where({ id }).first('client')
        if (lead?.client)
          await db('customer_profiles').where({ id: lead.client }).whereNull('manager').update({ manager: payload.manager })
      }
      if (!payload.manager || payload.manager === old?.manager || payload.manager === accountability?.user)
        continue
      const l = await db('crm_leads').where({ id }).first()
      await notify(db, { recipient: payload.manager, lead: Number(id), kind: 'lead', text: `Вам назначена заявка: ${l.sender ?? ''} — ${String(l.text ?? '').slice(0, 90)}` })
    }
  })

  // ── заказ из личного кабинета без менеджера: сделку создали из заявки — переносим товары резерва ──
  // Сайт помечает такие резервы «В заказе» (без номера). Как только у заявки появилась сделка, каждый резерв
  // клиента становится отдельной позицией сделки (товар, цвет, количество, цена со скидкой), а резерв получает
  // пометку «В заказе №…» — повторно он никуда не попадёт.
  action('crm_leads.items.update', async ({ keys, payload }) => {
    if (!payload.deal)
      return
    try {
      for (const id of keys) {
        const lead = await rootDb('crm_leads').where({ id }).first('client', 'text')
        if (!lead?.client || !String(lead.text ?? '').startsWith('Заказ из личного кабинета'))
          continue
        const profile = await rootDb('customer_profiles').where({ id: lead.client }).first('user')
        if (!profile?.user)
          continue
        const rows = await rootDb('reservations as r')
          .leftJoin('products as p', 'p.id', 'r.product')
          .leftJoin('product_variants as v', 'v.id', 'r.variant')
          .leftJoin('colors as c', 'c.id', 'v.color')
          .where({ 'r.user': profile.user, 'r.status': 'active', 'r.manager_note': 'В заказе' })
          .orderBy('r.id')
          .select('r.id', 'r.variant', 'r.quantity', 'r.price_at_reserve', 'p.title', 'p.price', 'c.name as color')
        if (!rows.length)
          continue
        const deal = await rootDb('crm_deals').where({ id: payload.deal }).first('id', 'number')
        if (!deal)
          continue
        const last = await rootDb('crm_deal_items').where({ deal: deal.id }).max('sort as sort').first()
        // через сервис — CRM сразу видит позиции (обновление в реальном времени), срабатывают правила склада
        const items = new services.ItemsService('crm_deal_items', { schema: await getSchema(), knex: rootDb })
        let sort = Number(last?.sort ?? 0)
        for (const r of rows) {
          await items.createOne({
            deal: deal.id,
            sort: ++sort,
            name: [r.title ?? 'Товар', r.color].filter(Boolean).join(', ').slice(0, 250),
            quantity: r.quantity,
            price: Number(r.price_at_reserve ?? r.price ?? 0) || 0,
            variant: r.variant,
          })
        }
        await rootDb('reservations').whereIn('id', rows.map(r => r.id)).update({ manager_note: `В заказе №${deal.number}`, expires_at: new Date(Date.now() + ORDER_HOLD_MS) })
        await recalcReserved(rootDb, rows.map(r => r.variant))
        await log(rootDb, deal.id, `Из заказа клиента на сайте добавлены позиции: ${rows.length}`, null)
      }
    }
    catch (error) {
      logger.error(error, '[crm-rules] позиции из заказа с сайта')
    }
  })

  // ── файлы CRM — в закрытую папку ─────────────────────────────────────
  /** Переносит в закрытую папку файлы, на которые ссылаются сделки и позиции (без ids — все). */
  async function hideCrmFiles(ids) {
    const refs = ids
      ? ids.filter(Boolean)
      : [
          ...(await rootDb('crm_deals').whereNotNull('pr_photo').pluck('pr_photo')),
          ...(await rootDb('crm_deal_items').whereNotNull('photo').pluck('photo')),
        ]
    if (!refs.length)
      return 0
    return rootDb('directus_files')
      .whereIn('id', [...new Set(refs.map(String))])
      .where(q => q.whereNull('folder').orWhereNot('folder', CRM_FILES_FOLDER))
      .update({ folder: CRM_FILES_FOLDER })
  }
  const fileFields = p => [p?.pr_photo, p?.photo].filter(v => typeof v === 'string')
  for (const event of ['crm_deals.items.create', 'crm_deals.items.update', 'crm_deal_items.items.create', 'crm_deal_items.items.update']) {
    action(event, async ({ payload }) => {
      const ids = fileFields(payload)
      if (ids.length)
        await hideCrmFiles(ids).catch(error => logger.warn(`[crm-rules] файлы CRM: ${error.message}`))
    })
  }

  setTimeout(async () => {
    try {
      if (!(await rootDb('directus_folders').where({ id: CRM_FILES_FOLDER }).first('id')))
        await rootDb('directus_folders').insert({ id: CRM_FILES_FOLDER, name: 'CRM — закрыто', parent: null })
      // гость и покупатель: читать можно только файлы вне закрытой папки
      const policies = await rootDb('directus_policies').whereIn('name', PUBLIC_POLICY_NAMES).pluck('id')
      const rule = JSON.stringify(NOT_CRM_FILE)
      const changed = await rootDb('directus_permissions')
        .whereIn('policy', policies)
        .where({ collection: 'directus_files', action: 'read' })
        // permissions — json: сравниваем текстом (храним ровно JSON.stringify, второй старт ничего не меняет)
        .whereRaw('coalesce(permissions::text, \'\') <> ?', [rule])
        .update({ permissions: rule })
      const moved = await hideCrmFiles()
      logger.info(`[crm-rules] файлы CRM закрыты: права обновлены ${changed}, перенесено файлов ${moved}`)
    }
    catch (error) {
      logger.error(error, '[crm-rules] не удалось закрыть файлы CRM')
    }
  }, 9000).unref?.()

  logger.info('[crm-rules] правила CRM подключены')
}

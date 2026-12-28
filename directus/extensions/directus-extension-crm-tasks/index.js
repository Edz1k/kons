/**
 * CRM: задачи по сделке — «позвонить клиенту 12 декабря в 15:00».
 *
 *  - таблица crm_tasks (сделка, текст, срок, ответственный, выполнена, напомнили) и права менеджеров
 *    создаются сами при старте Directus, если их ещё нет;
 *  - менеджер ставит задачу только в своей сделке и только себе; руководитель — в любой и кому угодно
 *    (по умолчанию — менеджеру сделки);
 *  - в назначенное время ответственному приходит уведомление-напоминание (колокольчик и всплывашка в CRM);
 *    перенесли срок — напомним заново;
 *  - поставили и выполнили задачу — запись в истории сделки.
 */

const MANAGER_POLICY = 'c0e2293b-0a84-40de-bc91-5ff8ab39d539' // «CRM — менеджер»
const TZ = 'Asia/Almaty'
const MAX_TEXT = 500

const when = d => new Date(d).toLocaleString('ru-RU', { timeZone: TZ, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
function clip(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

export default ({ filter, action, schedule }, { services, getSchema, database: rootDb, logger }) => {
  async function invalid(message) {
    const e = await import('@directus/errors').catch(() => ({}))
    const Err = e.InvalidPayloadError
    return Err ? new Err({ reason: message }) : Object.assign(new Error(message), { status: 400 })
  }
  async function forbidden(message) {
    const e = await import('@directus/errors').catch(() => ({}))
    const Err = e.ForbiddenError
    return Err ? new Err({ reason: message }) : Object.assign(new Error(message), { status: 403 })
  }

  const items = async (collection, db) => new services.ItemsService(collection, { schema: await getSchema(), knex: db ?? rootDb })
  const log = (db, deal, text, user) => db('crm_deal_log').insert({ deal, text: clip(text, 1000), user_created: user ?? null })

  // ── таблица и права ────────────────────────────────────────────────────
  /**
   * Поле с проверкой «одно из списка» (CHECK … IN (…)): дописывает новое значение, если его ещё нет.
   * DDL не принимает параметры, поэтому значения подставляются как есть — только [a-z_].
   */
  async function allowValue(table, column, constraint, value) {
    const row = await rootDb('pg_constraint').where({ conname: constraint }).first(rootDb.raw('pg_get_constraintdef(oid) as def'))
    if (!row || row.def.includes(`'${value}'`))
      return
    const values = [...row.def.matchAll(/'([a-z_]+)'/g)].map(m => m[1])
    values.push(value)
    if (!values.every(v => /^[a-z_]+$/.test(v)) || !/^[a-z_]+$/.test(table + column + constraint))
      return
    await rootDb.transaction(async (trx) => {
      await trx.raw(`alter table ${table} drop constraint ${constraint}`)
      await trx.raw(`alter table ${table} add constraint ${constraint} check (${column} in (${values.map(v => `'${v}'`).join(', ')}))`)
    })
    logger.info(`[crm-tasks] ${table}.${column}: добавлено значение ${value}`)
  }

  async function ensureSchema() {
    // уведомления о задачах
    await allowValue('crm_notifications', 'kind', 'crm_notifications_kind_check', 'task')
    // «Откуда» в сделке: постоянный клиент
    await allowValue('crm_deals', 'source', 'crm_deals_source_check', 'regular')
    // …и продажа, проведённая в приложении склада (directus-extension-warehouse, POST /warehouse/sales)
    await allowValue('crm_deals', 'source', 'crm_deals_source_check', 'stock')
    // …и маркетплейс Satu.kz
    await allowValue('crm_deals', 'source', 'crm_deals_source_check', 'satu')
    await allowValue('crm_deals', 'source', 'crm_deals_source_check', 'wechat')
    const schema = await getSchema()
    if (!schema.collections.crm_tasks) {
      await new services.CollectionsService({ schema, knex: rootDb }).createOne({
        collection: 'crm_tasks',
        meta: { icon: 'alarm', note: 'Задачи по сделкам с напоминанием', hidden: false },
        schema: {},
        fields: [
          { field: 'id', type: 'integer', meta: { hidden: true, readonly: true }, schema: { is_primary_key: true, has_auto_increment: true } },
          { field: 'deal', type: 'integer', meta: { interface: 'select-dropdown-m2o', required: true }, schema: { is_nullable: false } },
          { field: 'text', type: 'text', meta: { interface: 'input-multiline', required: true }, schema: { is_nullable: false } },
          { field: 'due_at', type: 'timestamp', meta: { interface: 'datetime', required: true, note: 'Когда напомнить' }, schema: { is_nullable: false } },
          { field: 'assignee', type: 'uuid', meta: { interface: 'select-dropdown-m2o', special: ['m2o'], note: 'Кому напомнить' }, schema: { is_nullable: true } },
          { field: 'done_at', type: 'timestamp', meta: { interface: 'datetime' }, schema: { is_nullable: true } },
          { field: 'notified_at', type: 'timestamp', meta: { interface: 'datetime', readonly: true, note: 'Когда отправили напоминание' }, schema: { is_nullable: true } },
          { field: 'user_created', type: 'uuid', meta: { special: ['user-created'], readonly: true, hidden: true }, schema: { is_nullable: true } },
          { field: 'date_created', type: 'timestamp', meta: { special: ['date-created'], readonly: true, hidden: true }, schema: { is_nullable: true } },
        ],
      })
      const relations = new services.RelationsService({ schema: await getSchema(), knex: rootDb })
      await relations.createOne({ collection: 'crm_tasks', field: 'deal', related_collection: 'crm_deals', schema: { on_delete: 'CASCADE' } })
      await relations.createOne({ collection: 'crm_tasks', field: 'assignee', related_collection: 'directus_users', schema: { on_delete: 'SET NULL' } })
      await relations.createOne({ collection: 'crm_tasks', field: 'user_created', related_collection: 'directus_users', schema: { on_delete: 'SET NULL' } })
      logger.info('[crm-tasks] создана таблица crm_tasks')
    }

    const has = await rootDb('directus_permissions').where({ policy: MANAGER_POLICY, collection: 'crm_tasks' }).pluck('action')
    const mine = { assignee: { _eq: '$CURRENT_USER' } }
    const wanted = [
      // задачи видны всем, как и сделки
      { action: 'read', fields: ['*'], permissions: {} },
      // в какой сделке можно — проверяет фильтр ниже (только своя)
      { action: 'create', fields: ['deal', 'text', 'due_at'], permissions: {}, presets: { assignee: '$CURRENT_USER' } },
      { action: 'update', fields: ['text', 'due_at', 'done_at'], permissions: mine },
      { action: 'delete', fields: ['*'], permissions: mine },
    ].filter(p => !has.includes(p.action))
    if (wanted.length) {
      await new services.PermissionsService({ schema: await getSchema(), knex: rootDb })
        .createMany(wanted.map(p => ({ policy: MANAGER_POLICY, collection: 'crm_tasks', validation: null, presets: null, ...p })))
      logger.info(`[crm-tasks] права менеджеров: ${wanted.map(p => p.action).join(', ')}`)
    }
  }
  setTimeout(() => ensureSchema().catch(error => logger.error(error, '[crm-tasks] таблица задач')), 6000).unref?.()

  // ── правила ────────────────────────────────────────────────────────────
  function checkFields(payload) {
    if (payload.text !== undefined) {
      payload.text = String(payload.text ?? '').trim().slice(0, MAX_TEXT)
      if (!payload.text)
        return 'Напишите, что нужно сделать'
    }
    if (payload.due_at !== undefined && Number.isNaN(new Date(payload.due_at).getTime()))
      return 'Укажите дату и время'
    return null
  }

  filter('crm_tasks.items.create', async (payload, _meta, { accountability, database }) => {
    const db = database ?? rootDb
    const problem = checkFields(payload) ?? (payload.text === undefined ? 'Напишите, что нужно сделать' : null) ?? (payload.due_at ? null : 'Укажите дату и время')
    if (problem)
      throw await invalid(problem)
    const deal = await db('crm_deals').where({ id: payload.deal }).first('id', 'manager')
    if (!deal)
      throw await invalid('Сделка не найдена')
    // права на поля Directus проверяет после этого фильтра: менеджеру поля не дописываем,
    // ответственного ему подставляет пресет прав (он сам)
    const user = accountability?.user ?? null
    if (accountability && !accountability.admin) {
      if (deal.manager !== user)
        throw await forbidden('Задачу можно поставить только в своей сделке')
    }
    else if (!payload.assignee) {
      payload.assignee = deal.manager ?? user
    }
    return payload
  })

  filter('crm_tasks.items.update', async (payload) => {
    const problem = checkFields(payload)
    if (problem)
      throw await invalid(problem)
    return payload
  })

  action('crm_tasks.items.create', async ({ key }, { accountability, database }) => {
    const db = database ?? rootDb
    const t = await db('crm_tasks').where({ id: key }).first()
    if (!t)
      return
    const user = accountability?.user ?? null
    await log(db, t.deal, `Задача на ${when(t.due_at)}: ${t.text}`, user)
    if (t.assignee && t.assignee !== user) {
      const deal = await db('crm_deals').where({ id: t.deal }).first('number')
      await (await items('crm_notifications', db)).createOne({
        recipient: t.assignee,
        deal: t.deal,
        kind: 'task',
        text: clip(`Вам задача по сделке №${deal?.number ?? t.deal} на ${when(t.due_at)}: ${t.text}`, 250),
      })
    }
  })

  action('crm_tasks.items.update', async ({ keys, payload }, { accountability, database }) => {
    const db = database ?? rootDb
    // перенесли срок или вернули в работу — напомним заново
    if (payload.due_at !== undefined || payload.done_at === null)
      await db('crm_tasks').whereIn('id', keys ?? []).update({ notified_at: null })
    if (!payload.done_at)
      return
    for (const t of await db('crm_tasks').whereIn('id', keys ?? []))
      await log(db, t.deal, `Задача выполнена: ${t.text}`, accountability?.user ?? null)
  })

  // ── напоминания: раз в минуту ──────────────────────────────────────────
  let busy = false
  schedule('* * * * *', async () => {
    if (busy)
      return
    busy = true
    try {
      const due = await rootDb('crm_tasks as t')
        .leftJoin('crm_deals as d', 'd.id', 't.deal')
        .whereNull('t.done_at')
        .whereNull('t.notified_at')
        .whereNotNull('t.assignee')
        .where('t.due_at', '<=', new Date())
        .select('t.id', 't.deal', 't.text', 't.assignee', 'd.number')
        .limit(200)
      if (!due.length)
        return
      // через ItemsService: уведомление сразу приходит в открытую CRM (живые обновления)
      const notifications = await items('crm_notifications')
      for (const t of due) {
        await notifications.createOne({
          recipient: t.assignee,
          deal: t.deal,
          kind: 'task',
          warn: true,
          text: clip(`Напоминание по сделке №${t.number ?? t.deal}: ${t.text}`, 250),
        })
        await rootDb('crm_tasks').where({ id: t.id }).update({ notified_at: new Date() })
      }
      logger.info(`[crm-tasks] напоминаний: ${due.length}`)
    }
    catch (error) {
      logger.error(error, '[crm-tasks] напоминания')
    }
    finally {
      busy = false
    }
  })

  logger.info('[crm-tasks] задачи по сделкам подключены')
}

/**
 * CRM: то, чего не хватало «Сводке» в базе. Создаётся само при старте Directus, повторный старт ничего не меняет.
 *  - crm_deal_items.cost — себестоимость позиции за штуку (закупка + нанесение). Видит и вносит только руководитель
 *    (администратор Directus): у всех остальных ролей поле убирается из прав при каждом старте. В КП не уходит.
 *  - crm_settings — одна запись с планом выручки по месяцам: { "2026-12": { total, managers: { id: сумма } } }
 *    и программой вознаграждений loyalty: { levels: [{ amount, reward }], onlyDiscount }.
 *    Правят только руководители (администраторы Directus).
 *  - crm_loyalty_rewards — выданные вознаграждения: клиент, уровень (сумма), что дали, когда и кто.
 *
 * Вознаграждения постоянным клиентам: сумма закрытых сделок клиента (стадия «Завершена») копится;
 * как только сделка закрывается и клиент переходит очередной уровень — уведомление руководителям и менеджеру клиента.
 */
export default ({ action }, { services, getSchema, database: db, logger }) => {
  async function ensureCost() {
    const schema = await getSchema()
    if (!schema.collections.crm_deal_items?.fields?.cost) {
      await new services.FieldsService({ schema, knex: db }).createField('crm_deal_items', {
        field: 'cost',
        type: 'decimal',
        meta: { interface: 'input', note: 'Себестоимость за штуку, ₸ (закупка + нанесение). Клиенту не показывается', options: { min: 0 } },
        schema: { numeric_precision: 12, numeric_scale: 2, is_nullable: true },
      })
      logger.info('[crm-stats] добавлено поле crm_deal_items.cost')
    }
    await hideCost(await getSchema())
  }

  /**
   * Себестоимость — только руководителю: из прав всех остальных ролей на позиции сделок убираем поле cost.
   * Права «все поля» (*) заменяем на список всех полей, кроме cost.
   */
  async function hideCost(schema) {
    const all = Object.keys(schema.collections.crm_deal_items?.fields ?? {}).filter(f => f !== 'cost')
    const rows = await db('directus_permissions as pm')
      .join('directus_policies as p', 'p.id', 'pm.policy')
      .where('pm.collection', 'crm_deal_items')
      .where('p.admin_access', false)
      .select('pm.id', 'pm.action', 'pm.fields', 'p.name')
    for (const row of rows) {
      const fields = String(row.fields ?? '').split(',').map(f => f.trim()).filter(Boolean)
      if (row.action === 'delete' || (!fields.includes('*') && !fields.includes('cost')))
        continue
      const next = fields.includes('*') ? all : fields.filter(f => f !== 'cost')
      await db('directus_permissions').where({ id: row.id }).update({ fields: next.join(',') })
      logger.info(`[crm-stats] ${row.name}: себестоимость скрыта (${row.action})`)
    }
  }

  async function ensureSettings() {
    const schema = await getSchema()
    if (schema.collections.crm_settings)
      return
    await new services.CollectionsService({ schema, knex: db }).createOne({
      collection: 'crm_settings',
      meta: { icon: 'tune', singleton: true, note: 'Настройки CRM: план выручки по месяцам' },
      schema: {},
      fields: [
        { field: 'id', type: 'integer', meta: { hidden: true, readonly: true }, schema: { is_primary_key: true, has_auto_increment: true } },
        { field: 'month_plans', type: 'json', meta: { interface: 'input-code', options: { language: 'json' }, note: '{ "2026-12": { "total": 10000000, "managers": { "<id>": 5000000 } } }' }, schema: { is_nullable: true } },
      ],
    })
    logger.info('[crm-stats] создана таблица crm_settings')
  }

  async function ensureLoyalty() {
    let schema = await getSchema()
    if (!schema.collections.crm_settings?.fields?.loyalty) {
      await new services.FieldsService({ schema, knex: db }).createField('crm_settings', {
        field: 'loyalty',
        type: 'json',
        meta: { interface: 'input-code', options: { language: 'json' }, note: 'Вознаграждения: { "levels": [{ "amount": 1000000, "reward": "..." }], "onlyDiscount": true }' },
        schema: { is_nullable: true },
      })
      logger.info('[crm-stats] добавлено поле crm_settings.loyalty')
      schema = await getSchema()
    }
    if (!schema.collections.crm_loyalty_rewards) {
      await new services.CollectionsService({ schema, knex: db }).createOne({
        collection: 'crm_loyalty_rewards',
        meta: { icon: 'redeem', note: 'Выданные вознаграждения постоянным клиентам' },
        schema: {},
        fields: [
          { field: 'id', type: 'integer', meta: { hidden: true, readonly: true }, schema: { is_primary_key: true, has_auto_increment: true } },
          { field: 'client', type: 'integer', meta: { interface: 'input', note: 'customer_profiles.id' }, schema: { is_nullable: false } },
          { field: 'level', type: 'decimal', meta: { interface: 'input', note: 'Уровень, ₸' }, schema: { numeric_precision: 14, numeric_scale: 2, is_nullable: false } },
          { field: 'reward', type: 'string', meta: { interface: 'input', note: 'Что дали' }, schema: { max_length: 255, is_nullable: true } },
          { field: 'note', type: 'text', meta: { interface: 'input-multiline' }, schema: { is_nullable: true } },
          { field: 'given_at', type: 'timestamp', meta: { special: ['date-created'], readonly: true }, schema: { is_nullable: true } },
          { field: 'given_by', type: 'uuid', meta: { special: ['user-created'], readonly: true }, schema: { is_nullable: true } },
        ],
      })
      logger.info('[crm-stats] создана таблица crm_loyalty_rewards')
    }
  }

  // ── вознаграждения: клиент перешёл уровень, когда сделка закрылась ──
  const n = v => Number(v) || 0

  /** Сумма закрытых сделок клиента — как в CRM: позиции (цена + нанесение) × количество, минус скидка сделки. */
  async function spent(clientId) {
    const deals = await db('crm_deals').where({ client: clientId, stage: 'done' }).select('id', 'discount')
    if (!deals.length)
      return { total: 0, byDeal: new Map() }
    const items = await db('crm_deal_items').whereIn('deal', deals.map(d => d.id)).select('deal', 'quantity', 'price', 'technique_price')
    const byDeal = new Map()
    for (const d of deals) {
      const sub = items.filter(i => i.deal === d.id).reduce((a, i) => a + n(i.quantity) * (n(i.price) + n(i.technique_price)), 0)
      byDeal.set(d.id, Math.round(sub * (1 - n(d.discount) / 100)))
    }
    return { total: [...byDeal.values()].reduce((a, v) => a + v, 0), byDeal }
  }

  async function heads() {
    return db('directus_users as u')
      .where('u.status', 'active')
      .whereExists(function () {
        this.select(1).from('directus_access as a').join('directus_policies as p', 'p.id', 'a.policy').where('p.admin_access', true).where(w => w.whereColumn('a.user', 'u.id').orWhereColumn('a.role', 'u.role'))
      })
      .pluck('u.id')
  }

  const money = v => `${Math.round(n(v)).toLocaleString('ru-RU')} ₸`

  async function checkLoyalty(dealId) {
    const deal = await db('crm_deals').where({ id: dealId }).first('id', 'number', 'client', 'stage')
    if (!deal?.client || deal.stage !== 'done')
      return
    const settings = await db('crm_settings').first('loyalty').catch(() => null)
    const loyalty = typeof settings?.loyalty === 'string' ? JSON.parse(settings.loyalty) : settings?.loyalty
    const levels = (loyalty?.levels ?? []).filter(l => n(l.amount) > 0).sort((a, b) => n(a.amount) - n(b.amount))
    if (!levels.length)
      return
    const client = await db('customer_profiles').where({ id: deal.client }).first('id', 'company_name', 'contact_name', 'manager', 'discount_percent')
    if (!client || (loyalty.onlyDiscount !== false && !(n(client.discount_percent) > 0)))
      return
    const { total, byDeal } = await spent(client.id)
    const before = total - (byDeal.get(deal.id) ?? 0)
    const given = new Set((await db('crm_loyalty_rewards').where({ client: client.id }).pluck('level')).map(n))
    const crossed = levels.filter(l => before < n(l.amount) && n(l.amount) <= total && !given.has(n(l.amount)))
    if (!crossed.length)
      return
    const level = crossed.at(-1)
    const who = client.contact_name || client.company_name || `Клиент #${client.id}`
    const text = `🎁 ${who} купил у нас на ${money(total)} — уровень ${money(level.amount)}. Положено вознаграждение: ${level.reward || 'см. «Сводку»'}`.slice(0, 250)
    const schema = await getSchema()
    const notes = new services.ItemsService('crm_notifications', { schema, knex: db })
    for (const recipient of new Set([...(await heads()), client.manager].filter(Boolean)))
      await notes.createOne({ recipient, kind: 'system', deal: deal.id, text })
    logger.info(`[crm-stats] вознаграждение: клиент ${client.id} перешёл ${level.amount}`)
  }

  // после правил CRM: пусть сделка сначала закроется целиком
  action('crm_deals.items.update', ({ keys, payload }) => {
    if (payload?.stage !== 'done')
      return
    setTimeout(async () => {
      for (const id of keys ?? [])
        await checkLoyalty(id).catch(error => logger.warn(`[crm-stats] вознаграждение по сделке ${id}: ${error.message}`))
    }, 1500).unref?.()
  })

  setTimeout(async () => {
    try {
      await ensureCost()
      await ensureSettings()
      await ensureLoyalty()
      logger.info('[crm-stats] поля для сводки на месте')
    }
    catch (error) {
      logger.error(error, '[crm-stats] не удалось подготовить базу')
    }
  }, 8000).unref?.()
}

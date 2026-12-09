/**
 * CRM: то, чего не хватало «Сводке» в базе. Создаётся само при старте Directus, повторный старт ничего не меняет.
 *  - crm_deal_items.cost — себестоимость позиции за штуку (закупка + нанесение). Видят и вносят менеджеры
 *    и руководители; цеху поле не открываем, в КП оно не уходит (там свой список полей).
 *  - crm_settings — одна запись с планом выручки по месяцам: { "2026-12": { total, managers: { id: сумма } } }.
 *    Правят только руководители (администраторы Directus).
 */
const MANAGER_POLICY = 'c0e2293b-0a84-40de-bc91-5ff8ab39d539'

export default (_, { services, getSchema, database: db, logger }) => {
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
    // менеджеру — вносить и менять себестоимость (права у него перечислены по полям)
    const rows = await db('directus_permissions').where({ policy: MANAGER_POLICY, collection: 'crm_deal_items' }).whereIn('action', ['create', 'update'])
    for (const row of rows) {
      const fields = String(row.fields ?? '').split(',').filter(Boolean)
      if (fields.includes('*') || fields.includes('cost'))
        continue
      await db('directus_permissions').where({ id: row.id }).update({ fields: [...fields, 'cost'].join(',') })
      logger.info(`[crm-stats] менеджерам: себестоимость в ${row.action}`)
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

  setTimeout(async () => {
    try {
      await ensureCost()
      await ensureSettings()
      logger.info('[crm-stats] поля для сводки на месте')
    }
    catch (error) {
      logger.error(error, '[crm-stats] не удалось подготовить базу')
    }
  }, 8000).unref?.()
}

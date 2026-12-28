/**
 * CRM: журнал поставщиков — кто предлагает нам свой товар.
 *
 *  - таблица crm_suppliers создаётся сама при старте Directus, если её ещё нет;
 *  - раздел только для руководителей (администраторов). Прав на таблицу никому не выдаём — менеджеру, цеху
 *    и гостю сервер отвечает отказом. Не добавляйте права на crm_suppliers в политики сотрудников;
 *  - поставщик снова пишет в WhatsApp — заявка менеджерам не создаётся (directus-extension-crm-wazzup, incoming.js).
 */
export default (_hooks, { services, getSchema, database: rootDb, logger }) => {
  async function ensureSchema() {
    const schema = await getSchema()
    if (schema.collections.crm_suppliers)
      return
    const text = (field, note, required = false) => ({ field, type: 'string', meta: { interface: 'input', note, required }, schema: { is_nullable: !required } })
    await new services.CollectionsService({ schema, knex: rootDb }).createOne({
      collection: 'crm_suppliers',
      meta: { icon: 'local_shipping', note: 'Поставщики — видят только руководители', hidden: false },
      schema: {},
      fields: [
        { field: 'id', type: 'integer', meta: { hidden: true, readonly: true }, schema: { is_primary_key: true, has_auto_increment: true } },
        text('name', 'Компания или имя', true),
        text('contact', 'Контактное лицо'),
        text('phone', 'Телефон'),
        text('wechat', 'WeChat ID'),
        text('products', 'Что поставляет'),
        text('place', 'Город или страна'),
        { field: 'note', type: 'text', meta: { interface: 'input-multiline', note: 'Цены, сроки, минимальный заказ' }, schema: { is_nullable: true } },
        { field: 'client', type: 'integer', meta: { interface: 'select-dropdown-m2o', special: ['m2o'], note: 'Карточка номера в WhatsApp — чтобы открыть переписку' }, schema: { is_nullable: true } },
        { field: 'user_created', type: 'uuid', meta: { special: ['user-created'], readonly: true, hidden: true }, schema: { is_nullable: true } },
        { field: 'date_created', type: 'timestamp', meta: { special: ['date-created'], readonly: true, hidden: true }, schema: { is_nullable: true } },
      ],
    })
    const relations = new services.RelationsService({ schema: await getSchema(), knex: rootDb })
    await relations.createOne({ collection: 'crm_suppliers', field: 'client', related_collection: 'customer_profiles', schema: { on_delete: 'SET NULL' } })
    await relations.createOne({ collection: 'crm_suppliers', field: 'user_created', related_collection: 'directus_users', schema: { on_delete: 'SET NULL' } })
    logger.info('[crm-suppliers] создана таблица crm_suppliers')
  }
  setTimeout(() => ensureSchema().catch(error => logger.error(error, '[crm-suppliers] таблица поставщиков')), 6000).unref?.()
}

/**
 * Варианты товаров = позиции склада. Хуки, которые держат склад целым при работе в админке Directus:
 *
 *  - новый вариант (менеджер завёл цвет) сразу получает следующий штрихкод BRX-…;
 *  - штрихкод не меняется;
 *  - правка stock записывается в журнал склада корректировкой (adjust_in / adjust_out) в той же транзакции —
 *    журнал и остаток не расходятся, видно, кто и когда правил;
 *  - себестоимость (cost_price) — число от 0; новая себестоимость доходит до позиций сделок CRM с этим товаром
 *    (crm_deal_items.cost): пустые заполняются, совпадавшие со старой в незакрытых сделках обновляются. Закрытые
 *    сделки и себестоимость, которую руководитель поправил в сделке руками (например, добавил нанесение), не трогаем —
 *    маржа прошлых продаж не «плывёт».
 *
 * Склад сам пишет stock напрямую (directus-extension-warehouse), мимо этих хуков.
 */

let InvalidPayloadError = null

async function invalidPayload(message) {
  InvalidPayloadError ??= await import('@directus/errors').then(e => e.InvalidPayloadError).catch(() => null)
  if (InvalidPayloadError)
    return new InvalidPayloadError({ reason: message })
  return Object.assign(new Error(message), { status: 400, code: 'INVALID_PAYLOAD' })
}

async function nextBarcode(db) {
  await db.raw('SELECT pg_advisory_xact_lock(hashtext(?))', ['brillex_barcode'])
  const { next } = await db('product_variants')
    .select(db.raw(`coalesce(max(substring(barcode FROM '^BRX-(\\d+)$')::int), 0) + 1 AS next`))
    .first()
  return `BRX-${String(next).padStart(6, '0')}`
}

/** Себестоимость из формы: null (не указана) или число от 0 с копейками. «1 200,50» тоже понимаем. */
async function costPrice(value) {
  if (value === null || value === undefined || value === '')
    return null
  const n = Number(String(value).replace(/\s/g, '').replace(',', '.'))
  if (!Number.isFinite(n) || n < 0 || n > 1e9)
    throw await invalidPayload('Себестоимость — число от 0')
  return Math.round(n * 100) / 100
}

const sameMoney = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b))

/** Новая себестоимость варианта → позиции сделок CRM (см. шапку). Себестоимость позиции — crm_deal_items.cost. */
async function syncDealItemCosts(db, variant, oldCost, newCost) {
  if (newCost === null)
    return // сбросили на складе — в сделках остаётся то, что было
  await db('crm_deal_items')
    .where({ variant })
    .where((q) => {
      q.whereNull('cost')
      if (oldCost !== null && oldCost !== undefined) {
        q.orWhere(open => open
          .where('cost', oldCost)
          .whereIn('deal', db('crm_deals').select('id').whereNotIn('stage', ['done', 'lost'])))
      }
    })
    .update({ cost: newCost })
}

export default ({ filter }, { database: rootDb }) => {
  filter('product_variants.items.create', async (payload, _meta, context) => {
    if (!payload)
      return payload
    const result = { ...payload }
    if (Object.hasOwn(payload, 'cost_price'))
      result.cost_price = await costPrice(payload.cost_price)
    if (!payload.barcode)
      result.barcode = await nextBarcode(context?.database ?? rootDb)
    return result
  })

  filter('product_variants.items.update', async (payload, meta, context) => {
    if (!payload || !meta.keys?.length)
      return payload
    // та же транзакция, что и сохранение варианта: откатится правка — откатится и корректировка
    const db = context?.database ?? rootDb

    if (Object.hasOwn(payload, 'cost_price')) {
      const cost = await costPrice(payload.cost_price)
      const variants = await db('product_variants').whereIn('id', meta.keys).select('id', 'cost_price')
      for (const v of variants) {
        if (!sameMoney(v.cost_price, cost))
          await syncDealItemCosts(db, v.id, v.cost_price, cost)
      }
      payload = { ...payload, cost_price: cost }
    }

    if (Object.hasOwn(payload, 'barcode')) {
      const changed = await db('product_variants').whereIn('id', meta.keys).whereNot({ barcode: payload.barcode }).first()
      if (changed)
        throw await invalidPayload('Штрихкод склада не меняется: он уже напечатан на этикетках')
    }
    if (!Object.hasOwn(payload, 'stock'))
      return payload

    const stock = payload.stock === null || payload.stock === '' ? null : Number(payload.stock)
    if (stock === null || !Number.isInteger(stock) || stock < 0)
      throw await invalidPayload('Остаток — целое число от 0')

    const user = context?.accountability?.user ?? null
    const variants = await db('product_variants').whereIn('id', meta.keys).orderBy('id').forUpdate()

    for (const v of variants) {
      const before = v.stock
      if (before === stock)
        continue
      const delta = stock - (before ?? 0)
      if (delta === 0)
        continue // был неизвестен, указали 0 — движения на 0 шт не бывает, stock запишет сам Directus
      await db('wh_movements').insert({
        variant: v.id,
        type: delta > 0 ? 'adjust_in' : 'adjust_out',
        quantity: Math.abs(delta),
        balance_after: stock,
        note: before === null
          ? `Остаток указан в Directus: ${stock} шт (раньше неизвестен)`
          : `Корректировка в Directus: было ${before}, стало ${stock}`,
        user_created: user,
      })
    }

    return payload
  })
}

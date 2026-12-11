/**
 * Рассылка о новинке из CRM: /newsletter-crm/send
 *
 * Менеджер одной кнопкой отправляет письмо о товаре всем своим клиентам (закреплённым за ним),
 * руководитель — своим, клиентам выбранного менеджера или всем. Письмо то же, что из CMS
 * («Новинка», фото цветов, цена со скидкой клиента, ссылка «Отписаться»).
 *
 * Получатели — карточки клиентов с почтой (почта из карточки, иначе из кабинета на сайте),
 * не отписавшиеся. Каждому — отдельное письмо, в фоне, с паузой. Итог — в журнале рассылок
 * и уведомлением в CRM.
 *
 * Тело: { product, audience: 'mine' | 'all' | <id менеджера>, note?, test?, dry? }
 *   dry  — только посчитать, сколько получателей;
 *   test — письмо только себе на почту сотрудника.
 * Один и тот же товар одним и тем же сотрудником — не чаще раза в 7 дней (кроме тестов).
 */

import { deliver, PRODUCT_FIELDS, sortVariants } from './send.js'
import { LOG_COLLECTION, newsletterConfig, profileUnsubscribeUrl, unsubscribeUrl } from './shared.js'
import { renderNewProductEmail } from './template.js'

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»
const REPEAT_DAYS = 7
const running = new Set()

export default {
  id: 'newsletter-crm',
  handler: (router, { database, env, services, getSchema, logger }) => {
    const fail = (res, status, message) => res.status(status).json({ errors: [{ message }] })

    router.post('/send', async (req, res) => {
      try {
        const acc = req.accountability
        const roles = acc?.roles ?? (acc?.role ? [acc.role] : [])
        const head = Boolean(acc?.admin)
        if (!acc?.user || (!head && !roles.includes(ROLE_MANAGER)))
          return fail(res, 403, 'Рассылку отправляют менеджеры и руководитель')
        if (!env.SECRET)
          return fail(res, 500, 'В Directus не задан SECRET — ссылки отписки не подписать')

        const b = req.body ?? {}
        const productId = Number(b.product)
        if (!Number.isInteger(productId) || productId <= 0)
          return fail(res, 400, 'Выберите товар')

        // менеджер — только своим; руководитель — своим, всем или клиентам выбранного менеджера
        let audience = acc.user
        if (head && b.audience === 'all')
          audience = null
        else if (head && typeof b.audience === 'string' && /^[0-9a-f-]{36}$/i.test(b.audience))
          audience = b.audience

        const schema = await getSchema()
        const product = await new services.ItemsService('products', { schema, knex: database })
          .readOne(productId, { fields: PRODUCT_FIELDS })
          .catch(() => null)
        if (!product)
          return fail(res, 404, 'Товар не найден')

        const me = await database('directus_users').where({ id: acc.user }).first('email', 'first_name')
        const recipients = b.test
          ? (me?.email ? [{ profile: null, user: null, email: me.email, first_name: me.first_name, discount_percent: 0 }] : [])
          : await findClients(database, audience)

        if (b.dry)
          return res.json({ data: { recipients: recipients.length, product: product.title } })
        if (!recipients.length)
          return fail(res, 400, b.test ? 'У вашего аккаунта нет почты' : 'Некому отправлять: у клиентов нет почты')

        if (!b.test) {
          const since = new Date(Date.now() - REPEAT_DAYS * 24 * 60 * 60 * 1000)
          const recent = await database(LOG_COLLECTION)
            .where({ created_by: acc.user, product: productId, is_test: false })
            .andWhere('date_created', '>', since)
            .first('date_created')
          if (recent)
            return fail(res, 409, `Вы уже рассылали «${product.title}» ${new Date(recent.date_created).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Asia/Almaty' })} — повторно можно через ${REPEAT_DAYS} дней`)
        }
        const key = `${acc.user}:${productId}`
        if (running.has(key))
          return fail(res, 409, 'Письма по этому товару уже отправляются')

        const config = newsletterConfig(env)
        const variants = sortVariants(product.product_variants ?? []).map(v => ({
          colorName: v.color?.name,
          colorHex: v.color?.hex,
          imageId: [...(v.images ?? [])].sort((a, c) => (a.sort ?? 0) - (c.sort ?? 0))[0]?.directus_files_id,
          isNew: false,
        }))
        const unsubscribeFor = r => r.user
          ? unsubscribeUrl(config, env.SECRET, r.user)
          : r.profile
            ? profileUnsubscribeUrl(config, env.SECRET, r.profile)
            : `${config.publicUrl}/newsletter/unsubscribe?test=1`
        const note = String(b.note ?? '').trim().slice(0, 600)
        const render = r => renderNewProductEmail({
          kind: 'product',
          product,
          variants,
          note,
          siteUrl: config.siteUrl,
          assetsUrl: config.publicUrl,
          logoUrl: config.logoUrl,
          firstName: r.first_name?.trim() || undefined,
          discountPercent: r.discount_percent ?? 0,
          unsubscribeUrl: unsubscribeFor(r),
        })
        const subject = `${b.test ? '[ТЕСТ] ' : ''}${render({}).subject}`

        const [row] = await database(LOG_COLLECTION).insert({
          date_created: new Date(),
          created_by: acc.user,
          product: productId,
          kind: 'product',
          subject,
          is_test: Boolean(b.test),
          recipients: recipients.length,
          sent: 0,
          failed: 0,
          status: 'sending',
        }).returning('id')
        const logId = typeof row === 'object' ? row.id : row

        running.add(key)
        deliver({ recipients, render, unsubscribeFor, subject, config, services, schema, database, logger })
          .then(async ({ sent, failed }) => {
            await database(LOG_COLLECTION).where('id', logId).update({
              sent,
              failed: failed.length,
              errors: failed.join('\n') || null,
              status: failed.length && !sent ? 'error' : 'done',
              finished_at: new Date(),
            })
            await database('crm_notifications').insert({
              recipient: acc.user,
              kind: 'system',
              text: `${b.test ? 'Тест рассылки' : 'Рассылка'} «${product.title}»: отправлено ${sent} из ${recipients.length}${failed.length ? `, не ушло ${failed.length}` : ''}`.slice(0, 250),
              warn: failed.length > 0,
            }).catch(() => {})
          })
          .catch(async (error) => {
            logger.error(error, `[newsletter-crm] рассылка ${logId} упала`)
            await database(LOG_COLLECTION).where('id', logId).update({ status: 'error', errors: String(error?.message ?? error), finished_at: new Date() })
          })
          .finally(() => running.delete(key))

        return res.status(202).json({ data: { recipients: recipients.length, subject, test: Boolean(b.test) } })
      }
      catch (error) {
        logger.error(error, '[newsletter-crm] send')
        return fail(res, 500, 'Не удалось запустить рассылку')
      }
    })
  },
}

/** Клиенты (все или закреплённые за менеджером) с почтой, не отписавшиеся; одна почта — одно письмо. */
async function findClients(database, manager) {
  const rows = await database('customer_profiles as p')
    .leftJoin('directus_users as u', 'u.id', 'p.user')
    .modify(q => manager && q.where('p.manager', manager))
    .where(q => q.where('p.newsletter_unsubscribed', false).orWhereNull('p.newsletter_unsubscribed'))
    .where(q => q.whereNull('p.user').orWhere('u.status', 'active'))
    .select('p.id as profile', 'p.user', 'p.email as profile_email', 'u.email as user_email', 'p.contact_name', 'u.first_name', 'p.discount_percent')
    .orderBy('p.id')

  const seen = new Set()
  const out = []
  for (const r of rows) {
    const email = String(r.profile_email || r.user_email || '').trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@][^\s.@]*(?:\.[^\s.@]+)+$/.test(email) || seen.has(email))
      continue
    seen.add(email)
    out.push({ profile: r.profile, user: r.user, email, first_name: r.first_name || r.contact_name, discount_percent: r.discount_percent })
  }
  return out
}

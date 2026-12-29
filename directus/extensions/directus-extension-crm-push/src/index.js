/**
 * CRM: уведомления на телефон (Web Push) — приходят, даже когда CRM закрыта.
 *
 *   GET  /crm-push/config         открытый ключ и настройки сотрудника
 *   POST /crm-push/device         запомнить телефон { endpoint, keys: { p256dh, auth } }
 *   POST /crm-push/device/remove  забыть телефон { endpoint } — выключили уведомления или вышли из CRM
 *   POST /crm-push/prefs          о чём сообщать и тихие часы { kinds, quiet_from, quiet_to }
 *   POST /crm-push/test           пробное уведомление на свои телефоны
 *
 * Уведомления создают другие расширения, часть — прямым запросом в базу, поэтому события Directus их не видят.
 * Здесь раз в несколько секунд читаем новые строки crm_notifications. Каждую отмечаем в crm_push_log до отправки:
 * дважды одно и то же не придёт, даже если расширение загружено в двух процессах.
 *
 * Таблицы crm_push_* не заведены в Directus: через его API их никто не прочитает.
 */
import process from 'node:process'
import webpush from 'web-push'
import { cleanPrefs, DEFAULT_PREFS, isPushService, isQuiet, message } from './message.js'

const ROLES = [
  '25691c6a-7bae-425a-842d-eb6bc17de5cc', // «CRM: менеджер»
  '3e640e9e-04d1-47ca-80d6-ae7098a048d3', // «CRM: производство»
]
const POLL_MS = 4000
const MAX_DEVICES = 10
const SUBJECT = 'https://crm.brillex.kz'

export default {
  id: 'crm-push',
  handler: (router, { database, logger, env }) => {
    let keys = null
    let ready = null
    let busy = false

    const init = () => (ready ??= (async () => {
      await database.raw(`create table if not exists crm_push_devices (
        endpoint text primary key, user_id uuid not null references directus_users(id) on delete cascade,
        p256dh text not null, auth text not null, created_at timestamptz not null default now())`)
      await database.raw(`create table if not exists crm_push_prefs (
        user_id uuid primary key references directus_users(id) on delete cascade, data jsonb not null)`)
      await database.raw('create table if not exists crm_push_log (notification_id integer primary key, created_at timestamptz not null default now())')
      await database.raw('create table if not exists crm_push_keys (id integer primary key check (id = 1), public_key text not null, private_key text not null)')
      const fresh = webpush.generateVAPIDKeys()
      await database('crm_push_keys').insert({ id: 1, public_key: fresh.publicKey, private_key: fresh.privateKey }).onConflict('id').ignore()
      keys = await database('crm_push_keys').where({ id: 1 }).first()
    })().catch((error) => {
      ready = null
      throw error
    }))

    async function prefsOf(user) {
      const row = await database('crm_push_prefs').where({ user_id: user }).first('data')
      return row ? cleanPrefs(row.data) : DEFAULT_PREFS
    }

    /** Телефоны сотрудника; у отключённого в Directus — ни одного. */
    const devicesOf = user => database('crm_push_devices as d')
      .join('directus_users as u', 'u.id', 'd.user_id')
      .where({ 'd.user_id': user, 'u.status': 'active' })
      .select('d.endpoint', 'd.p256dh', 'd.auth')

    /** Число на иконке — то же, что у колокольчика: непрочитанные среди последних 100 (stores/crm.ts). */
    async function unreadOf(user) {
      const last = database('crm_notifications').where({ recipient: user }).orderBy('date_created', 'desc').limit(100).select('read_at').as('last')
      return Number((await database.from(last).whereNull('read_at').count('* as n').first()).n)
    }

    async function sendTo(user, payload) {
      let sent = 0
      await Promise.all((await devicesOf(user)).map(async (d) => {
        try {
          await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(payload), {
            vapidDetails: { subject: SUBJECT, publicKey: keys.public_key, privateKey: keys.private_key },
            TTL: 12 * 3600,
            urgency: 'high',
            timeout: 10000,
          })
          sent++
        }
        catch (error) {
          // телефон отписался или CRM с него удалили — больше туда не пишем
          if (error.statusCode === 404 || error.statusCode === 410)
            await database('crm_push_devices').where({ endpoint: d.endpoint }).del()
          else
            logger.warn(`[crm-push] не отправлено: ${error.statusCode ?? error.message}`)
        }
      }))
      return sent
    }

    async function tick() {
      if (busy)
        return
      busy = true
      try {
        await init()
        const rows = await database('crm_notifications as n')
          .leftJoin('crm_deals as d', 'd.id', 'n.deal')
          .whereNull('n.read_at')
          .where('n.date_created', '>', database.raw(`now() - interval '10 minutes'`))
          .whereExists(q => q.select(1).from('crm_push_devices as p').whereRaw('p.user_id = n.recipient'))
          .whereNotExists(q => q.select(1).from('crm_push_log as l').whereRaw('l.notification_id = n.id'))
          .orderBy('n.id')
          .limit(50)
          .select('n.id', 'n.recipient', 'n.kind', 'n.text', 'n.deal', 'n.lead', 'n.mail_thread', 'd.number as deal_number')
        for (const n of rows) {
          const claimed = await database('crm_push_log').insert({ notification_id: n.id }).onConflict('notification_id').ignore().returning('notification_id')
          if (!claimed.length)
            continue
          const prefs = await prefsOf(n.recipient)
          if (prefs.kinds.includes(n.kind === 'call' ? 'lead' : n.kind) && !isQuiet(prefs))
            await sendTo(n.recipient, { ...message(n), badge: await unreadOf(n.recipient) })
        }
      }
      catch (error) {
        logger.error(error, '[crm-push] отправка уведомлений')
      }
      finally {
        busy = false
      }
    }

    const fail = (res, status, text) => res.status(status).json({ errors: [{ message: text }] })
    const route = fn => async (req, res) => {
      const acc = req.accountability
      if (!acc?.user || !(acc.admin || ROLES.includes(acc.role)))
        return fail(res, 403, 'Уведомления доступны сотрудникам CRM')
      try {
        await init()
        res.json({ data: await fn(acc.user, req.body ?? {}) ?? { ok: true } })
      }
      catch (error) {
        if (error.expected)
          return fail(res, 400, error.message)
        logger.error(error, '[crm-push]')
        fail(res, 500, 'Не получилось. Попробуйте ещё раз')
      }
    }
    const refuse = text => Object.assign(new Error(text), { expected: true })

    router.get('/config', route(async user => ({ key: keys.public_key, prefs: await prefsOf(user) })))

    router.post('/device', route(async (user, body) => {
      const { endpoint, keys: k } = body
      if (typeof endpoint !== 'string' || endpoint.length > 1000 || !isPushService(endpoint)
        || !/^[\w-]{80,100}=*$/.test(k?.p256dh ?? '') || !/^[\w-]{20,30}=*$/.test(k?.auth ?? '')) {
        throw refuse('Этот браузер не поддерживает уведомления')
      }
      await database('crm_push_devices').insert({ endpoint, user_id: user, p256dh: k.p256dh, auth: k.auth }).onConflict('endpoint').merge(['user_id', 'p256dh', 'auth'])
      const extra = await database('crm_push_devices').where({ user_id: user }).orderBy('created_at', 'desc').offset(MAX_DEVICES).pluck('endpoint')
      if (extra.length)
        await database('crm_push_devices').whereIn('endpoint', extra).del()
    }))

    router.post('/device/remove', route(async (user, { endpoint }) => {
      await database('crm_push_devices').where({ user_id: user, endpoint: String(endpoint ?? '') }).del()
    }))

    router.post('/prefs', route(async (user, body) => {
      const data = cleanPrefs(body)
      await database('crm_push_prefs').insert({ user_id: user, data: JSON.stringify(data) }).onConflict('user_id').merge()
      return data
    }))

    router.post('/test', route(async (user) => {
      const sent = await sendTo(user, { title: 'CRM Brillex', body: 'Уведомления включены', url: '/', tag: 'crm-test', badge: await unreadOf(user) })
      if (!sent)
        throw refuse('Телефон не подключён. Выключите и включите уведомления')
    }))

    if (String(env?.CRM_PUSH ?? process.env.CRM_PUSH ?? '') !== 'off') {
      setTimeout(() => {
        tick()
        setInterval(tick, POLL_MS).unref?.()
        setInterval(() => database('crm_push_log').where('created_at', '<', database.raw(`now() - interval '7 days'`)).del().catch(() => {}), 24 * 3600 * 1000).unref?.()
      }, 8000).unref?.()
      logger.info('[crm-push] уведомления на телефон подключены')
    }
  },
}

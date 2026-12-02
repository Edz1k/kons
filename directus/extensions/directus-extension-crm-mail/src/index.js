/**
 * CRM: почта ящика zakaz@brillex.kz.
 *
 *   GET  /crm-mail/status                              подключена ли почта, когда была последняя сверка
 *   POST /crm-mail/sync                                сверить ящик сейчас
 *   POST /crm-mail/send                                отправить письмо / ответ { thread?, to, cc?, subject?, text, files?, client? }
 *   POST /crm-mail/threads/:id/seen                    { seen: true|false }
 *   POST /crm-mail/threads/:id/move                    { to: 'trash' | 'spam' | 'inbox' }
 *   GET  /crm-mail/messages/:id/attachments/:part      файл вложения прямо с почтового сервера
 *
 * Доступ: руководитель (администратор Directus) и «CRM: менеджер». Что именно видит менеджер,
 * решают права Directus на crm_mail_threads (свои и ничьи переписки) — проверяем ими же.
 * Пароль ящика — в окружении Directus: CRM_MAIL_USER и CRM_MAIL_PASSWORD_B64
 * (их записывает /opt/brillex-mail/crm-mail-password.py на сервере).
 */
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { createSender } from './send.js'
import { MailSync } from './sync.js'

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»

function mailConfig() {
  const env = process.env
  const b64 = env.CRM_MAIL_PASSWORD_B64
  return {
    user: env.CRM_MAIL_USER ?? null,
    pass: b64 ? Buffer.from(b64, 'base64').toString('utf8') : (env.CRM_MAIL_PASSWORD ?? null),
    host: env.CRM_MAIL_HOST ?? 'brillex_mail',
    servername: env.CRM_MAIL_TLS_NAME ?? 'mail.brillex.kz',
    fromName: env.CRM_MAIL_FROM_NAME ?? 'Brillex',
    phone: env.CRM_MAIL_PHONE ?? '+7 778 277 8844',
  }
}

export default {
  id: 'crm-mail',
  handler: (router, { services, database, getSchema, logger }) => {
    const config = mailConfig()
    const sync = new MailSync({ config, database, services, getSchema, logger })
    const send = createSender({ config, database, services, getSchema, sync })
    sync.start()

    const fail = (res, status, message) => res.status(status).json({ errors: [{ message }] })

    const allowed = acc => Boolean(acc?.user && (acc.admin || acc.role === ROLE_MANAGER || acc.roles?.includes?.(ROLE_MANAGER)))

    /** Обёртка: доступ только CRM, ошибки — понятным текстом. */
    const route = fn => async (req, res) => {
      if (!allowed(req.accountability))
        return fail(res, 403, 'Почта доступна руководителю и менеджерам CRM')
      try {
        await fn(req, res)
      }
      catch (error) {
        const status = error?.status ?? (error?.name === 'ForbiddenError' || error?.code === 'FORBIDDEN' ? 403 : 500)
        if (status >= 500)
          logger.error(error, `[crm-mail] ${req.method} ${req.path}`)
        if (!res.headersSent)
          fail(res, status, status === 403 ? 'Нет доступа к этой переписке' : error?.message ?? 'Ошибка почты')
      }
    }

    /** Права Directus: видит ли пользователь эту переписку/письмо (бросит ForbiddenError, если нет). */
    async function readable(collection, id, accountability, fields = ['id']) {
      const schema = await getSchema()
      return await new services.ItemsService(collection, { schema, accountability, knex: database }).readOne(id, { fields })
    }

    router.get('/status', route(async (_req, res) => {
      res.json({ data: { ...sync.status, folders: Object.fromEntries(sync.folders) } })
    }))

    router.post('/sync', route(async (_req, res) => {
      await sync.trigger()
      res.json({ data: sync.status })
    }))

    router.post('/send', route(async (req, res) => {
      const b = req.body ?? {}
      if (b.thread)
        await readable('crm_mail_threads', Number(b.thread), req.accountability)
      const thread = await send({
        thread: b.thread ? Number(b.thread) : null,
        to: b.to,
        cc: b.cc,
        subject: b.subject,
        text: b.text,
        files: Array.isArray(b.files) ? b.files.map(String) : [],
        client: b.client ? Number(b.client) : null,
      }, req.accountability)
      // временные файлы вложений больше не нужны
      if (Array.isArray(b.files) && b.files.length) {
        const schema = await getSchema()
        await new services.FilesService({ schema, knex: database }).deleteMany(b.files.map(String)).catch(() => {})
      }
      res.status(201).json({ data: { thread } })
    }))

    router.post('/threads/:id/seen', route(async (req, res) => {
      const id = Number(req.params.id)
      await readable('crm_mail_threads', id, req.accountability)
      await sync.setSeen(id, req.body?.seen !== false)
      res.json({ data: { ok: true } })
    }))

    router.post('/threads/:id/move', route(async (req, res) => {
      const id = Number(req.params.id)
      const to = req.body?.to
      if (!['trash', 'spam', 'inbox'].includes(to))
        return fail(res, 400, 'Куда переложить: trash, spam или inbox')
      await readable('crm_mail_threads', id, req.accountability)
      await sync.move(id, to)
      res.json({ data: { ok: true } })
    }))

    router.get('/messages/:id/attachments/:part', route(async (req, res) => {
      const id = Number(req.params.id)
      await readable('crm_mail_messages', id, req.accountability)
      const message = await database('crm_mail_messages').where({ id }).first('imap_path', 'uid', 'attachments')
      const meta = (message?.attachments ?? []).find(a => a.part === req.params.part)
      if (!meta)
        return fail(res, 404, 'Вложение не найдено')
      const dl = await sync.download(message, meta.part)
      if (!dl)
        return fail(res, 404, 'Письмо удалено на почтовом сервере')
      const filename = meta.filename || 'file'
      res.setHeader('Content-Type', dl.meta?.contentType || meta.type || 'application/octet-stream')
      res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`)
      res.setHeader('Cache-Control', 'private, max-age=3600')
      // человек закрыл скачивание — обрываем поток, иначе папка на почтовом сервере останется занятой
      res.once('close', () => dl.content.destroy())
      dl.content.pipe(res)
    }))

    logger.info(`[crm-mail] почта CRM: ${config.user ?? 'ящик не настроен'}`)
  },
}

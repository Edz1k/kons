/**
 * Синхронизация ящика zakaz@ с таблицами CRM.
 *
 * Одно постоянное IMAP-подключение: новые письма во «Входящих» прилетают сразу (IDLE), раз в минуту —
 * полная сверка всех папок: новые письма, прочитано/важное, удалённые и перемещённые в другом клиенте.
 * Письма раскладываются по перепискам (In-Reply-To / References), переписка узнаёт клиента по email.
 * Переписки пишем через ItemsService — так CRM получает живые обновления по WebSocket.
 */
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { addressList, attachmentsOf, chunks, lowerEmail, normId, relatedIds, sleep, snippetOf } from './util.js'

const FOLDER_BY_USE = { '\\Inbox': 'inbox', '\\Sent': 'sent', '\\Junk': 'spam', '\\Trash': 'trash' }
/** При первом подключении — не больше стольких последних писем из каждой папки. */
const INITIAL_LIMIT = 500
/** Письма больше этого не разбираем целиком: только заголовки и список вложений. */
const MAX_PARSE = 10 * 1024 * 1024
const MAX_HTML = 1_500_000
const MAX_TEXT = 200_000
const FULL_SYNC_MS = 60_000

const rawId = s => String(s ?? '').trim().replace(/^<|>$/g, '').slice(0, 500) || null

function describe(error) {
  if (error?.authenticationFailed || /auth/i.test(error?.responseText ?? '') || error?.serverResponseCode === 'AUTHENTICATIONFAILED')
    return 'Неверный пароль ящика — введите его заново скриптом crm-mail-password.py'
  if (error?.code === 'ECONNREFUSED' || error?.code === 'ETIMEDOUT' || error?.code === 'ENOTFOUND')
    return `Почтовый сервер недоступен (${error.code})`
  return String(error?.responseText || error?.message || error).slice(0, 300)
}

export class MailSync {
  constructor({ config, database, services, getSchema, logger }) {
    this.config = config
    this.db = database
    this.services = services
    this.getSchema = getSchema
    this.logger = logger
    this.me = lowerEmail(config.user)
    this.client = null
    /** роль папки (inbox/sent/spam/trash) → путь на сервере */
    this.folders = new Map()
    this.running = null
    this.pending = false
    this.stopped = false
    /** message-id отправленных из CRM писем → кто отправил (проставляется при импорте копии из «Отправленных») */
    this.sentBy = new Map()
    this.status = { configured: Boolean(config.user && config.pass), user: config.user ?? null, connected: false, lastSyncAt: null, error: null }
  }

  start() {
    if (!this.status.configured) {
      this.logger.warn('[crm-mail] ящик не настроен: нет CRM_MAIL_USER / CRM_MAIL_PASSWORD_B64')
      return
    }
    this.loop().catch(error => this.logger.error(error, '[crm-mail] цикл подключения остановился'))
    this.timer = setInterval(() => this.trigger().catch(() => {}), FULL_SYNC_MS)
    this.timer.unref?.()
  }

  async loop() {
    let delay = 5_000
    await sleep(3_000)
    while (!this.stopped) {
      try {
        await this.connect()
        delay = 5_000
        const closed = new Promise(resolve => this.client.once('close', resolve))
        await this.trigger()
        await closed
      }
      catch (error) {
        this.status.error = describe(error)
        this.logger.warn(`[crm-mail] ${this.status.error}`)
      }
      this.status.connected = false
      this.client = null
      // неверный пароль — не долбим сервер, ждём 10 минут
      const wait = this.status.error?.startsWith('Неверный пароль') ? 600_000 : delay
      delay = Math.min(delay * 2, 300_000)
      await sleep(wait)
    }
  }

  async connect() {
    const client = new ImapFlow({
      host: this.config.host,
      port: 993,
      secure: true,
      servername: this.config.servername,
      auth: { user: this.config.user, pass: this.config.pass },
      logger: false,
    })
    client.on('error', (error) => {
      this.status.error = describe(error)
    })
    // новое письмо в открытой папке (держим открытыми «Входящие»)
    client.on('exists', () => this.trigger().catch(() => {}))
    await client.connect()
    this.client = client
    this.status.connected = true
    this.status.error = null

    this.folders = new Map()
    for (const f of await client.list()) {
      let role = f.specialUse ? FOLDER_BY_USE[f.specialUse] : null
      if (!role && f.path.toUpperCase() === 'INBOX')
        role = 'inbox'
      if (role && !this.folders.has(role))
        this.folders.set(role, f.path)
    }
    this.logger.info(`[crm-mail] подключено к ${this.config.user}, папки: ${[...this.folders].map(([r, p]) => `${r}=${p}`).join(', ')}`)
  }

  get usable() {
    return Boolean(this.client?.usable)
  }

  /** Запустить сверку; если она уже идёт — повторить сразу после неё. */
  trigger() {
    if (!this.usable)
      return Promise.resolve()
    if (this.running) {
      this.pending = true
      return this.running
    }
    this.running = (async () => {
      try {
        do {
          this.pending = false
          await this.syncAll()
        } while (this.pending && this.usable)
      }
      catch (error) {
        this.status.error = describe(error)
        this.logger.warn(error, '[crm-mail] сверка не удалась')
      }
      finally {
        this.running = null
      }
    })()
    return this.running
  }

  async syncAll() {
    const schema = await this.getSchema()
    // ящик ещё ни разу не загружали — старые письма заливаем без уведомлений
    const initial = !(await this.db('crm_mail_messages').first('id'))
    const touched = new Set()
    const fresh = []
    for (const [role, path] of this.folders)
      await this.syncFolder(role, path, { initial, touched, fresh })
    await this.refreshThreads([...touched], schema)
    if (!initial)
      await this.notifyNew(fresh, schema)
    this.status.lastSyncAt = new Date().toISOString()
    this.status.error = null
    await this.holdInbox()
  }

  /** Держим открытыми «Входящие»: на них работает IDLE — мгновенное уведомление о новом письме. */
  async holdInbox() {
    const inbox = this.folders.get('inbox')
    if (inbox && this.usable && this.client.mailbox?.path !== inbox) {
      const lock = await this.client.getMailboxLock(inbox)
      lock.release()
    }
  }

  async syncFolder(role, path, { initial, touched, fresh }) {
    const db = this.db
    const lock = await this.client.getMailboxLock(path)
    try {
      const box = this.client.mailbox
      const uidvalidity = Number(box.uidValidity)
      const rows = await db('crm_mail_messages').where({ imap_path: path }).select('id', 'uid', 'uidvalidity', 'seen', 'flagged', 'thread')

      // папку пересоздали на сервере — старые номера писем не годятся
      const stale = rows.filter(r => Number(r.uidvalidity) !== uidvalidity)
      if (stale.length) {
        await db('crm_mail_messages').whereIn('id', stale.map(r => r.id)).delete()
        stale.forEach(r => touched.add(r.thread))
      }
      const known = new Map(rows.filter(r => Number(r.uidvalidity) === uidvalidity).map(r => [Number(r.uid), r]))

      const server = new Map()
      if (box.exists > 0) {
        for await (const m of this.client.fetch('1:*', { uid: true, flags: true }))
          server.set(Number(m.uid), m.flags ?? new Set())
      }

      // удалили или переложили в другом почтовом клиенте
      const gone = [...known.values()].filter(r => !server.has(Number(r.uid)))
      if (gone.length) {
        await db('crm_mail_messages').whereIn('id', gone.map(r => r.id)).delete()
        gone.forEach(r => touched.add(r.thread))
      }

      // прочитано / важное
      for (const [uid, flags] of server) {
        const r = known.get(uid)
        if (!r)
          continue
        const seen = flags.has('\\Seen')
        const flagged = flags.has('\\Flagged')
        if (r.seen !== seen || r.flagged !== flagged) {
          await db('crm_mail_messages').where({ id: r.id }).update({ seen, flagged })
          touched.add(r.thread)
        }
      }

      // новые письма
      let uids = [...server.keys()].filter(uid => !known.has(uid)).sort((a, b) => a - b)
      if (initial && uids.length > INITIAL_LIMIT)
        uids = uids.slice(-INITIAL_LIMIT)
      for (const part of chunks(uids, 25)) {
        const metas = []
        for await (const m of this.client.fetch(part.join(','), { uid: true, flags: true, size: true, bodyStructure: true, envelope: true, internalDate: true }, { uid: true }))
          metas.push(m)
        for (const m of metas) {
          try {
            const saved = await this.importMessage(role, path, uidvalidity, m)
            if (!saved)
              continue
            touched.add(saved.thread)
            if (role === 'inbox' && saved.direction === 'in' && !saved.seen)
              fresh.push(saved)
          }
          catch (error) {
            this.logger.warn(error, `[crm-mail] не удалось загрузить письмо ${path}#${m.uid}`)
          }
        }
      }
    }
    finally {
      lock.release()
    }
  }

  async importMessage(role, path, uidvalidity, m) {
    const db = this.db
    let parsed = null
    if ((m.size ?? 0) <= MAX_PARSE) {
      const dl = await this.client.download(String(m.uid), undefined, { uid: true })
      if (dl?.content)
        parsed = await simpleParser(dl.content, { skipImageLinks: true, keepCidLinks: true })
    }
    const env = m.envelope ?? {}
    const envList = list => (list ?? []).filter(a => a.address).map(a => ({ name: a.name || null, address: lowerEmail(a.address) }))
    const from = parsed ? addressList(parsed.from)[0] : envList(env.from)[0]
    const to = parsed ? addressList(parsed.to) : envList(env.to)
    const cc = parsed ? addressList(parsed.cc) : envList(env.cc)
    const replyTo = parsed ? addressList(parsed.replyTo)[0] : envList(env.replyTo)[0]
    const messageId = rawId(parsed?.messageId ?? env.messageId)
    const inReplyTo = rawId(parsed?.inReplyTo ?? env.inReplyTo)
    const refs = parsed?.references ? relatedIds(null, parsed.references) : []
    const direction = from && from.address === this.me ? 'out' : 'in'
    const text = parsed
      ? String(parsed.text ?? '').slice(0, MAX_TEXT)
      : 'Письмо больше 10 МБ — целиком его можно открыть в веб-почте. Вложения доступны ниже.'
    const html = parsed?.html ? String(parsed.html).slice(0, MAX_HTML) : null
    const subject = String(parsed?.subject ?? env.subject ?? '').slice(0, 500)
    const date = parsed?.date ?? env.date ?? m.internalDate ?? new Date()
    const contact = direction === 'in'
      ? (replyTo && replyTo.address !== this.me ? { ...replyTo, name: replyTo.name ?? from?.name } : from)
      : (to.find(a => a.address !== this.me) ?? cc.find(a => a.address !== this.me) ?? null)

    const thread = await this.threadFor({ messageId, inReplyTo, refs, subject, contact, path, uidvalidity, uid: m.uid })
    const flags = m.flags ?? new Set()
    const row = {
      thread,
      folder: role,
      imap_path: path,
      uidvalidity,
      uid: m.uid,
      message_id: messageId,
      in_reply_to: inReplyTo,
      refs: refs.join(' ') || null,
      subject,
      from_name: from?.name ?? null,
      from_email: from?.address ?? null,
      to_list: JSON.stringify(to),
      cc_list: JSON.stringify(cc),
      reply_to: replyTo?.address ?? null,
      date,
      snippet: snippetOf(text),
      text,
      html,
      attachments: JSON.stringify(attachmentsOf(m.bodyStructure)),
      seen: flags.has('\\Seen'),
      flagged: flags.has('\\Flagged'),
      direction,
      sent_by: messageId ? this.sentBy.get(messageId.toLowerCase()) ?? null : null,
    }
    const [saved] = await db('crm_mail_messages').insert(row).onConflict(['imap_path', 'uidvalidity', 'uid']).ignore().returning(['id', 'thread', 'direction', 'seen'])
    if (!saved)
      return null
    return { ...saved, fromName: from?.name || from?.address || '', subject }
  }

  /** Переписка для письма: по цепочке ответов, иначе новая (с клиентом, если узнали его по email). */
  async threadFor({ messageId, inReplyTo, refs, subject, contact, path, uidvalidity, uid }) {
    const db = this.db
    const ids = [...new Set([inReplyTo, ...refs, messageId].map(normId).filter(Boolean))]
    if (ids.length) {
      const byMessage = await db('crm_mail_messages').whereIn(db.raw('lower(message_id)'), ids).first('thread')
      if (byMessage)
        return byMessage.thread
      const byKey = await db('crm_mail_threads').whereIn('thread_key', ids).first('id')
      if (byKey)
        return byKey.id
    }
    const client = contact?.address ? await this.findClient(contact.address) : null
    const schema = await this.getSchema()
    return await this.threads(schema).createOne({
      thread_key: normId(messageId) || `${path}:${uidvalidity}:${uid}`,
      subject: subject || null,
      contact_email: contact?.address ?? null,
      contact_name: contact?.name ?? null,
      client: client?.id ?? null,
      manager: client?.manager ?? null,
    })
  }

  /** Клиент по email из карточки (может быть несколько через запятую) или из аккаунта на сайте. */
  async findClient(email) {
    const e = lowerEmail(email)
    if (!e)
      return null
    const rows = await this.db('customer_profiles as p')
      .leftJoin('directus_users as u', 'u.id', 'p.user')
      .where(q => q.whereRaw('lower(p.email) like ?', [`%${e}%`]).orWhereRaw('lower(u.email) = ?', [e]))
      .select('p.id', 'p.manager', 'p.email', 'u.email as account_email')
    return rows.find(r => String(r.email ?? '').toLowerCase().split(/[\s,;]+/).includes(e) || lowerEmail(r.account_email) === e) ?? null
  }

  threads(schema) {
    return new this.services.ItemsService('crm_mail_threads', { schema, knex: this.db })
  }

  /** Пересчитать сводку переписок: последнее письмо, непрочитанные, в каких папках лежит. */
  async refreshThreads(ids, schema) {
    const db = this.db
    const threads = this.threads(schema)
    for (const id of ids) {
      const t = await db('crm_mail_threads').where({ id }).first()
      if (!t)
        continue
      const msgs = await db('crm_mail_messages').where({ thread: id }).orderBy([{ column: 'date', order: 'asc' }, { column: 'id', order: 'asc' }]).select('folder', 'direction', 'seen', 'date', 'from_name', 'from_email', 'snippet', 'attachments')
      if (!msgs.length) {
        // пустая переписка без привязок никому не нужна
        if (!t.client && !t.deal && !t.manager)
          await threads.deleteOne(id)
        else if (t.message_count)
          await threads.updateOne(id, { message_count: 0, unread: 0, in_inbox: false, in_sent: false, in_spam: false, in_trash: false, date_updated: new Date() })
        continue
      }
      const live = msgs.filter(x => x.folder !== 'trash')
      const last = (live.length ? live : msgs).at(-1)
      const patch = {
        message_count: msgs.length,
        unread: msgs.filter(x => x.direction === 'in' && !x.seen && x.folder !== 'trash').length,
        in_inbox: msgs.some(x => x.folder === 'inbox'),
        in_sent: msgs.some(x => x.folder === 'sent'),
        in_spam: msgs.some(x => x.folder === 'spam'),
        in_trash: msgs.some(x => x.folder === 'trash'),
        has_attachments: msgs.some(x => (x.attachments?.length ?? 0) > 0),
        last_date: last.date,
        last_direction: last.direction,
        last_from: last.direction === 'out' ? (last.from_name || 'Brillex') : (last.from_name || last.from_email),
        snippet: last.snippet,
      }
      const changed = Object.entries(patch).some(([k, v]) => String(t[k] ?? '') !== String(v ?? ''))
      if (changed)
        await threads.updateOne(id, { ...patch, date_updated: new Date() })
    }
  }

  /** Новое письмо в переписке с ответственным — уведомление ему (одно на переписку за сверку). */
  async notifyNew(fresh, schema) {
    const done = new Set()
    const notifications = new this.services.ItemsService('crm_notifications', { schema, knex: this.db })
    for (const m of fresh) {
      if (done.has(m.thread))
        continue
      done.add(m.thread)
      const t = await this.db('crm_mail_threads').where({ id: m.thread }).first('id', 'manager', 'in_inbox')
      if (!t?.manager || !t.in_inbox)
        continue
      await notifications.createOne({
        recipient: t.manager,
        kind: 'mail',
        mail_thread: t.id,
        text: `Письмо от ${m.fromName}: ${m.subject || 'без темы'}`.slice(0, 200),
      })
    }
  }

  // ── операции из CRM ────────────────────────────────────────────────────

  requireUsable() {
    if (!this.usable)
      throw Object.assign(new Error(this.status.error || 'Почта не подключена'), { status: 503 })
  }

  /** Выполнить fn в открытой папке path, потом вернуться к «Входящим». */
  async inMailbox(path, fn) {
    this.requireUsable()
    const lock = await this.client.getMailboxLock(path)
    try {
      return await fn(this.client)
    }
    finally {
      lock.release()
      await this.holdInbox().catch(() => {})
    }
  }

  /** Отметить входящие письма переписки прочитанными / непрочитанными. */
  async setSeen(threadId, seen) {
    const rows = await this.db('crm_mail_messages').where({ thread: threadId, direction: 'in', seen: !seen }).select('id', 'imap_path', 'uid')
    for (const [path, list] of Map.groupBy(rows, r => r.imap_path)) {
      await this.inMailbox(path, client => seen
        ? client.messageFlagsAdd(list.map(r => r.uid).join(','), ['\\Seen'], { uid: true })
        : client.messageFlagsRemove(list.map(r => r.uid).join(','), ['\\Seen'], { uid: true }))
    }
    if (rows.length)
      await this.db('crm_mail_messages').whereIn('id', rows.map(r => r.id)).update({ seen })
    await this.refreshThreads([threadId], await this.getSchema())
  }

  /** Переложить переписку: в корзину, в спам или вернуть из них. */
  async move(threadId, target) {
    const rows = await this.db('crm_mail_messages').where({ thread: threadId }).select('id', 'imap_path', 'uid', 'folder', 'direction')
    const plan = new Map()
    for (const r of rows) {
      let to = null
      if (target === 'trash' && r.folder !== 'trash')
        to = 'trash'
      else if (target === 'spam' && r.direction === 'in' && r.folder !== 'spam' && r.folder !== 'sent')
        to = 'spam'
      else if (target === 'inbox' && (r.folder === 'trash' || r.folder === 'spam'))
        to = r.direction === 'out' ? 'sent' : 'inbox'
      if (!to || !this.folders.get(to))
        continue
      const key = `${r.imap_path}\n${to}`
      plan.set(key, [...(plan.get(key) ?? []), r])
    }
    for (const [key, list] of plan) {
      const [path, to] = key.split('\n')
      const dest = this.folders.get(to)
      const result = await this.inMailbox(path, client => client.messageMove(list.map(r => r.uid).join(','), dest, { uid: true }))
      for (const r of list) {
        const newUid = result?.uidMap?.get(Number(r.uid))
        if (newUid && result.uidValidity)
          await this.db('crm_mail_messages').where({ id: r.id }).update({ folder: to, imap_path: dest, uid: newUid, uidvalidity: Number(result.uidValidity) })
        else
          await this.db('crm_mail_messages').where({ id: r.id }).delete() // сервер без UIDPLUS: письмо подтянется сверкой
      }
    }
    await this.refreshThreads([threadId], await this.getSchema())
    this.trigger().catch(() => {})
  }

  /** Вложение письма прямо с почтового сервера (поток). Папка держится открытой, пока файл не отдан. */
  async download(message, part) {
    this.requireUsable()
    const lock = await this.client.getMailboxLock(message.imap_path)
    let released = false
    const release = () => {
      if (!released) {
        released = true
        lock.release()
        this.holdInbox().catch(() => {})
      }
    }
    try {
      const dl = await this.client.download(String(message.uid), part, { uid: true })
      if (!dl?.content) {
        release()
        return null
      }
      dl.content.once('end', release)
      dl.content.once('close', release)
      dl.content.once('error', release)
      return dl
    }
    catch (error) {
      release()
      throw error
    }
  }

  /** Копия отправленного письма — в «Отправленные». */
  async appendSent(raw) {
    this.requireUsable()
    const sent = this.folders.get('sent')
    if (!sent)
      return null
    return await this.client.append(sent, raw, ['\\Seen'], new Date())
  }
}

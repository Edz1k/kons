/**
 * Отправка письма из CRM от имени ящика zakaz@: ответ в переписку или новое письмо.
 * Собираем письмо один раз, отправляем по SMTP и кладём ту же копию в «Отправленные» —
 * сверка подхватит её в нужную переписку (по In-Reply-To или по ключу новой переписки).
 */
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { cleanSubject, escapeHtml, formatDate, isEmail, lowerEmail, textToHtml } from './util.js'

const MAX_FILES_BYTES = 20 * 1024 * 1024

export function addresses(value) {
  const list = (Array.isArray(value) ? value : String(value ?? '').split(/[,;]/))
    // «Имя <a@b.kz>» → a@b.kz
    .map(s => lowerEmail(String(s).match(/<([^<>]+)>/)?.[1] ?? s))
    .filter(Boolean)
  const bad = list.find(a => !isEmail(a))
  if (bad)
    throw Object.assign(new Error(`Неверный адрес: ${bad}`), { status: 400 })
  return [...new Set(list)].slice(0, 20)
}

function quoteOf(prev) {
  if (!prev)
    return { text: '', html: '' }
  const who = prev.from_name ? `${prev.from_name} <${prev.from_email}>` : prev.from_email
  const head = `${formatDate(prev.date)}, ${who} пишет:`
  const body = String(prev.text ?? '').slice(0, 4000)
  return {
    text: `\n\n${head}\n${body.split('\n').map(l => `> ${l}`).join('\n')}`,
    html: `<p style="margin:16px 0 8px;color:#6b7280">${escapeHtml(head)}</p><blockquote style="margin:0;padding-left:12px;border-left:3px solid #e5e7eb;color:#6b7280">${textToHtml(body)}</blockquote>`,
  }
}

function signatureOf(person, phone) {
  const name = [person?.first_name, person?.last_name].filter(Boolean).join(' ')
  const lines = [name, 'Brillex — сувенирная продукция и мерч с логотипом', `${phone} · brillex.kz`].filter(Boolean)
  return {
    text: `\n\n—\n${lines.join('\n')}`,
    html: `<p style="margin:16px 0 0;color:#6b7280;font-size:13px;line-height:1.5">—<br>${lines.map(escapeHtml).join('<br>')}</p>`,
  }
}

export function createSender({ config, database, services, getSchema, sync }) {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: 465,
    secure: true,
    tls: { servername: config.servername },
    auth: { user: config.user, pass: config.pass },
  })

  async function filesOf(ids, accountability, schema) {
    if (!ids?.length)
      return []
    const assets = new services.AssetsService({ schema, knex: database })
    const out = []
    let total = 0
    for (const id of ids.slice(0, 10)) {
      const file = await database('directus_files').where({ id }).first('id', 'filename_download', 'type', 'filesize', 'uploaded_by')
      if (!file)
        throw Object.assign(new Error('Вложение не найдено — прикрепите файл заново'), { status: 400 })
      if (!accountability.admin && file.uploaded_by !== accountability.user)
        throw Object.assign(new Error('Можно прикреплять только свои файлы'), { status: 403 })
      total += Number(file.filesize ?? 0)
      if (total > MAX_FILES_BYTES)
        throw Object.assign(new Error('Вложения больше 20 МБ — отправьте ссылкой'), { status: 400 })
      const { stream } = await assets.getAsset(id)
      const parts = []
      for await (const chunk of stream)
        parts.push(chunk)
      out.push({ filename: file.filename_download, contentType: file.type ?? undefined, content: Buffer.concat(parts) })
    }
    return out
  }

  /**
   * @param {object} p { thread?, to, cc?, subject?, text, files?, client? }
   * @returns {Promise<number>} id переписки
   */
  return async function send(p, accountability) {
    const schema = await getSchema()
    const db = database
    const text = String(p.text ?? '').trim()
    if (!text)
      throw Object.assign(new Error('Напишите текст письма'), { status: 400 })
    if (text.length > 50_000)
      throw Object.assign(new Error('Слишком длинное письмо'), { status: 400 })
    const to = addresses(p.to)
    const cc = addresses(p.cc ?? []).filter(a => !to.includes(a))
    if (!to.length)
      throw Object.assign(new Error('Укажите получателя'), { status: 400 })

    const thread = p.thread ? await db('crm_mail_threads').where({ id: p.thread }).first() : null
    if (p.thread && !thread)
      throw Object.assign(new Error('Переписка не найдена'), { status: 404 })
    const prev = thread
      ? await db('crm_mail_messages').where({ thread: thread.id }).whereNot({ folder: 'trash' }).orderBy('date', 'desc').first()
      : null

    const baseSubject = cleanSubject(p.subject ?? thread?.subject ?? '')
    const subject = (thread ? `Re: ${baseSubject}` : String(p.subject ?? '').trim()).slice(0, 300) || (thread ? 'Re:' : 'Без темы')
    const person = await db('directus_users').where({ id: accountability.user }).first('first_name', 'last_name')
    const signature = signatureOf(person, config.phone)
    const quote = quoteOf(prev)
    const messageId = `${randomUUID()}@${config.user.split('@')[1]}`
    const references = prev ? [...new Set([...String(prev.refs ?? '').split(/\s+/), prev.message_id].filter(Boolean))].slice(-20) : []

    const mail = {
      from: { name: config.fromName, address: config.user },
      to,
      cc: cc.length ? cc : undefined,
      subject,
      messageId: `<${messageId}>`,
      inReplyTo: prev?.message_id ? `<${prev.message_id}>` : undefined,
      references: references.length ? references.map(r => `<${r}>`).join(' ') : undefined,
      text: text + signature.text + quote.text,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#111827">${textToHtml(text)}${signature.html}${quote.html}</div>`,
      attachments: await filesOf(p.files ?? [], accountability, schema),
    }
    const raw = await new MailComposer(mail).compile().build()

    // новая переписка: заводим сразу, чтобы сверка положила копию из «Отправленных» именно сюда
    let threadId = thread?.id ?? null
    const threads = new services.ItemsService('crm_mail_threads', { schema, knex: db })
    const isManager = !accountability.admin
    if (!threadId) {
      const client = p.client ? await db('customer_profiles').where({ id: p.client }).first('id', 'manager') : await sync.findClient(to[0])
      threadId = await threads.createOne({
        thread_key: messageId.toLowerCase(),
        subject,
        contact_email: to[0],
        contact_name: null,
        client: client?.id ?? null,
        manager: client?.manager ?? (isManager ? accountability.user : null),
      })
    }
    else if (!thread.manager && isManager) {
      // ответил менеджер — переписка становится его
      await threads.updateOne(threadId, { manager: accountability.user })
    }

    await transport.sendMail({ envelope: { from: config.user, to: [...to, ...cc] }, raw })
    sync.sentBy.set(messageId.toLowerCase(), accountability.user)
    try {
      await sync.appendSent(raw)
    }
    catch {
      // письмо уже ушло; копия в «Отправленных» не критична
    }
    await sync.trigger()
    return threadId
  }
}

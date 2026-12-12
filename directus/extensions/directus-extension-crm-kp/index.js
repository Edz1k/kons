/**
 * CRM: коммерческое предложение по сделке.
 *
 *   GET  /crm-kp/deals/:id/pdf          КП в PDF (посмотреть, скачать)
 *   POST /crm-kp/deals/:id/whatsapp     собрать КП и отправить клиенту в WhatsApp через Wazzup
 *   GET  /crm-kp/file/:token/:name      PDF для Wazzup: Wazzup принимает файл только ссылкой, ссылка живёт час
 *   POST /crm-kp/items/:id/photo        фото позиции сделки { url } — скачать по ссылке, или { data } — картинка base64
 *   DELETE /crm-kp/items/:id/photo      убрать фото позиции
 *
 * Фото позиции (crm_deal_items.photo) — для товаров не со склада: у них своего фото нет. Поле расширение
 * создаёт само при старте, если его ещё нет. Права на файлы у менеджера не нужны: проверяем доступ к сделке
 * и сохраняем файл от имени системы.
 *
 * Доступ: руководитель и «CRM: менеджер». Сделки на доске видят все, но КП (там клиент и его телефон),
 * отправка клиенту и фото позиций — только у менеджера сделки или руководителя.
 * Фото — фото позиции, если его добавили, иначе первое фото варианта товара из «Со склада».
 * Ключ Wazzup — WAZZUP_API_KEY (тот же, что у crm-wazzup).
 */
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import process from 'node:process'
import { Readable } from 'node:stream'
import { buildKp, COMPANY } from './pdf.js'

/** Закрытая папка файлов CRM — её создаёт crm-rules, гости сайта её не видят. */
const CRM_FILES_FOLDER = '4b1d7c2e-9a35-4f60-8e1b-c7a2d93f05e6'

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»
const WAZZUP = 'https://api.wazzup24.com/v3'
const FILE_TTL_MS = 60 * 60 * 1000

const digits = s => String(s ?? '').replace(/\D/g, '')

/** Первый телефон клиента → номер WhatsApp: только цифры, с кодом страны. */
function whatsappId(phone) {
  for (const p of String(phone ?? '').split(/[,;]/)) {
    let d = digits(p)
    if (d.length === 11 && d[0] === '8')
      d = `7${d.slice(1)}`
    if (d.length === 10)
      d = `7${d}`
    if (d.length >= 11 && d.length <= 15)
      return d
  }
  return null
}

/** Описание товара без HTML-разметки, одним абзацем. */
const plain = s => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() || null
const personName = u => [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim()

async function streamToBuffer(stream) {
  const chunks = []
  for await (const c of stream)
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
  return Buffer.concat(chunks)
}

class KpError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

export default {
  id: 'crm-kp',
  handler: (router, { services, database, getSchema, logger }) => {
    const publicUrl = (process.env.PUBLIC_URL ?? 'https://cms.brillex.kz').replace(/\/+$/, '')
    const files = new Map() // token → { buf, name, exp }

    setInterval(() => {
      const now = Date.now()
      for (const [t, f] of files) {
        if (f.exp < now)
          files.delete(t)
      }
    }, 10 * 60 * 1000).unref?.()

    const fail = (res, status, message) => res.status(status).json({ errors: [{ message }] })
    const allowed = acc => Boolean(acc?.user && (acc.admin || acc.role === ROLE_MANAGER || acc.roles?.includes?.(ROLE_MANAGER)))

    const route = fn => async (req, res) => {
      if (!allowed(req.accountability))
        return fail(res, 403, 'КП доступно руководителю и менеджерам CRM')
      try {
        await fn(req, res)
      }
      catch (error) {
        const status = error?.status ?? (error?.name === 'ForbiddenError' || error?.code === 'FORBIDDEN' ? 403 : 500)
        if (status >= 500)
          logger.error(error, `[crm-kp] ${req.method} ${req.path}`)
        if (!res.headersSent)
          fail(res, status, status === 403 && !(error instanceof KpError) ? 'Нет доступа к этой сделке' : error?.message ?? 'Не удалось собрать КП')
      }
    }

    /** Фото товара в JPEG (pdfkit понимает только JPEG/PNG), уменьшенное. */
    async function photo(fileId) {
      if (!fileId)
        return null
      try {
        const schema = await getSchema()
        const assets = new services.AssetsService({ schema, knex: database })
        const { stream } = await assets.getAsset(fileId, { transformationParams: { format: 'jpg', width: 900, height: 900, fit: 'inside', quality: 85 } })
        return await streamToBuffer(stream)
      }
      catch (error) {
        logger.warn(`[crm-kp] фото ${fileId}: ${error.message}`)
        return null
      }
    }

    /** Сделка правами сотрудника → данные для PDF. */
    async function load(dealId, accountability) {
      const schema = await getSchema()
      const deal = await new services.ItemsService('crm_deals', { schema, accountability, knex: database }).readOne(dealId, {
        fields: ['id', 'number', 'discount', 'deadline', 'client', 'manager', 'items.id', 'items.sort', 'items.name', 'items.quantity', 'items.price', 'items.technique', 'items.technique_price', 'items.variant', 'items.photo'],
      })
      const items = [...(deal.items ?? [])].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.id - b.id)
      if (!items.length)
        throw new KpError('В сделке нет позиций — КП собирать не из чего')

      const client = deal.client ? await database('customer_profiles').where({ id: deal.client }).first('company_name', 'contact_name', 'phone') : null
      const manager = deal.manager ? await database('directus_users').where({ id: deal.manager }).first('first_name', 'last_name', 'email') : null

      const variantIds = items.map(i => i.variant).filter(Boolean)
      const variants = variantIds.length
        ? await database('product_variants as v')
          .leftJoin('colors as c', 'c.id', 'v.color')
          .leftJoin('products as p', 'p.id', 'v.product')
          .whereIn('v.id', variantIds)
          .select('v.id', 'v.sku', 'c.name as color', 'p.title', 'p.description', database.raw('(select j.directus_files_id from product_variants_directus_files j where j.product_variants_id = v.id order by j.id limit 1) as photo'))
        : []
      const byVariant = new Map(variants.map(v => [v.id, v]))
      const photos = new Map()
      for (const id of [...items.map(i => i.photo), ...variants.map(v => v.photo)]) {
        if (id && !photos.has(id))
          photos.set(id, await photo(id))
      }

      return {
        deal: { number: deal.number, discount: deal.discount, date: new Date(), deadline: deal.deadline ? new Date(deal.deadline) : null },
        client: client ? { company: client.company_name, contact: client.contact_name, phone: client.phone } : null,
        manager: manager ? { name: personName(manager), email: manager.email } : null,
        items: items.map((i) => {
          const v = i.variant ? byVariant.get(i.variant) : null
          return {
            title: v?.title || i.name || 'Товар',
            subtitle: [v?.color, i.technique ? `с брендированием (${String(i.technique).toLowerCase()})` : null].filter(Boolean).join(' · ') || null,
            description: plain(v?.description),
            color: v?.color ?? null,
            sku: v?.sku ?? null,
            quantity: Number(i.quantity) || 0,
            price: Number(i.price) || 0,
            technique: i.technique,
            techniquePrice: Number(i.technique_price) || 0,
            photo: photos.get(i.photo) ?? (v?.photo ? photos.get(v.photo) ?? null : null),
          }
        }),
        clientPhone: client?.phone ?? null,
        managerId: deal.manager ?? null,
      }
    }

    const fileName = number => `KP-${number}-${COMPANY.name}.pdf`

    router.get('/deals/:id/pdf', route(async (req, res) => {
      const kp = await load(Number(req.params.id), req.accountability)
      assertOwner(kp.managerId, req.accountability, 'Открыть КП')
      const pdf = await buildKp(kp)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${fileName(kp.deal.number)}"`)
      res.setHeader('Cache-Control', 'no-store')
      res.end(pdf)
    }))

    // Wazzup скачивает файл сам — без входа, по одноразовой ссылке, без перенаправлений
    router.get('/file/:token/:name', (req, res) => {
      const f = files.get(req.params.token)
      if (!f || f.exp < Date.now())
        return fail(res, 404, 'Ссылка устарела')
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `inline; filename="${f.name}"`)
      res.setHeader('Cache-Control', 'no-store')
      res.end(f.buf)
    })

    async function wazzup(method, path, body) {
      const key = process.env.WAZZUP_API_KEY?.trim()
      if (!key)
        throw new KpError('Wazzup не подключён: нет ключа API на сервере', 503)
      const response = await fetch(`${WAZZUP}${path}`, {
        method,
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      }).catch((error) => {
        throw new KpError(`Wazzup не отвечает: ${error.message}`, 502)
      })
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      }
      catch {}
      if (!response.ok || data?.error) {
        logger.warn(`[crm-kp] ${method} ${path}: ${response.status} ${text.slice(0, 500)}`)
        const why = data?.description || data?.error?.description || data?.error?.code || data?.error || `HTTP ${response.status}`
        throw new KpError(`Wazzup не отправил: ${typeof why === 'string' ? why : JSON.stringify(why)}`, 502)
      }
      return data
    }

    router.post('/deals/:id/whatsapp', route(async (req, res) => {
      const dealId = Number(req.params.id)
      const kp = await load(dealId, req.accountability)
      assertOwner(kp.managerId, req.accountability, 'Отправить КП клиенту')
      const chatId = whatsappId(kp.clientPhone)
      if (!chatId)
        throw new KpError('У клиента сделки нет телефона для WhatsApp')

      const channels = await wazzup('GET', '/channels')
      const channel = (channels ?? []).find(c => ['whatsapp', 'wapi'].includes(c.transport) && c.state === 'active')
      if (!channel)
        throw new KpError('В Wazzup нет работающего номера WhatsApp', 503)

      const pdf = await buildKp(kp)
      const token = randomBytes(24).toString('hex')
      const name = fileName(kp.deal.number)
      files.set(token, { buf: pdf, name, exp: Date.now() + FILE_TTL_MS })

      const base = { channelId: channel.channelId, chatType: 'whatsapp', chatId, crmUserId: req.accountability.user }
      await wazzup('POST', '/message', { ...base, text: `Здравствуйте! Коммерческое предложение №${kp.deal.number} от ${COMPANY.name} — в файле ниже.`, crmMessageId: `kp-${dealId}-${token.slice(0, 8)}-t` })
      await wazzup('POST', '/message', { ...base, contentUri: `${publicUrl}/crm-kp/file/${token}/${encodeURIComponent(name)}`, crmMessageId: `kp-${dealId}-${token.slice(0, 8)}-f` })

      const schema = await getSchema()
      await new services.ItemsService('crm_deal_log', { schema, accountability: req.accountability, knex: database })
        .createOne({ deal: dealId, text: `КП №${kp.deal.number} отправлено в WhatsApp на +${chatId}` })
        .catch(error => logger.warn(`[crm-kp] история сделки ${dealId}: ${error.message}`))
      res.json({ data: { ok: true, phone: `+${chatId}` } })
    }))

    // ── фото позиции ───────────────────────────────────────────────────────
    async function ensurePhotoField() {
      const schema = await getSchema()
      if (schema.collections.crm_deal_items?.fields?.photo)
        return
      await new services.FieldsService({ schema, knex: database }).createField('crm_deal_items', {
        field: 'photo',
        type: 'uuid',
        meta: { interface: 'file-image', special: ['file'], note: 'Фото позиции для КП (товар не со склада)' },
        schema: { is_nullable: true },
      })
      await new services.RelationsService({ schema: await getSchema(), knex: database }).createOne({
        collection: 'crm_deal_items',
        field: 'photo',
        related_collection: 'directus_files',
        schema: { on_delete: 'SET NULL' },
      })
      logger.info('[crm-kp] добавлено поле crm_deal_items.photo')
    }
    setTimeout(() => ensurePhotoField().catch(error => logger.error(error, '[crm-kp] поле фото позиции')), 5000).unref?.()

    /** Своя сделка: руководитель — любая, менеджер — только где он ответственный. */
    function assertOwner(managerId, accountability, action) {
      if (!accountability?.admin && (!managerId || managerId !== accountability?.user))
        throw new KpError(`${action} может только менеджер этой сделки или руководитель`, 403)
    }

    /** Позиция своей сделки (иначе 403). */
    async function ownItem(id, accountability) {
      const item = await database('crm_deal_items').where({ id }).first('id', 'deal', 'name', 'photo')
      if (!item)
        throw new KpError('Позиция не найдена', 404)
      const schema = await getSchema()
      const deal = await new services.ItemsService('crm_deals', { schema, accountability, knex: database }).readOne(item.deal, { fields: ['id', 'manager'] })
      assertOwner(deal.manager, accountability, 'Менять фото позиции')
      return item
    }

    const MAX_PHOTO = 8 * 1024 * 1024

    async function savePhoto(item, fileId) {
      const schema = await getSchema()
      const filesService = new services.FilesService({ schema, knex: database })
      const file = await database('directus_files').where({ id: fileId }).first('type', 'filesize')
      if (!file || !String(file.type).startsWith('image/') || Number(file.filesize) > MAX_PHOTO) {
        await filesService.deleteOne(fileId).catch(() => {})
        throw new KpError(!file || !String(file?.type).startsWith('image/') ? 'По ссылке не картинка' : 'Картинка больше 8 МБ')
      }
      await database('crm_deal_items').where({ id: item.id }).update({ photo: fileId })
      if (item.photo)
        await filesService.deleteOne(item.photo).catch(() => {})
      return fileId
    }

    router.post('/items/:id/photo', route(async (req, res) => {
      const item = await ownItem(Number(req.params.id), req.accountability)
      const schema = await getSchema()
      const filesService = new services.FilesService({ schema, knex: database })
      const title = `Позиция сделки: ${item.name || item.id}`.slice(0, 200)
      let fileId
      const url = String(req.body?.url ?? '').trim()
      if (url) {
        if (!/^https?:\/\//i.test(url))
          throw new KpError('Нужна ссылка, которая начинается с http:// или https://')
        // Directus сам не пустит запрос во внутреннюю сеть (IMPORT_IP_DENY_LIST)
        fileId = await filesService.importOne(url, { title, folder: CRM_FILES_FOLDER }).catch((error) => {
          throw new KpError(`Не удалось скачать картинку: ${error.message}`)
        })
      }
      else if (req.body?.data) {
        const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(req.body.data))
        if (!m)
          throw new KpError('Нужна картинка JPEG, PNG или WebP')
        const buf = Buffer.from(m[2], 'base64')
        if (buf.length > MAX_PHOTO)
          throw new KpError('Картинка больше 8 МБ')
        const ext = m[1].split('/')[1].replace('jpeg', 'jpg')
        fileId = await filesService.uploadOne(Readable.from(buf), { title, type: m[1], filename_download: `item-${item.id}.${ext}`, storage: 'local', folder: CRM_FILES_FOLDER })
      }
      else {
        throw new KpError('Укажите ссылку на картинку или загрузите файл')
      }
      res.json({ data: { photo: await savePhoto(item, fileId) } })
    }))

    router.delete('/items/:id/photo', route(async (req, res) => {
      const item = await ownItem(Number(req.params.id), req.accountability)
      if (item.photo) {
        await database('crm_deal_items').where({ id: item.id }).update({ photo: null })
        const schema = await getSchema()
        await new services.FilesService({ schema, knex: database }).deleteOne(item.photo).catch(() => {})
      }
      res.json({ data: { photo: null } })
    }))

    logger.info('[crm-kp] КП по сделкам подключено')
  },
}

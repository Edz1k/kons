/**
 * Каталог Directus → интернет-магазин Tilda.
 *
 * Tilda умеет принимать товары по CommerceML 2 — так в неё выгружают 1С и МойСклад. Здесь мы и есть «1С»:
 * по расписанию собираем каталог из Directus и проходим тот же обмен, что 1С:
 *   checkauth → init → фото (отдельными файлами) → import.xml → offers.xml → import import.xml → import offers.xml.
 *
 * Что уходит в Tilda: опубликованные товары с ценой; раздел = категория; описание; фото всех вариантов
 * (ужатые до 1920 px JPEG — у Tilda предел 3 МБ и 1920 px); варианты по цветам с остатком «на складе минус резерв».
 * Tilda сопоставляет товары по внешнему коду: у товара — brx-<id>, у варианта — brx-<id>#v-<id>.
 * Удалять и скрывать товары CommerceML в Tilda не умеет: снятый с публикации товар получит остаток 0.
 *
 * Настройки — в админке Directus, коллекция «Tilda: синхронизация» (tilda_sync_settings, только администраторам):
 * ссылка на коннектор, имя пользователя и пароль из Tilda («Каталог товаров» → «⋯» → «Синхронизация через CommerceML»)
 * и галочка «выгружать по расписанию». Расписание — TILDA_SYNC_CRON в environment, по умолчанию раз в час в :20.
 *
 * Для администратора (проверка без отправки и ручной запуск):
 *   GET  /tilda-sync/import.xml, GET /tilda-sync/offers.xml — что уйдёт в Tilda
 *   POST /tilda-sync/run                                     — выгрузить сейчас, в ответе журнал обмена
 *   GET  /tilda-sync/status                                  — итог последнего обмена
 */

import { Buffer } from 'node:buffer'

const CATALOG_ID = 'brillex-catalog'
const CLASSIFIER_ID = 'brillex'
const PRICE_TYPE_ID = 'retail'
const IMAGE_TRANSFORM = { transformationParams: { width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true, format: 'jpg', quality: 85 } }
const MAX_IMAGES_PER_PRODUCT = 10

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  // управляющие символы ломают XML-парсер
  // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\v\f\u000E-\u001F]/g, '')
}

const tag = (name, value) => (value === null || value === undefined || value === '' ? '' : `<${name}>${esc(value)}</${name}>`)
const productCode = id => `brx-${id}`
const variantCode = (productId, variantId) => `${productCode(productId)}#v-${variantId}`
const imagePath = fileId => `import_files/${fileId}.jpg`

function header() {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<КоммерческаяИнформация ВерсияСхемы="2.05" ДатаФормирования="${new Date().toISOString().slice(0, 19)}">`
}

/** Каталог из базы: товары, варианты, цвета, категории, фото. Только опубликованное и с ценой. */
async function loadCatalog(db) {
  const products = await db('products')
    .where('status', 'published')
    .andWhere('price', '>', 0)
    .orderBy('id')
    .select('id', 'title', 'slug', 'category', 'price', 'description')
  const ids = products.map(p => p.id)

  const variants = ids.length
    ? await db('product_variants as v')
      .leftJoin('colors as c', 'c.id', 'v.color')
      .whereIn('v.product', ids)
      .orderBy([{ column: 'v.is_default', order: 'desc' }, { column: 'v.id' }])
      .select('v.id', 'v.product', 'v.sku', 'v.stock', 'v.reserved_qty', 'c.name as color')
    : []

  const images = variants.length
    ? await db('product_variants_directus_files as pf')
      .join('directus_files as f', 'f.id', 'pf.directus_files_id')
      .whereIn('pf.product_variants_id', variants.map(v => v.id))
      .where('f.type', 'like', 'image/%')
      .orderBy([{ column: 'pf.product_variants_id' }, { column: 'pf.sort' }, { column: 'pf.id' }])
      .select('pf.product_variants_id as variant', 'f.id as file')
    : []

  const categoryIds = [...new Set(products.map(p => p.category).filter(Boolean))]
  const categories = categoryIds.length ? await db('Categories').whereIn('id', categoryIds).orderBy('title').select('id', 'title') : []

  const imagesByVariant = new Map()
  for (const i of images)
    imagesByVariant.set(i.variant, [...(imagesByVariant.get(i.variant) ?? []), i.file])

  const items = products.map((p) => {
    const vs = variants.filter(v => v.product === p.id).map(v => ({ ...v, images: imagesByVariant.get(v.id) ?? [] }))
    const files = [...new Set(vs.flatMap(v => imagesByVariant.get(v.id) ?? []))].slice(0, MAX_IMAGES_PER_PRODUCT)
    return { ...p, variants: vs, images: files }
  })

  return { items, categories }
}

function buildImportXml({ items, categories }) {
  const groups = categories.map(c => `<Группа>${tag('Ид', `cat-${c.id}`)}${tag('Наименование', c.title)}</Группа>`).join('')
  const goods = items.map((p) => {
    const skus = [...new Set(p.variants.map(v => v.sku?.trim()).filter(Boolean))]
    return `<Товар>${
      tag('Ид', productCode(p.id))
    // у вариантов разные артикулы — у товара артикула нет; пустой тег стирает в Tilda прежнее значение
    }${skus.length === 1 ? tag('Артикул', skus[0]) : '<Артикул></Артикул>'
    }${tag('Наименование', p.title)
    }<БазоваяЕдиница Код="796" НаименованиеПолное="Штука" МеждународноеСокращение="PCE">шт</БазоваяЕдиница>${
      p.category ? `<Группы>${tag('Ид', `cat-${p.category}`)}</Группы>` : ''
    }${tag('Описание', p.description)
    }${p.images.map(f => tag('Картинка', imagePath(f))).join('')
    }</Товар>`
  }).join('')

  return `${header()}`
    + `<Классификатор>${tag('Ид', CLASSIFIER_ID)}${tag('Наименование', 'Каталог Brillex')}<Группы>${groups}</Группы></Классификатор>`
    + `<Каталог СодержитТолькоИзменения="false">${tag('Ид', CATALOG_ID)}${tag('ИдКлассификатора', CLASSIFIER_ID)}${tag('Наименование', 'Каталог Brillex')}<Товары>${goods}</Товары></Каталог>`
    + '</КоммерческаяИнформация>'
}

function offer({ id, name, price, quantity, color, sku, image }) {
  return `<Предложение>${
    tag('Ид', id)
  }${tag('Артикул', sku)
  }${tag('Наименование', name)
  }${image ? tag('Картинка', imagePath(image)) : ''
  }${color ? `<ХарактеристикиТовара><ХарактеристикаТовара>${tag('Наименование', 'Цвет')}${tag('Значение', color)}</ХарактеристикаТовара></ХарактеристикиТовара>` : ''
  }<Цены><Цена>${tag('Представление', `${price} KZT за шт`)}${tag('ИдТипаЦены', PRICE_TYPE_ID)}${tag('ЦенаЗаЕдиницу', price)}${tag('Валюта', 'KZT')}${tag('Единица', 'шт')}${tag('Коэффициент', 1)}</Цена></Цены>${
    tag('Количество', quantity)
  }</Предложение>`
}

const available = v => Math.max(0, (Number(v.stock) || 0) - (Number(v.reserved_qty) || 0))

function buildOffersXml({ items }) {
  const offers = items.map((p) => {
    const price = Number(p.price) || 0
    // один вариант (или варианты без цвета) — простой товар без вариантов в Tilda
    if (p.variants.length <= 1 || p.variants.every(v => !v.color)) {
      const quantity = p.variants.reduce((a, v) => a + available(v), 0)
      return offer({ id: productCode(p.id), name: p.title, price, quantity })
    }
    // Tilda связывает вариант с товаром по коду «товар#вариант»; в названии варианта повторяем характеристику
    return p.variants.map(v => offer({
      id: variantCode(p.id, v.id),
      name: `${p.title} (${v.color ?? 'вариант'})`,
      price,
      quantity: available(v),
      color: v.color,
      sku: v.sku?.trim(),
      // фото варианта: первое фото этого цвета (sendVariantImage — отправляем ли его в этот обмен)
      image: p.sendVariantImages?.has(v.id) ? v.images[0] : null,
    })).join('')
  }).join('')

  return `${header()}`
    + `<ПакетПредложений СодержитТолькоИзменения="false">${tag('Ид', `${CATALOG_ID}#offers`)}${tag('Наименование', 'Цены и остатки Brillex')}${tag('ИдКаталога', CATALOG_ID)}${tag('ИдКлассификатора', CLASSIFIER_ID)}`
    + `<ТипыЦен><ТипЦены>${tag('Ид', PRICE_TYPE_ID)}${tag('Наименование', 'Розничная')}${tag('Валюта', 'KZT')}</ТипЦены></ТипыЦен>`
    + `<Предложения>${offers}</Предложения></ПакетПредложений>`
    + '</КоммерческаяИнформация>'
}

/** Клиент обмена CommerceML: одна сессия (cookie из checkauth), ответы Tilda — текст построчно. */
function createExchange({ url, login, password, log }) {
  let cookie = ''
  const base = url.includes('?') ? `${url}&` : `${url}?`

  async function call(params, { method = 'GET', body } = {}) {
    const query = new URLSearchParams({ type: 'catalog', ...params }).toString()
    const headers = { Authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` }
    if (cookie)
      headers.Cookie = cookie
    if (body)
      headers['Content-Type'] = 'application/octet-stream'
    const response = await fetch(`${base}${query}`, { method, headers, body, signal: AbortSignal.timeout(120_000) })
    const text = (await response.text()).trim()
    // checkauth возвращает cookie сессии — в журнал её не пишем
    const short = (params.mode === 'checkauth' ? text.split('\n')[0] : text.split('\n').slice(0, 3).join(' | ')).slice(0, 300)
    const failed = !response.ok || /^failure/i.test(text)
    // по каждой фотографии — только ошибки, иначе журнал тонет в сотнях строк
    if (failed || !params.filename?.startsWith('import_files/'))
      log(`${params.mode}${params.filename ? ` ${params.filename}` : ''}: HTTP ${response.status} ${short}`)
    if (failed)
      throw new Error(`Tilda: ${params.mode}${params.filename ? ` ${params.filename}` : ''} — ${short || `HTTP ${response.status}`}`)
    return text.split(/\r?\n/)
  }

  return {
    async checkauth() {
      const [status, name, value] = await call({ mode: 'checkauth' })
      if (status !== 'success')
        throw new Error(`Tilda не приняла авторизацию: ${status}`)
      if (name && value)
        cookie = `${name}=${value}`
    },
    init: () => call({ mode: 'init' }),
    file: (filename, body) => call({ mode: 'file', filename }, { method: 'POST', body }),
    async import(filename) {
      // 1С повторяет import, пока сайт отвечает «progress»
      for (let i = 0; i < 60; i++) {
        const [status] = await call({ mode: 'import', filename })
        if (status !== 'progress')
          return
        await new Promise(r => setTimeout(r, 3000))
      }
      throw new Error(`Tilda: импорт ${filename} не закончился за 3 минуты`)
    },
  }
}

/** для проверки выгрузки без обмена (скрипты на сервере) */
export { buildImportXml, buildOffersXml, loadCatalog }

export default ({ schedule, init, action }, { database, services, getSchema, env, logger }) => {
  let last = { at: null, ok: null, summary: 'Ещё не запускалось', log: [] }
  let running = null

  async function imageBuffer(fileId) {
    const assets = new services.AssetsService({ schema: await getSchema(), knex: database })
    const { stream } = await assets.getAsset(fileId, IMAGE_TRANSFORM)
    const chunks = []
    for await (const chunk of stream)
      chunks.push(chunk)
    return Buffer.concat(chunks)
  }

  async function sync(trigger) {
    const settings = await database('tilda_sync_settings').first()
    const url = settings?.connector_url
    const login = settings?.login
    const password = settings?.password
    if (!url || !login || !password)
      throw new Error('В Directus не заполнены настройки «Tilda: синхронизация» (ссылка, имя пользователя, пароль)')

    const log = []
    const write = (line) => {
      log.push(`${new Date().toISOString().slice(11, 19)} ${line}`)
      logger.info(`[tilda-sync] ${line}`)
    }
    const started = Date.now()
    write(`старт (${trigger})`)

    try {
      const catalog = await loadCatalog(database)
      // Фото уходят только у новых товаров и у тех, где набор фото поменялся: Tilda на каждую присланную
      // картинку добавляет её в товар, и при каждом обмене фото бы дублировались.
      const sentBefore = settings.sent_images ?? {}
      const imagesKey = p => p.images.join(',')
      const outgoing = {
        ...catalog,
        items: catalog.items.map(p => ({
          ...p,
          images: sentBefore[p.id] === imagesKey(p) ? [] : p.images,
          // у варианта своё фото (выбрал «Белый» — видит белый); тоже только новое или изменённое
          sendVariantImages: new Set(p.variants.filter(v => v.images[0] && sentBefore[`v${v.id}`] !== v.images[0]).map(v => v.id)),
        })),
      }
      const images = [...new Set(outgoing.items.flatMap(p => [
        ...p.images,
        ...p.variants.filter(v => p.sendVariantImages.has(v.id)).map(v => v.images[0]),
      ]))]
      write(`товаров ${catalog.items.length}, разделов ${catalog.categories.length}, новых или изменённых фото ${images.length}`)

      const exchange = createExchange({ url, login, password, log: write })
      await exchange.checkauth()
      await exchange.init()

      // фото — до файлов с данными (так требует Tilda)
      let sent = 0
      for (const fileId of images) {
        try {
          await exchange.file(imagePath(fileId), await imageBuffer(fileId))
          sent++
        }
        catch (error) {
          write(`фото ${fileId} пропущено: ${error.message}`)
        }
      }
      write(`фото отправлено: ${sent} из ${images.length}`)

      await exchange.file('import.xml', Buffer.from(buildImportXml(outgoing), 'utf8'))
      await exchange.file('offers.xml', Buffer.from(buildOffersXml(outgoing), 'utf8'))
      await exchange.import('import.xml')
      await exchange.import('offers.xml')

      // запоминаем, какие фото у каких товаров теперь в Tilda
      // Вариант, который Tilda создаёт в этом обмене, фото не получает — она цепляет его только к уже
      // существующему варианту. Поэтому фото нового варианта считаем отправленным со второго обмена:
      // в первый помечаем вариант как известный (known:v<id>), во второй фото уйдёт ещё раз и прилипнет.
      const multi = p => p.variants.length > 1 && p.variants.some(v => v.color)
      const sentNow = Object.fromEntries(catalog.items.flatMap(p => [
        [p.id, imagesKey(p)],
        ...(multi(p) ? p.variants.map(v => [`known:v${v.id}`, true]) : []),
        ...p.variants
          .filter(v => v.images[0] && (!multi(p) || sentBefore[`known:v${v.id}`]))
          .map(v => [`v${v.id}`, v.images[0]]),
      ]))
      await database('tilda_sync_settings').where({ id: 1 }).update({ sent_images: JSON.stringify(sentNow) })

      const summary = `Выгружено ${catalog.items.length} товаров и ${sent} фото за ${Math.round((Date.now() - started) / 1000)} с`
      write(summary)
      last = { at: new Date().toISOString(), ok: true, summary, log }
    }
    catch (error) {
      write(`ошибка: ${error.message}`)
      last = { at: new Date().toISOString(), ok: false, summary: error.message, log }
    }
    // итог — в карточку настроек в Directus (knex напрямую: без событий, чтобы не запустить обмен заново)
    await database('tilda_sync_settings').where({ id: 1 }).update({ last_sync_at: new Date(), last_result: `${last.ok ? '✓' : '✗'} ${last.summary}\n\n${log.join('\n')}`.slice(0, 20000) }).catch(error => logger.warn(`[tilda-sync] не записал итог: ${error.message}`))
    return last
  }

  /** Один обмен за раз: расписание и ручной запуск не пересекаются. */
  function run(trigger) {
    if (!running)
      running = sync(trigger).finally(() => (running = null))
    return running
  }

  const cron = env.TILDA_SYNC_CRON ?? '20 * * * *'
  schedule(cron, async () => {
    const settings = await database('tilda_sync_settings').first().catch(() => null)
    if (settings?.enabled)
      await run('расписание')
  })

  // «Выгрузить сейчас» в карточке настроек: раз в минуту смотрим флаг, снимаем его и запускаем обмен
  schedule('* * * * *', async () => {
    const taken = await database('tilda_sync_settings').where({ id: 1, run_now: true }).update({ run_now: false }).catch(() => 0)
    if (taken)
      await run('кнопка «Выгрузить сейчас»')
  })

  // сохранили настройки (вставили данные из Tilda или включили) — выгружаем сразу, не дожидаясь расписания
  action('tilda_sync_settings.items.update', async ({ payload }) => {
    const touched = ['enabled', 'connector_url', 'login', 'password'].some(f => f in payload)
    const settings = touched ? await database('tilda_sync_settings').first() : null
    if (settings?.enabled)
      run('сохранение настроек')
  })

  init('routes.custom.before', ({ app }) => {
    const adminOnly = (req, res, next) => (req.accountability?.admin ? next() : res.status(403).json({ errors: [{ message: 'Только для администратора' }] }))
    const xml = build => async (_req, res, next) => {
      try {
        res.type('application/xml; charset=utf-8').send(build(await loadCatalog(database)))
      }
      catch (error) {
        next(error)
      }
    }

    app.get('/tilda-sync/import.xml', adminOnly, xml(buildImportXml))
    app.get('/tilda-sync/offers.xml', adminOnly, xml(buildOffersXml))
    app.get('/tilda-sync/status', adminOnly, (_req, res) => res.json({ data: { ...last, running: Boolean(running), cron } }))
    app.post('/tilda-sync/run', adminOnly, async (_req, res, next) => {
      try {
        res.json({ data: await run('вручную') })
      }
      catch (error) {
        next(error)
      }
    })
  })
}

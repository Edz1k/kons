/**
 * CRM: заявки на оплату поставщикам. Менеджер просит оплатить → руководитель согласует → оплачено.
 *
 *   GET    /crm-pay                  менеджеру — только свои заявки, руководителю — все
 *   POST   /crm-pay                  новая заявка (у руководителя сразу согласована)
 *   PATCH  /crm-pay/:id              поправить: менеджер — свою, пока её не согласовали
 *   DELETE /crm-pay/:id              удалить: так же; оплаченную не удалить никому
 *   POST   /crm-pay/:id/status       согласовать, отклонить, оплачено — только руководитель
 *   POST   /crm-pay/:id/file         фото или PDF счёта (тело запроса — сам файл)
 *   GET    /crm-pay/:id/file
 *   GET    /crm-pay/summary?month=   пришло, ушло и расходы по сделкам — только руководитель
 *
 * Счета лежат в своей таблице, а не в файлах Directus: файлы CRM открыты всем менеджерам, а здесь бывают
 * аренда и зарплаты. Таблицы crm_pay_* в Directus не заведены — доступ проверяет только этот файл.
 */
import { Buffer } from 'node:buffer'

const ROLE_MANAGER = '25691c6a-7bae-425a-842d-eb6bc17de5cc' // «CRM: менеджер»
const STAFF_CATEGORIES = ['goods', 'print', 'delivery', 'other']
const CATEGORIES = [...STAFF_CATEGORIES, 'rent', 'ads', 'salary', 'tax']
const MAX_FILE = 10 * 1024 * 1024
/** из какого состояния куда можно */
const MOVES = { approved: ['new', 'rejected', 'paid'], rejected: ['new', 'approved'], paid: ['approved'] }

/** Тип файла — по содержимому: имени и заголовку не верим. */
function fileType(b) {
  if (b.subarray(0, 5).toString('latin1') === '%PDF-')
    return 'application/pdf'
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF)
    return 'image/jpeg'
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    return 'image/png'
  return null
}

const refuse = (text, status = 400) => Object.assign(new Error(text), { status })
const money = v => `${Math.round(Number(v)).toLocaleString('ru-RU')} ₸`
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date())

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    // дочитываем до конца, но не храним: оборвать приём — человек увидит «нет связи» вместо причины
    if (size <= MAX_FILE)
      chunks.push(chunk)
  }
  if (size > MAX_FILE)
    throw refuse('Файл больше 10 МБ', 413)
  return Buffer.concat(chunks)
}

export default {
  id: 'crm-pay',
  handler: (router, { database: db, logger }) => {
    let ready = null
    const init = () => (ready ??= (async () => {
      await db.raw(`create table if not exists crm_pay_requests (
        id serial primary key,
        supplier varchar(200) not null,
        amount numeric(12,2) not null check (amount > 0),
        category varchar(20) not null,
        purpose varchar(500),
        deal integer references crm_deals(id) on delete set null,
        status varchar(20) not null default 'new' check (status in ('new','approved','rejected','paid')),
        reason varchar(300),
        created_by uuid references directus_users(id) on delete set null,
        created_at timestamptz not null default now(),
        decided_by uuid references directus_users(id) on delete set null,
        decided_at timestamptz,
        paid_by uuid references directus_users(id) on delete set null,
        paid_on date)`)
      await db.raw(`create table if not exists crm_pay_files (
        request_id integer primary key references crm_pay_requests(id) on delete cascade,
        type varchar(40) not null, data bytea not null)`)
    })().catch((error) => {
      ready = null
      throw error
    }))

    const route = fn => async (req, res) => {
      const acc = req.accountability
      if (!acc?.user || !(acc.admin || acc.role === ROLE_MANAGER))
        return res.status(403).json({ errors: [{ message: 'Оплаты доступны руководителям и менеджерам' }] })
      try {
        await init()
        const data = await fn({ user: acc.user, head: acc.admin === true, req, res })
        if (!res.headersSent)
          res.json({ data: data ?? { ok: true } })
      }
      catch (error) {
        if (!error.status)
          logger.error(error, '[crm-pay]')
        res.status(error.status ?? 500).json({ errors: [{ message: error.status ? error.message : 'Не получилось. Попробуйте ещё раз' }] })
      }
    }
    const onlyHead = (who) => {
      if (!who.head)
        throw refuse('Это может только руководитель', 403)
    }

    async function clean(body, who) {
      const supplier = String(body?.supplier ?? '').trim().slice(0, 200)
      const amount = Math.round(Number(body?.amount) * 100) / 100
      if (!supplier)
        throw refuse('Напишите, кому платим')
      if (!(amount > 0 && amount < 1e9))
        throw refuse('Проверьте сумму')
      if (!(who.head ? CATEGORIES : STAFF_CATEGORIES).includes(body.category))
        throw refuse('Выберите, за что платим')
      let deal = null
      if (body.deal) {
        const row = await db('crm_deals').where({ number: Number.parseInt(body.deal) || 0 }).first('id', 'manager')
        if (!row || (!who.head && row.manager !== who.user))
          throw refuse(who.head ? 'Сделки с таким номером нет' : 'Среди ваших сделок нет такого номера')
        deal = row.id
      }
      return { supplier, amount, category: body.category, purpose: String(body.purpose ?? '').trim().slice(0, 500) || null, deal }
    }

    /** Заявка, которую этот человек может менять. Чужую менеджеру не показываем вовсе. */
    async function find(who, id, change = false) {
      const row = await db('crm_pay_requests').where({ id: Number.parseInt(id) || 0 }).first()
      if (!row || (!who.head && row.created_by !== who.user))
        throw refuse('Заявка не найдена', 404)
      if (change && row.status === 'paid')
        throw refuse('Заявка уже оплачена. Сначала снимите отметку об оплате')
      if (change && !who.head && row.status === 'approved')
        throw refuse('Заявка уже согласована. Чтобы изменить, попросите руководителя')
      return row
    }

    /** Колокольчик CRM; на телефон это же уведомление отправит crm-push (по началу текста). Сбой заявке не мешает. */
    async function notify(recipients, text, warn = false) {
      const list = [...new Set(recipients)].filter(Boolean)
      if (list.length)
        await db('crm_notifications').insert(list.map(recipient => ({ recipient, kind: 'system', text: text.slice(0, 250), warn }))).catch(error => logger.warn(error, '[crm-pay] уведомление'))
    }
    const heads = () => db('directus_users as u')
      .join('directus_access as a', q => q.on('a.user', 'u.id').orOn('a.role', 'u.role'))
      .join('directus_policies as p', 'p.id', 'a.policy')
      .where({ 'p.admin_access': true, 'u.status': 'active' })
      .distinct()
      .pluck('u.id')

    const list = () => db('crm_pay_requests as r')
      .leftJoin('directus_users as u', 'u.id', 'r.created_by')
      .leftJoin('crm_deals as d', 'd.id', 'r.deal')
      .leftJoin('crm_pay_files as f', 'f.request_id', 'r.id')
      .select('r.id', 'r.supplier', 'r.category', 'r.purpose', 'r.status', 'r.reason', 'r.created_at', 'r.decided_at', 'r.deal', 'd.number as deal_number', 'f.type as file', db.raw('r.amount::float8 as amount'), db.raw(`to_char(r.paid_on, 'YYYY-MM-DD') as paid_on`), db.raw(`nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as author`))
      .orderBy('r.id', 'desc')

    router.get('/', route(async (who) => {
      const q = list().limit(3000)
      return who.head ? q : q.where('r.created_by', who.user)
    }))

    router.get('/summary', route(async (who) => {
      onlyHead(who)
      const month = String(who.req.query.month ?? '')
      if (!/^20\d\d-(?:0[1-9]|1[0-2])$/.test(month))
        throw refuse('Проверьте месяц')
      const from = `${month}-01`
      const inMonth = (q, col) => q.whereRaw(`?? >= ?::date and ?? < ?::date + interval '1 month'`, [col, from, col, from])
      const sum = async q => Number((await q.first(db.raw('coalesce(sum(amount), 0) as s'))).s)
      const [income, spent, waiting, categories, deals] = await Promise.all([
        sum(inMonth(db('crm_payments'), 'paid_on')),
        sum(inMonth(db('crm_pay_requests').where({ status: 'paid' }), 'paid_on')),
        sum(db('crm_pay_requests').whereIn('status', ['new', 'approved'])),
        inMonth(db('crm_pay_requests').where({ status: 'paid' }), 'paid_on').groupBy('category').select('category', db.raw('sum(amount)::float8 as amount')).orderBy('amount', 'desc'),
        // по сделке считаем всё время: предоплата и расход часто в разных месяцах
        db('crm_deals as d')
          .whereIn('d.id', inMonth(db('crm_pay_requests').where({ status: 'paid' }).whereNotNull('deal'), 'paid_on').select('deal'))
          .select('d.id', 'd.number', 'd.title', db.raw('(select coalesce(sum(amount), 0)::float8 from crm_payments p where p.deal = d.id) as income'), db.raw(`(select coalesce(sum(amount), 0)::float8 from crm_pay_requests r where r.deal = d.id and r.status = 'paid') as spent`))
          .orderBy('d.number', 'desc'),
      ])
      return { income, spent, waiting, categories, deals }
    }))

    router.post('/', route(async (who) => {
      const data = await clean(who.req.body, who)
      const [row] = await db('crm_pay_requests')
        .insert({ ...data, created_by: who.user, ...(who.head ? { status: 'approved', decided_by: who.user, decided_at: new Date() } : {}) })
        .returning('id')
      if (!who.head)
        await notify(await heads(), `Оплата на согласование: ${money(data.amount)}, ${data.supplier}`)
      return { id: row.id }
    }))

    router.patch('/:id', route(async (who) => {
      const row = await find(who, who.req.params.id, true)
      const data = await clean(who.req.body, who)
      // менеджер поправил отклонённую — снова на согласование; статус в условии: её могли согласовать в эту секунду
      const next = who.head ? {} : { status: 'new', reason: null, decided_by: null, decided_at: null }
      const done = await db('crm_pay_requests').where({ id: row.id, status: row.status }).update({ ...data, ...next })
      if (!done)
        throw refuse('Заявку только что изменили. Обновите страницу', 409)
      if (!who.head && row.status === 'rejected')
        await notify(await heads(), `Оплата на согласование: ${money(data.amount)}, ${data.supplier}`)
    }))

    router.delete('/:id', route(async (who) => {
      const row = await find(who, who.req.params.id, true)
      if (!(await db('crm_pay_requests').where({ id: row.id, status: row.status }).del()))
        throw refuse('Заявку только что изменили. Обновите страницу', 409)
    }))

    router.post('/:id/status', route(async (who) => {
      onlyHead(who)
      const row = await find(who, who.req.params.id)
      const { status } = who.req.body ?? {}
      if (!Object.hasOwn(MOVES, status) || !MOVES[status].includes(row.status))
        throw refuse('Заявку уже изменили. Обновите страницу', 409)
      const reason = String(who.req.body.reason ?? '').trim().slice(0, 300) || null
      const day = String(who.req.body.paid_on ?? today())
      if (status === 'paid' && (!/^20\d\d-\d\d-\d\d$/.test(day) || Number.isNaN(Date.parse(day)) || day > today()))
        throw refuse('Проверьте дату оплаты')
      const data = status === 'paid'
        ? { status, paid_by: who.user, paid_on: day }
        : { status, reason: status === 'rejected' ? reason : null, decided_by: who.user, decided_at: new Date(), paid_by: null, paid_on: null }
      if (!(await db('crm_pay_requests').where({ id: row.id, status: row.status }).update(data)))
        throw refuse('Заявку уже изменили. Обновите страницу', 409)
      const undo = row.status === 'paid'
      if (row.created_by !== who.user && !undo) {
        const what = { approved: 'Оплата согласована', rejected: 'Оплата отклонена', paid: 'Оплата проведена' }[status]
        await notify([row.created_by], `${what}: ${money(row.amount)}, ${row.supplier}${status === 'rejected' && reason ? `. ${reason}` : ''}`, status === 'rejected')
      }
    }))

    router.post('/:id/file', route(async (who) => {
      const row = await find(who, who.req.params.id, !who.head)
      const data = await readBody(who.req)
      const type = fileType(data)
      if (!type)
        throw refuse('Нужен PDF или фото счёта')
      await db('crm_pay_files').insert({ request_id: row.id, type, data }).onConflict('request_id').merge()
    }))

    router.get('/:id/file', route(async (who) => {
      const row = await find(who, who.req.params.id)
      const file = await db('crm_pay_files').where({ request_id: row.id }).first()
      if (!file)
        throw refuse('Счёт не приложен', 404)
      who.res.set({ 'Content-Type': file.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment' }).send(file.data)
    }))
  },
}

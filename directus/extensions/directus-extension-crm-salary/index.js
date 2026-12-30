/**
 * CRM: зарплаты — кому, когда и сколько выдали. Весь раздел только для руководителей.
 *
 *   GET    /crm-salary?from=&to=    люди и выплаты за период, обе даты включительно
 *   POST   /crm-salary/people       добавить человека
 *   PATCH  /crm-salary/people/:id   имя, офис или цех, убрать из списка или вернуть
 *   DELETE /crm-salary/people/:id   удалить: только если выплат не было
 *   POST   /crm-salary/payouts      записать выплату
 *   PATCH  /crm-salary/payouts/:id  поправить
 *   DELETE /crm-salary/payouts/:id
 *
 * Таблицы crm_salary_* в Directus не заведены: в его правах и списках их нет, доступ проверяет только этот файл.
 */
const DEPTS = ['office', 'shop'] // офис, цех
const refuse = (text, status = 400) => Object.assign(new Error(text), { status })
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty' }).format(new Date())
/** настоящая дата: 2026-02-31 не пройдёт */
const isDay = s => /^20\d\d-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
const isKey = s => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s)
const idOf = v => (/^\d{1,9}$/.test(String(v)) ? Number(v) : 0)

export default {
  id: 'crm-salary',
  handler: (router, { database: db, logger }) => {
    let ready = null
    const init = () => (ready ??= (async () => {
      await db.raw(`create table if not exists crm_salary_people (
        id serial primary key,
        name varchar(100) not null,
        dept varchar(10) not null check (dept in ('office','shop')),
        active boolean not null default true,
        created_at timestamptz not null default now())`)
      await db.raw(`create unique index if not exists crm_salary_people_name on crm_salary_people (lower(name))`)
      await db.raw(`create table if not exists crm_salary_payouts (
        id serial primary key,
        person integer not null references crm_salary_people(id) on delete restrict,
        amount numeric(12,2) not null check (amount > 0),
        paid_on date not null,
        note varchar(300),
        key uuid not null unique,
        created_by uuid references directus_users(id) on delete set null,
        created_at timestamptz not null default now())`)
      await db.raw(`create index if not exists crm_salary_payouts_day on crm_salary_payouts (paid_on)`)
    })().catch((error) => {
      ready = null
      throw error
    }))

    const route = fn => async (req, res) => {
      const acc = req.accountability
      if (!acc?.user || acc.admin !== true)
        return res.status(403).json({ errors: [{ message: 'Зарплаты доступны только руководителям' }] })
      try {
        await init()
        res.set('Cache-Control', 'private, no-store')
        res.json({ data: await fn(req, acc.user) ?? { ok: true } })
      }
      catch (error) {
        if (!error.status)
          logger.error(error, '[crm-salary]')
        res.status(error.status ?? 500).json({ errors: [{ message: error.status ? error.message : 'Не получилось. Попробуйте ещё раз' }] })
      }
    }

    function nameOf(body) {
      const name = String(body?.name ?? '').replace(/\s+/g, ' ').trim()
      if (!name || name.length > 100)
        throw refuse('Напишите имя')
      return name
    }
    function deptOf(body) {
      if (!DEPTS.includes(body?.dept))
        throw refuse('Выберите: офис или цех')
      return body.dept
    }
    const taken = (error) => {
      throw error.code === '23505' ? refuse('Такой человек уже есть в списке. Если его убрали, нажмите «Показать убранных»', 409) : error
    }

    async function payout(body) {
      const amount = Math.round(Number(body?.amount) * 100) / 100
      if (!(amount > 0 && amount < 1e9))
        throw refuse('Проверьте сумму')
      const day = String(body.paid_on ?? '')
      if (!isDay(day) || day > today())
        throw refuse('Проверьте дату: она не может быть позже сегодняшней')
      const person = await db('crm_salary_people').where({ id: idOf(body.person) }).first('id')
      if (!person)
        throw refuse('Выберите, кому выдали')
      return { person: person.id, amount, paid_on: day, note: String(body.note ?? '').trim().slice(0, 300) || null }
    }

    router.get('/', route(async (req) => {
      const [from, to] = [String(req.query.from ?? ''), String(req.query.to ?? '')]
      if (!isDay(from) || !isDay(to) || from > to)
        throw refuse('Проверьте даты: «с» должна быть не позже «по»')
      const [people, payouts] = await Promise.all([
        db('crm_salary_people as p').select('p.id', 'p.name', 'p.dept', 'p.active', db.raw('exists(select 1 from crm_salary_payouts x where x.person = p.id) as used')).orderBy('p.name'),
        db('crm_salary_payouts as x')
          .leftJoin('directus_users as u', 'u.id', 'x.created_by')
          .whereRaw('x.paid_on between ?::date and ?::date', [from, to])
          .select('x.id', 'x.person', 'x.note', db.raw('x.amount::float8 as amount'), db.raw(`to_char(x.paid_on, 'YYYY-MM-DD') as paid_on`), db.raw(`nullif(trim(concat_ws(' ', u.first_name, u.last_name)), '') as author`))
          .orderBy([{ column: 'x.paid_on', order: 'desc' }, { column: 'x.id', order: 'desc' }]),
      ])
      return { people, payouts }
    }))

    router.post('/people', route(async (req) => {
      const [row] = await db('crm_salary_people').insert({ name: nameOf(req.body), dept: deptOf(req.body) }).returning('id').catch(taken)
      return { id: row.id }
    }))
    router.patch('/people/:id', route(async (req) => {
      const data = {}
      if (req.body?.name !== undefined)
        data.name = nameOf(req.body)
      if (req.body?.dept !== undefined)
        data.dept = deptOf(req.body)
      if (typeof req.body?.active === 'boolean')
        data.active = req.body.active
      if (!Object.keys(data).length)
        throw refuse('Нечего менять')
      if (!(await db('crm_salary_people').where({ id: idOf(req.params.id) }).update(data).catch(taken)))
        throw refuse('Человек не найден. Обновите страницу', 404)
    }))
    router.delete('/people/:id', route(async (req) => {
      const done = await db('crm_salary_people').where({ id: idOf(req.params.id) }).del().catch((error) => {
        throw error.code === '23503' ? refuse('У этого человека есть выплаты. Уберите его из списка, история сохранится') : error
      })
      if (!done)
        throw refuse('Человек не найден. Обновите страницу', 404)
    }))

    router.post('/payouts', route(async (req, user) => {
      if (!isKey(String(req.body?.key)))
        throw refuse('Обновите страницу и попробуйте ещё раз')
      // key создаёт окно выплаты: двойное нажатие или повтор после обрыва связи не запишут деньги дважды
      await db('crm_salary_payouts').insert({ ...await payout(req.body), key: req.body.key, created_by: user }).onConflict('key').ignore()
    }))
    router.patch('/payouts/:id', route(async (req) => {
      if (!(await db('crm_salary_payouts').where({ id: idOf(req.params.id) }).update(await payout(req.body))))
        throw refuse('Выплата не найдена. Обновите страницу', 404)
    }))
    router.delete('/payouts/:id', route(async (req) => {
      if (!(await db('crm_salary_payouts').where({ id: idOf(req.params.id) }).del()))
        throw refuse('Выплата не найдена. Обновите страницу', 404)
    }))
  },
}

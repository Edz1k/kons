import type { Deal, Lead, Payment, Stage } from '~/types/crm'
import { ACTIVE_STAGES, balance, dayOf, itemSum, n, SOURCES, STAGE_NAME, STAGES, subtotal, total, visitSource } from '~/utils/crm'

/**
 * Цифры «Сводки». Всё считается в браузере из того, что CRM уже загрузила (сделки с позициями и оплатами, заявки, задачи).
 * Деньги — по оплатам (что реально пришло), сделки — по дате создания.
 * Период выбирает руководитель; рядом всегда тот же отрезок перед ним — для сравнения.
 */

export type PeriodId = 'month' | 'prev' | '90' | 'custom'
export type Range = [Date, Date]

const DAY = 864e5
/** дошли до цеха — значит, заказ состоялся */
export const WON: Stage[] = ['prod', 'ready', 'done']
const LATE: Stage[] = ['prod', 'ready']
/** сделка «застряла», если её не трогали столько дней */
export const STALE_DAYS = 7
/** клиент «уснул», если не заказывал столько дней */
export const SLEEP_DAYS = 120

const at = (s: string) => new Date(s.length === 10 ? `${s}T12:00` : s)
export function within(s: string | null | undefined, [from, to]: Range) {
  if (!s)
    return false
  const d = at(s)
  return d >= from && d <= to
}
const days = (a: string, b: string | Date) => ((b instanceof Date ? b : at(b)).getTime() - at(a).getTime()) / DAY
const sum = <T>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0)
function median(xs: number[]) {
  if (!xs.length)
    return null
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
function group<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>()
  for (const r of rows)
    m.set(key(r), [...(m.get(key(r)) ?? []), r])
  return m
}

/** доля товара в сумме сделки; null — позиций нет, делить не на что */
function goodsShare(d: Deal) {
  const all = subtotal(d)
  return all ? sum(d.items ?? [], i => n(i.quantity) * n(i.price)) / all : null
}
/** себестоимость сделки; null — хотя бы у одной позиции её не внесли */
export function dealCost(d: Deal) {
  const items = d.items ?? []
  if (!items.length || items.some(i => i.cost === undefined || i.cost === null || i.cost === ''))
    return null
  return sum(items, i => n(i.quantity) * n(i.cost))
}

export function useStats() {
  const crm = useCrmStore()

  // ── период ────────────────────────────────────────────────────────────
  const period = ref<PeriodId>('month')
  const from = ref(dayOf(new Date(Date.now() - 30 * DAY)))
  const to = ref(dayOf(new Date()))

  const range = computed<Range>(() => {
    const now = new Date()
    if (period.value === 'month')
      return [new Date(now.getFullYear(), now.getMonth(), 1), now]
    if (period.value === 'prev')
      return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59)]
    if (period.value === 'custom')
      return [new Date(`${from.value}T00:00`), new Date(`${to.value}T23:59:59`)]
    return [new Date(now.getTime() - 90 * DAY), now]
  })
  /** с чем сравниваем: отрезок той же длины прямо перед выбранным */
  const prevRange = computed<Range>(() => {
    const now = new Date()
    if (period.value === 'month') {
      // с 1-го по тот же день и час прошлого месяца — честно, а не с целым месяцем
      const lastDay = new Date(now.getFullYear(), now.getMonth(), 0).getDate()
      return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth() - 1, Math.min(now.getDate(), lastDay), now.getHours(), now.getMinutes())]
    }
    if (period.value === 'prev')
      return [new Date(now.getFullYear(), now.getMonth() - 2, 1), new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59)]
    const [a, b] = range.value
    const len = b.getTime() - a.getTime()
    return [new Date(a.getTime() - len - 1000), new Date(a.getTime() - 1000)]
  })
  const prevName = computed(() => ({ month: 'к прошлому месяцу', prev: 'к позапрошлому', 90: 'к прошлым 90 дням', custom: 'к прошлому отрезку' })[period.value])
  const prevHint = computed(() => ({ month: 'с 1-го числа по тот же день прошлого месяца', prev: 'весь позапрошлый месяц', 90: '90 дней перед этими', custom: 'столько же дней перед выбранными' })[period.value])
  const inRange = (s: string | null | undefined) => within(s, range.value)

  // ── деньги и сделки за период ─────────────────────────────────────────
  /**
   * Чья оплата. Сделку могут передать другому менеджеру — тогда прошлые оплаты остаются за тем, кто их внёс,
   * если он менеджер. Оплаты, которые вносит руководитель, — за текущим менеджером сделки.
   */
  function payer(p: Payment, d: Deal) {
    const by = typeof p.user_created === 'string' ? p.user_created : p.user_created?.id ?? null
    // роль «CRM: менеджер», не руководитель (руководители тоже бывают ответственными)
    return by && crm.staffById.get(by)?.role === ROLE_MANAGER ? by : d.manager
  }

  const allPayments = computed(() => crm.deals.flatMap((d) => {
    const share = goodsShare(d)
    return (d.payments ?? []).map(p => ({ ...p, manager: payer(p, d), share }))
  }))
  const paymentsIn = (r: Range) => allPayments.value.filter(p => within(p.paid_on, r))
  const payments = computed(() => paymentsIn(range.value))
  const cash = computed(() => sum(payments.value, p => n(p.amount)))
  const cashGoods = computed(() => Math.round(sum(payments.value, p => n(p.amount) * (p.share ?? 0))))
  const cashPrint = computed(() => Math.round(sum(payments.value, p => (p.share === null ? 0 : n(p.amount) * (1 - p.share)))))
  const cashUnknown = computed(() => cash.value - cashGoods.value - cashPrint.value)

  const createdIn = (r: Range) => crm.deals.filter(d => within(d.date_created, r))
  const created = computed(() => createdIn(range.value))
  const won = computed(() => created.value.filter(d => WON.includes(d.stage)))
  const lost = computed(() => created.value.filter(d => d.stage === 'lost'))
  /** ещё не решилось: не дошли ни до цеха, ни до отказа */
  const undecided = computed(() => created.value.filter(d => !WON.includes(d.stage) && d.stage !== 'lost'))
  function conv(rows: Deal[]) {
    const w = rows.filter(d => WON.includes(d.stage)).length
    const l = rows.filter(d => d.stage === 'lost').length
    return w + l ? Math.round(w / (w + l) * 100) : null
  }
  const conversion = computed(() => conv(created.value))
  /** за 90 дней — устойчивее: в начале месяца закрытых сделок мало, и цифра скачет */
  const conversion90 = computed(() => conv(createdIn([new Date(Date.now() - 90 * DAY), new Date()])))

  // ── сравнение ─────────────────────────────────────────────────────────
  const prev = computed(() => {
    const r = prevRange.value
    return { cash: sum(paymentsIn(r), p => n(p.amount)), created: createdIn(r).length, conversion: conv(createdIn(r)) }
  })
  /** «↑ 12%»: рост — up true; для конверсии — разница в процентных пунктах */
  function delta(cur: number | null, before: number | null, points = false) {
    if (cur === null || before === null || (!before && !cur))
      return null
    if (!before)
      return { text: 'было 0', up: true as boolean | null }
    const diff = points ? cur - before : Math.round((cur - before) / before * 100)
    if (!diff)
      return { text: 'как раньше', up: null }
    return { text: `${diff > 0 ? '↑' : '↓'} ${Math.abs(diff)}${points ? ' п.п.' : '%'}`, up: diff > 0 }
  }
  const deltas = computed(() => ({
    cash: delta(cash.value, prev.value.cash),
    created: delta(created.value.length, prev.value.created),
    conversion: delta(conversion.value, prev.value.conversion, true),
  }))

  // ── долги по давности ─────────────────────────────────────────────────
  /** с какого дня долг: заказ готов (цех закончил), иначе — когда сделку последний раз меняли */
  const debtSince = (d: Deal) => d.pr_finished_at ?? d.date_updated ?? d.date_created
  const debtAge = (d: Deal) => Math.max(0, Math.floor(days(debtSince(d), new Date())))
  const debt = computed(() => sum(crm.debtors, balance))
  const debtBuckets = computed(() => [
    { name: 'до недели', min: 0, max: 7 },
    { name: '1–4 недели', min: 7, max: 30 },
    { name: 'больше месяца', min: 30, max: Infinity },
  ].map((b) => {
    const deals = crm.debtors.filter(d => debtAge(d) >= b.min && debtAge(d) < b.max)
    return { ...b, deals, sum: sum(deals, balance) }
  }))
  const debtOld = computed(() => debtBuckets.value[2]!.sum)

  // ── прогноз ───────────────────────────────────────────────────────────
  // цех и отгрузка — заказ запущен, остаток почти наверняка придёт;
  // до цеха — сделка ещё может сорваться: умножаем на долю сделок, которые доходят до цеха (за всё время)
  const activeDeals = computed(() => crm.deals.filter(d => ACTIVE_STAGES.includes(d.stage) && balance(d) > 0))
  const lateDeals = computed(() => activeDeals.value.filter(d => LATE.includes(d.stage)))
  const earlyDeals = computed(() => activeDeals.value.filter(d => !LATE.includes(d.stage)))
  const winRate = computed(() => (conv(crm.deals) ?? 0) / 100)
  const forecast = computed(() => {
    const sure = sum(lateDeals.value, balance)
    const early = sum(earlyDeals.value, balance)
    const likely = Math.round(early * winRate.value)
    return { sure, early, likely, total: sure + likely }
  })

  // ── воронка ───────────────────────────────────────────────────────────
  const funnel = computed(() => STAGES.map((s) => {
    const deals = crm.deals.filter(d => d.stage === s.id)
    return { ...s, count: deals.length, sum: sum(deals, total) }
  }))
  const funnelMax = computed(() => Math.max(1, ...funnel.value.map(f => f.count)))
  const funnelActive = computed(() => sum(funnel.value.filter(f => f.id !== 'done'), f => f.sum))

  // ── менеджеры ─────────────────────────────────────────────────────────
  const managers = computed(() => [...crm.managers.map(u => u.id), null].map(id => ({
    id,
    name: id ? crm.staffName(id) : 'Без менеджера',
    active: crm.deals.filter(d => d.manager === id && ACTIVE_STAGES.includes(d.stage)).length,
    created: created.value.filter(d => d.manager === id).length,
    won: won.value.filter(d => d.manager === id).length,
    cash: sum(payments.value.filter(p => p.manager === id), p => n(p.amount)),
  })).filter(m => m.active || m.created || m.cash).sort((a, b) => b.cash - a.cash))

  // ── средний чек и скидки ──────────────────────────────────────────────
  /** сделки периода, которые состоялись и у которых есть позиции */
  const priced = computed(() => won.value.filter(d => total(d) > 0))
  const check = computed(() => {
    const rows = priced.value
    const discounted = rows.filter(d => n(d.discount) > 0)
    const given = sum(rows, d => subtotal(d) - total(d))
    return {
      count: rows.length,
      avg: rows.length ? Math.round(sum(rows, total) / rows.length) : 0,
      median: Math.round(median(rows.map(total)) ?? 0),
      discounted,
      given: Math.round(given),
      givenShare: sum(rows, subtotal) ? Math.round(given / sum(rows, subtotal) * 1000) / 10 : 0,
    }
  })

  // ── на какой стадии теряем и почему ───────────────────────────────────
  const lostStages = computed(() => [...group(lost.value, d => d.lost_from ?? 'unknown')]
    .map(([stage, deals]) => ({ stage, name: stage === 'unknown' ? 'Стадия не записана' : `После «${STAGE_NAME[stage as Stage]}»`, deals, sum: sum(deals, total) }))
    .sort((a, b) => b.deals.length - a.deals.length))
  const reasons = computed(() => [...group(lost.value, d => d.lost_reason || 'Без причины')].map(([name, deals]) => ({ name, deals })).sort((a, b) => b.deals.length - a.deals.length))
  const sources = computed(() => [...group(created.value, d => SOURCES[d.source])].map(([name, deals]) => ({ name, deals, won: deals.filter(d => WON.includes(d.stage)).length })).sort((a, b) => b.deals.length - a.deals.length))

  // ── сроки и цех ───────────────────────────────────────────────────────
  /** заказы, которые цех закончил за период */
  const produced = computed(() => crm.deals.filter(d => d.pr_finished_at && inRange(d.pr_finished_at)))
  const production = computed(() => {
    const rows = produced.value
    const withDeadline = rows.filter(d => d.deadline)
    const late = withDeadline.filter(d => dayOf(at(d.pr_finished_at!)) > d.deadline!)
    const durations = rows.filter(d => d.pr_started_at).map(d => days(d.pr_started_at!, d.pr_finished_at!))
    return {
      count: rows.length,
      withDeadline: withDeadline.length,
      late,
      onTime: withDeadline.length ? Math.round((withDeadline.length - late.length) / withDeadline.length * 100) : null,
      avgDays: durations.length ? sum(durations, x => x) / durations.length : null,
      /** сейчас в цеху и уже после срока */
      overdueNow: crm.deals.filter(d => d.stage === 'prod' && d.deadline && d.deadline < dayOf(new Date())),
    }
  })

  // ── нанесения ─────────────────────────────────────────────────────────
  const techniques = computed(() => {
    const items = created.value.filter(d => d.stage !== 'lost').flatMap(d => (d.items ?? []).map(i => ({ ...i, dealRef: d })))
    return [...group(items.filter(i => i.technique), i => i.technique!)]
      .map(([name, rows]) => ({
        name,
        units: sum(rows, i => n(i.quantity)),
        sum: Math.round(sum(rows, i => n(i.quantity) * n(i.technique_price))),
        deals: [...new Set(rows.map(i => i.dealRef))],
      }))
      .sort((a, b) => b.sum - a.sum || b.units - a.units)
  })

  // ── заявки → сделки → деньги ──────────────────────────────────────────
  /** заявка от поставщика — не клиент: в рекламу и скорость ответа не идёт */
  const supplierClients = computed(() => new Set(crm.suppliers.map(s => s.client).filter(Boolean)))
  const leadsIn = computed(() => crm.leads.filter(l => inRange(l.date_created) && !(l.client && !l.deal && supplierClients.value.has(l.client))))
  const channelOf = (l: Lead) => visitSource(l)?.channel ?? SOURCES[l.source]
  const channels = computed(() => [...group(leadsIn.value, channelOf)].map(([name, leads]) => {
    const deals = leads.map(l => (l.deal ? crm.dealById.get(l.deal) : undefined)).filter((d): d is Deal => Boolean(d))
    return {
      name,
      leads: leads.length,
      deals,
      won: deals.filter(d => WON.includes(d.stage)).length,
      paid: sum(deals, d => sum(d.payments ?? [], p => n(p.amount))),
    }
  }).sort((a, b) => b.paid - a.paid || b.leads - a.leads))

  // ── скорость ответа ───────────────────────────────────────────────────
  /** сколько прошло от заявки до сделки по ней (менеджер взял заявку в работу) */
  const response = computed(() => {
    const rows = leadsIn.value.filter(l => l.deal && crm.dealById.get(l.deal)).map((l) => {
      const d = crm.dealById.get(l.deal!)!
      return { lead: l, deal: d, minutes: Math.max(0, days(l.date_created, d.date_created) * 1440) }
    })
    const byManager = [...group(rows, r => r.deal.manager ?? '')].map(([id, rs]) => ({ id: id || null, name: id ? crm.staffName(id) : 'Без менеджера', median: median(rs.map(r => r.minutes)), count: rs.length })).sort((a, b) => (a.median ?? 0) - (b.median ?? 0))
    const waiting = crm.leads.filter(l => l.status === 'new')
    return { median: median(rows.map(r => r.minutes)), count: rows.length, byManager, waiting, oldestWait: waiting.length ? Math.max(...waiting.map(l => days(l.date_created, new Date()) * 1440)) : 0 }
  })

  // ── дисциплина менеджеров ─────────────────────────────────────────────
  const discipline = computed(() => {
    const now = new Date()
    const stale = crm.deals.filter(d => ACTIVE_STAGES.includes(d.stage) && days(d.date_updated ?? d.date_created, now) >= STALE_DAYS)
    const overdueTasks = crm.tasks.filter(t => !t.done_at && new Date(t.due_at) < now)
    const lateDeals = crm.deals.filter(d => ACTIVE_STAGES.includes(d.stage) && d.deadline && d.deadline < dayOf(now))
    const ids = [...new Set([...crm.managers.map(u => u.id), ...stale.map(d => d.manager), ...lateDeals.map(d => d.manager)])]
    return ids.map((id) => {
      const taskDeals = [...new Set(overdueTasks.filter(t => t.assignee === id).map(t => crm.dealById.get(t.deal)).filter((d): d is Deal => Boolean(d)))]
      return {
        id,
        name: id ? crm.staffName(id) : 'Без менеджера',
        stale: stale.filter(d => d.manager === id),
        tasks: overdueTasks.filter(t => t.assignee === id).length,
        taskDeals,
        late: lateDeals.filter(d => d.manager === id),
      }
    }).filter(m => m.stale.length || m.tasks || m.late.length).sort((a, b) => (b.stale.length + b.tasks + b.late.length) - (a.stale.length + a.tasks + a.late.length))
  })

  // ── спящие клиенты ────────────────────────────────────────────────────
  const sleeping = computed(() => {
    const now = new Date()
    const month = now.getMonth()
    return [...group(crm.deals.filter(d => d.client && WON.includes(d.stage)), d => String(d.client))]
      .map(([id, deals]) => {
        const last = deals.reduce((a, d) => (d.date_created > a.date_created ? d : a))
        const active = crm.deals.some(d => d.client === Number(id) && ACTIVE_STAGES.includes(d.stage))
        return {
          client: Number(id),
          name: crm.clientName(Number(id)),
          last,
          idle: Math.floor(days(last.date_created, now)),
          spent: sum(deals, total),
          deals,
          // заказывали в этом же месяце в прошлые годы — сезонный клиент (Новый год, Наурыз)
          seasonal: deals.some(d => at(d.date_created).getMonth() === month && at(d.date_created).getFullYear() < now.getFullYear()),
          active,
        }
      })
      .filter(c => !c.active && c.idle >= SLEEP_DAYS)
      .sort((a, b) => Number(b.seasonal) - Number(a.seasonal) || b.spent - a.spent)
  })

  // ── маржа ─────────────────────────────────────────────────────────────
  /** поле «себестоимость» есть в базе (поставлено расширение crm-stats) */
  const hasCostField = computed(() => crm.deals.some(d => (d.items ?? []).some(i => 'cost' in i)))
  /** прибыль за отрезок по сделкам, где себестоимость есть у всех позиций; null — таких сделок нет */
  function profitIn(r: Range) {
    const rows = createdIn(r).filter(d => WON.includes(d.stage) && total(d) > 0 && dealCost(d) !== null)
    return rows.length ? sum(rows, d => total(d) - dealCost(d)!) : null
  }
  const margin = computed(() => {
    const rows = won.value.filter(d => total(d) > 0)
    const withCost = rows.filter(d => dealCost(d) !== null)
    const revenue = sum(withCost, total)
    const cost = sum(withCost, d => dealCost(d)!)
    const losses = lossItems(rows)
    // отрицательную или нулевую базу в процентах не сравнить — тогда без стрелки
    const before = profitIn(prevRange.value)
    const deals = withCost.map(d => ({ deal: d, profit: total(d) - dealCost(d)!, pct: Math.round((total(d) - dealCost(d)!) / total(d) * 100) })).sort((a, b) => a.pct - b.pct)
    return {
      revenue,
      cost,
      profit: revenue - cost,
      pct: revenue ? Math.round((revenue - cost) / revenue * 100) : null,
      delta: withCost.length && before !== null && before > 0 ? delta(revenue - cost, before) : null,
      /** просадка: сколько потеряли на позициях, проданных дешевле себестоимости (в прибыли это уже учтено) */
      losses,
      loss: sum(losses, l => l.loss),
      deals,
      missing: rows.filter(d => dealCost(d) === null),
      products: productMargins(rows),
      // по менеджерам — только сделки, где себестоимость есть у всех позиций (как и общая маржа)
      managers: [...group(withCost, d => d.manager ?? '')].map(([id, ds]) => {
        const r = sum(ds, total)
        const c = sum(ds, d => dealCost(d)!)
        return { id: id || null, deals: ds, revenue: r, profit: r - c, pct: r ? Math.round((r - c) / r * 100) : 0 }
      }).sort((a, b) => b.profit - a.profit),
    }
  })

  /** Позиции, проданные дешевле себестоимости (с учётом скидки сделки), — от самой большой потери. */
  function lossItems(rows: Deal[]) {
    return rows.flatMap(d => (d.items ?? [])
      .filter(i => i.cost !== undefined && i.cost !== null && i.cost !== '')
      .map(i => ({ deal: d, name: i.name.trim() || 'Без названия', qty: n(i.quantity), loss: n(i.quantity) * n(i.cost) - itemSum(i) * (1 - n(d.discount) / 100) })))
      .filter(l => l.loss >= 1)
      .sort((a, b) => b.loss - a.loss)
  }

  /**
   * Прибыль по товарам: позиции с себестоимостью из состоявшихся сделок. Товар со склада — один, как бы его
   * ни назвали в сделке; без склада — по названию. Выручка позиции — с учётом скидки сделки.
   */
  function productMargins(rows: Deal[]) {
    const byKey = new Map<string, { name: string, qty: number, revenue: number, cost: number, deals: Deal[] }>()
    for (const d of rows) {
      for (const i of d.items ?? []) {
        if (i.cost === undefined || i.cost === null || i.cost === '' || !n(i.quantity))
          continue
        const key = i.variant ? `v${i.variant}` : `n${i.name.trim().toLowerCase()}`
        const p = byKey.get(key) ?? { name: i.name.trim() || 'Без названия', qty: 0, revenue: 0, cost: 0, deals: [] }
        p.qty += n(i.quantity)
        p.revenue += itemSum(i) * (1 - n(d.discount) / 100)
        p.cost += n(i.quantity) * n(i.cost)
        if (!p.deals.includes(d))
          p.deals.push(d)
        byKey.set(key, p)
      }
    }
    return [...byKey.values()]
      .map(p => ({ ...p, profit: p.revenue - p.cost, pct: p.revenue ? Math.round((p.revenue - p.cost) / p.revenue * 100) : 0 }))
      .sort((a, b) => b.profit - a.profit)
  }

  // ── по неделям ────────────────────────────────────────────────────────
  /** последние 12 недель (с понедельника): пришло денег и новых сделок */
  const weeks = computed(() => {
    const now = new Date()
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
    return Array.from({ length: 12 }, (_, k) => {
      const start = new Date(monday.getTime() - (11 - k) * 7 * DAY)
      const r: Range = [start, new Date(start.getTime() + 7 * DAY - 1000)]
      const ps = paymentsIn(r)
      return { start, range: r, cash: sum(ps, p => n(p.amount)), payments: ps, created: createdIn(r) }
    })
  })
  const weeksMax = computed(() => Math.max(1, ...weeks.value.map(w => w.cash)))

  return {
    period,
    from,
    to,
    range,
    prevName,
    prevHint,
    payments,
    cash,
    cashGoods,
    cashPrint,
    cashUnknown,
    created,
    won,
    lost,
    undecided,
    conversion,
    conversion90,
    prev,
    deltas,
    debt,
    debtOld,
    debtBuckets,
    debtAge,
    forecast,
    lateDeals,
    earlyDeals,
    winRate,
    funnel,
    funnelMax,
    funnelActive,
    managers,
    check,
    priced,
    lostStages,
    reasons,
    sources,
    production,
    produced,
    techniques,
    channels,
    response,
    discipline,
    sleeping,
    hasCostField,
    margin,
    weeks,
    weeksMax,
  }
}

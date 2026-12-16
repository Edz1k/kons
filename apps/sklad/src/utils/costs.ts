import type { Cell } from './sheet'
import type { Variant } from '~/types/warehouse'
import { costOf, parseMoney } from './format'

export interface CostChange { variant: Variant, from: number | null, to: number }
export interface CostPlan {
  /** что запишем */
  changes: CostChange[]
  /** в файле то же, что на складе */
  same: number
  /** в файле пусто — не трогаем */
  blank: number
  /** не число, минус, один штрихкод с разными цифрами */
  errors: string[]
  /** штрихкоды, которых на складе нет */
  unknown: string[]
}

const key = (c: Cell | undefined) => String(c ?? '').trim()
const isBarcode = (c: Cell) => /^штрих-?\s?код/i.test(key(c))
// «Себестоимость 1 шт, ₸» и «Себестоимость, ₸», но не «Остаток по себестоимости»
const isCost = (c: Cell) => /^себестоимость/i.test(key(c))

/** Сравнивает таблицу со складом. Товар узнаём только по штрихкоду: он один на позицию, а артикулы повторяются. */
export function planCosts(sheets: Cell[][][], variants: Variant[]): CostPlan {
  for (const rows of sheets) {
    const head = rows.findIndex(r => r.some(isBarcode) && r.some(isCost))
    if (head < 0)
      continue
    const codeCol = rows[head]!.findIndex(isBarcode)
    const costCol = rows[head]!.findIndex(isCost)
    const byCode = new Map(variants.map(v => [v.barcode.toUpperCase(), v]))
    const plan: CostPlan = { changes: [], same: 0, blank: 0, errors: [], unknown: [] }
    const seen = new Map<string, number>()
    for (const row of rows.slice(head + 1)) {
      const code = key(row[codeCol]).toUpperCase()
      if (!code)
        continue
      const raw = row[costCol] ?? null
      const cost = parseMoney(raw)
      if (cost === null) {
        plan.blank++
        continue
      }
      const variant = byCode.get(code)
      if (!variant) {
        plan.unknown.push(code)
        continue
      }
      if (Number.isNaN(cost)) {
        plan.errors.push(`${code}: «${key(raw)}» — не число от 0`)
        continue
      }
      if (seen.has(code)) {
        if (seen.get(code) !== cost) {
          plan.errors.push(`${code}: в файле дважды, с разной себестоимостью`)
          plan.changes = plan.changes.filter(c => c.variant !== variant)
        }
        continue
      }
      seen.set(code, cost)
      const from = costOf(variant)
      if (from === cost)
        plan.same++
      else
        plan.changes.push({ variant, from, to: cost })
    }
    return plan
  }
  throw new Error('В файле нет таблицы с колонками «Штрихкод» и «Себестоимость»')
}

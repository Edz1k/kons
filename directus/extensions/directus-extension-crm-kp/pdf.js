/**
 * Коммерческое предложение в PDF (A4) в стиле каталога Brillex: каждая позиция — своя страница-карточка.
 *
 *   страница позиции: крупное название и описание, большое фото, «Характеристики»,
 *                     тёмный блок «Брендирование», внизу плашка «Стоимость · Тираж · Сумма · Срок»
 *   последняя страница (если позиций несколько или есть скидка): все позиции, сумма, скидка, итого
 *   внизу каждой страницы — контакты компании и менеджер
 *
 * Только вёрстка: данные готовит index.js.
 */
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'

const here = p => fileURLToPath(new URL(p, import.meta.url))
const FONT = here('./fonts/Inter-Regular.ttf')
const BOLD = here('./fonts/Inter-Bold.ttf')
const LOGO = here('./logo.png')

export const COMPANY = {
  name: 'Brillex',
  phone: '+7 778 277 8844',
  email: 'zakaz@brillex.kz',
  site: 'brillex.kz',
  address: 'Алматы, Акселеу Сейдимбека 200',
}

const NAVY = '#14234b'
const INK = '#16181d'
const MUTED = '#5f6675'
const LINE = '#dfe3ea'
const BG = '#eef1f6'
const RED = '#e5372b'
const BLUE = '#2f6fed'
const GREEN = '#5fd068'

const n = v => Number(v) || 0
const nb = s => s.replace(/\u00A0|\u202F/g, ' ')
export const money = v => nb(`${Math.round(n(v)).toLocaleString('ru-RU')} ₸`)
const qty = v => nb(n(v).toLocaleString('ru-RU'))
const date = d => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })

/**
 * @param {object} kp
 * @param {{ number: number, discount?: number, date: Date, deadline?: Date|null }} kp.deal
 * @param {{ company?: string|null, contact?: string|null, phone?: string|null }} kp.client
 * @param {Array<{ title: string, subtitle?: string|null, description?: string|null, color?: string|null, sku?: string|null, quantity: number, price: number, technique?: string|null, techniquePrice: number, photo?: Buffer|null }>} kp.items
 * @param {{ name: string, email?: string|null } | null} kp.manager
 * @returns {Promise<Buffer>} готовый PDF
 */
export function buildKp({ deal, client, items, manager }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, autoFirstPage: false, font: FONT, info: { Title: `КП №${deal.number} — ${COMPANY.name}`, Author: COMPANY.name } })
    const chunks = []
    doc.on('data', c => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
    doc.registerFont('r', FONT)
    doc.registerFont('b', BOLD)

    const PW = 595.28
    const PH = 841.89
    const M = 26 // поля до карточки
    const CX = M
    const CW = PW - M * 2
    const CARD_BOTTOM = PH - 58

    const forWhom = [client?.company, client?.contact && client.contact !== client.company ? client.contact : null].filter(Boolean).join(' · ')

    /** Новая страница: светлая карточка, логотип, номер КП; внизу — контакты. */
    function page() {
      doc.addPage({ size: 'A4', margin: 0 })
      doc.roundedRect(CX, M, CW, CARD_BOTTOM - M, 14).fillColor(BG).fill()
      doc.image(LOGO, CX + CW - 22 - 92, M + 18, { width: 92 })
      doc.font('r').fontSize(7.5).fillColor(MUTED).text(`КП №${deal.number} от ${date(deal.date)}${forWhom ? ` · для: ${forWhom}` : ''}`, CX + 22, M + 22, { width: CW - 150, lineBreak: false, ellipsis: true })
      const fy = CARD_BOTTOM + 14
      doc.font('b').fontSize(8.5).fillColor(INK).text(`${COMPANY.name}`, CX, fy, { continued: true }).font('r').fillColor(MUTED).text(`   ${COMPANY.phone}   ·   ${COMPANY.email}   ·   ${COMPANY.site}   ·   ${COMPANY.address}`)
      if (manager?.name)
        doc.font('r').fontSize(8.5).fillColor(MUTED).text('Ваш менеджер: ', CX, fy + 13, { continued: true }).font('b').fillColor(INK).text(manager.name)
    }

    function check(x, y, color = GREEN) {
      doc.save().lineWidth(1.8).strokeColor(color).lineCap('round').lineJoin('round').moveTo(x, y + 4.5).lineTo(x + 3.2, y + 7.6).lineTo(x + 9, y + 1).stroke().restore()
    }

    function card(x, y, w, h, fill, radius = 12) {
      doc.save().roundedRect(x, y, w, h, radius).fillColor(fill).fill().restore()
    }

    // ── страница позиции ──
    function itemPage(item) {
      page()
      const L = CX + 24
      const leftW = 238
      let y = M + 58

      // заголовок, подзаголовок, синяя черта, описание
      const title = String(item.title || 'Товар').toUpperCase()
      let size = 30
      doc.font('b')
      while (size > 18 && doc.fontSize(size).heightOfString(title, { width: leftW, lineGap: -2 }) > size * 3.3)
        size -= 2
      doc.fontSize(size).fillColor(NAVY).text(title, L, y, { width: leftW, lineGap: -2 })
      y = doc.y + 4
      if (item.subtitle) {
        doc.font('r').fontSize(12).fillColor(INK).text(item.subtitle, L, y, { width: leftW })
        y = doc.y + 10
      }
      doc.roundedRect(L, y, 34, 3.5, 1.75).fillColor(BLUE).fill()
      y += 14
      if (item.description) {
        doc.font('r').fontSize(10).fillColor(INK).text(item.description, L, y, { width: leftW, height: 150, ellipsis: true, lineGap: 1.5 })
        y = doc.y + 10
      }

      // фото справа
      const px = L + leftW + 14
      const pw = CX + CW - 22 - px
      const py = M + 56
      const ph = 360
      if (item.photo) {
        try {
          doc.image(item.photo, px, py, { fit: [pw, ph], align: 'center', valign: 'center' })
        }
        catch {
          item.photo = null
        }
      }
      if (!item.photo) {
        card(px + 20, py + 20, pw - 40, ph - 40, '#e3e7ee', 16)
        doc.font('r').fontSize(9).fillColor(MUTED).text('Фото уточняется', px, py + ph / 2 - 6, { width: pw, align: 'center' })
      }

      // характеристики и брендирование
      const by = Math.max(y, py + ph) + 18
      const gap = 12
      const halfW = (CW - 48 - gap) / 2
      const rows = [
        ['Товар', item.title],
        item.color ? ['Цвет', item.color] : null,
        item.sku ? ['Артикул', item.sku] : null,
        ['Тираж', `${qty(item.quantity)} шт.`],
        ['Нанесение', item.technique || 'без нанесения'],
      ].filter(Boolean)
      const rowH = 21
      const boxH = Math.max(46 + rows.length * rowH, 150)

      card(L, by, halfW, boxH, '#ffffff')
      doc.font('b').fontSize(15).fillColor(NAVY).text('Характеристики', L + 16, by + 14)
      let ry = by + 42
      for (const [k, v] of rows) {
        doc.font('r').fontSize(9.5).fillColor(MUTED).text(k, L + 16, ry + 5, { width: 90 })
        doc.font('r').fontSize(9.5).fillColor(INK).text(String(v), L + 110, ry + 5, { width: halfW - 126, height: rowH - 4, ellipsis: true })
        ry += rowH
        doc.moveTo(L + 16, ry).lineTo(L + halfW - 16, ry).lineWidth(0.6).strokeColor(LINE).stroke()
      }

      const nx = L + halfW + gap
      card(nx, by, halfW, boxH, NAVY)
      const brand = item.technique ? `Брендирование — ${item.technique.toLowerCase()}` : 'Ваш заказ'
      doc.font('b').fontSize(14).fillColor('#ffffff').text(brand, nx + 16, by + 14, { width: halfW - 32 })
      const points = [
        item.technique ? `Нанесение: ${item.technique}` : 'Товар без нанесения',
        n(item.techniquePrice) ? `Нанесение — ${money(item.techniquePrice)} за шт.` : null,
        `Тираж — ${qty(item.quantity)} шт.`,
        'Макет согласуем до запуска в работу',
      ].filter(Boolean)
      let cy = Math.max(doc.y + 10, by + 46)
      for (const p of points) {
        check(nx + 16, cy + 2)
        doc.font('r').fontSize(10).fillColor('#ffffff').text(p, nx + 34, cy, { width: halfW - 50 })
        cy = doc.y + 7
      }

      // плашка «Стоимость» — прижата к низу карточки
      const sh = 64
      const sy = Math.max(by + boxH + 16, CARD_BOTTOM - 24 - sh)
      const BW = CW - 48
      card(L, sy, BW, sh, '#ffffff', 14)
      const unit = n(item.price) + n(item.techniquePrice)
      const cols = [[L + 16, 100], [L + 124, 158], [L + 290, 100], [L + 398, BW - 398 - 12]]
      const sep = x => doc.moveTo(x, sy + 14).lineTo(x, sy + sh - 14).lineWidth(0.8).strokeColor('#c9ced8').stroke()
      doc.font('b').fontSize(14).fillColor(INK).text('Стоимость', cols[0][0], sy + 24, { width: cols[0][1] })
      sep(cols[1][0] - 6)
      doc.font('b').fontSize(9.5).fillColor(INK).text(`Тираж ${qty(item.quantity)} шт.`, cols[1][0], sy + 13, { width: cols[1][1], align: 'center' })
      // цена красным и «/ шт.» чёрным в одну строку по центру
      const priceText = money(unit)
      const pw1 = doc.font('b').fontSize(19).widthOfString(priceText)
      const pw2 = doc.font('b').fontSize(11).widthOfString(' / шт.')
      const px0 = cols[1][0] + (cols[1][1] - pw1 - pw2) / 2
      doc.font('b').fontSize(19).fillColor(RED).text(priceText, px0, sy + 28, { lineBreak: false })
      doc.font('b').fontSize(11).fillColor(INK).text(' / шт.', px0 + pw1, sy + 34.5, { lineBreak: false })
      sep(cols[2][0] - 6)
      doc.font('b').fontSize(9.5).fillColor(INK).text('Сумма', cols[2][0], sy + 13, { width: cols[2][1], align: 'center' })
      doc.font('b').fontSize(15).fillColor(RED).text(money(n(item.quantity) * unit), cols[2][0], sy + 30, { width: cols[2][1], align: 'center', lineBreak: false })
      sep(cols[3][0] - 6)
      doc.font('r').fontSize(9.5).fillColor(INK).text('Срок поставки', cols[3][0], sy + 13, { width: cols[3][1], align: 'center' })
      const due = deal.deadline ? `до ${deal.deadline.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}` : 'уточнит менеджер'
      doc.font('b').fontSize(11).fillColor(INK).text(due, cols[3][0], sy + 31, { width: cols[3][1], align: 'center', lineBreak: false })
    }

    // ── итоговая страница ──
    function summaryPage() {
      page()
      const L = CX + 24
      const R = CX + CW - 24
      const W = R - L
      let y = M + 60
      doc.font('b').fontSize(26).fillColor(NAVY).text('ИТОГО ПО ПРЕДЛОЖЕНИЮ', L, y, { width: W })
      y = doc.y + 6
      doc.roundedRect(L, y, 34, 3.5, 1.75).fillColor(BLUE).fill()
      y += 20

      card(L, y, W, 30 + items.length * 30, '#ffffff')
      const col = { name: L + 16, qty: R - 250, unit: R - 170, sum: R - 86 }
      doc.font('b').fontSize(8).fillColor(MUTED)
      doc.text('ПОЗИЦИЯ', col.name, y + 12).text('ТИРАЖ', col.qty, y + 12, { width: 70, align: 'right' }).text('ЦЕНА / ШТ.', col.unit, y + 12, { width: 74, align: 'right' }).text('СУММА', col.sum, y + 12, { width: 70, align: 'right' })
      let ry = y + 30
      for (const it of items) {
        const unit = n(it.price) + n(it.techniquePrice)
        doc.moveTo(L + 16, ry).lineTo(R - 16, ry).lineWidth(0.6).strokeColor(LINE).stroke()
        doc.font('b').fontSize(10).fillColor(INK).text([it.title, it.color].filter(Boolean).join(', '), col.name, ry + 9, { width: col.qty - col.name - 10, height: 14, ellipsis: true })
        doc.font('r').fontSize(10).fillColor(INK).text(`${qty(it.quantity)} шт.`, col.qty, ry + 9, { width: 70, align: 'right' }).text(money(unit), col.unit, ry + 9, { width: 74, align: 'right' })
        doc.font('b').text(money(n(it.quantity) * unit), col.sum, ry + 9, { width: 70, align: 'right' })
        ry += 30
      }

      const subtotal = items.reduce((a, i) => a + n(i.quantity) * (n(i.price) + n(i.techniquePrice)), 0)
      const discount = n(deal.discount)
      const total = Math.round(subtotal * (1 - discount / 100))
      const bh = discount ? 92 : 70
      const by = ry + 20
      card(R - 250, by, 250, bh, NAVY)
      let ly = by + 16
      doc.font('r').fontSize(10).fillColor('#c8cfe0')
      doc.text('Сумма', R - 234, ly).text(money(subtotal), R - 234, ly, { width: 218, align: 'right' })
      if (discount) {
        ly += 20
        doc.text(`Скидка ${discount}%`, R - 234, ly).text(`−${money(subtotal - total)}`, R - 234, ly, { width: 218, align: 'right' })
      }
      ly += 24
      doc.font('b').fontSize(17).fillColor('#ffffff').text('Итого', R - 234, ly).text(money(total), R - 234, ly, { width: 218, align: 'right' })
      doc.font('r').fontSize(9).fillColor(MUTED).text('Цены указаны в тенге.', L, by + bh + 18, { width: W })
    }

    for (const item of items)
      itemPage(item)
    if (items.length > 1 || n(deal.discount))
      summaryPage()
    doc.end()
  })
}

/**
 * Читает первую подходящую таблицу из файла Excel (.xlsx) или CSV — прямо в браузере, файл никуда не уходит.
 * Нужны только значения ячеек: у формул берём посчитанный результат, который Excel сохраняет рядом с формулой.
 */

const MAX_FILE = 10 * 1024 * 1024
const MAX_XML = 60 * 1024 * 1024

export type Cell = string | number | null

const xml = (text: string) => new DOMParser().parseFromString(text, 'application/xml')
/** теги без оглядки на префикс пространства имён: Excel, Numbers и Google пишут их по-разному */
const tags = (root: Document | Element, name: string) => [...root.getElementsByTagNameNS('*', name)]

/** «BC12» → 54 (номер колонки с нуля) */
function columnOf(ref: string) {
  let n = 0
  for (const ch of ref.replace(/[^A-Z]/gi, '').toUpperCase())
    n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

/** Текст строки: куски <t>, но без фонетических подсказок <rPh> */
const richText = (el: Element) => tags(el, 't').filter(t => t.parentElement?.localName !== 'rPh').map(t => t.textContent ?? '').join('')

/**
 * Достаёт из zip нужные файлы текстом. Распаковывает сам браузер (DecompressionStream), поэтому библиотека не нужна.
 * Список файлов берём из оглавления в конце архива: в заголовках перед файлами размеры бывают не проставлены.
 */
async function unzipText(bytes: Uint8Array, wanted: (name: string) => boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054B50)
    end--
  if (end < 0)
    throw new Error('нет оглавления zip')
  const out = new Map<string, string>()
  let at = view.getUint32(end + 16, true)
  for (let k = view.getUint16(end + 10, true); k > 0; k--) {
    if (view.getUint32(at, true) !== 0x02014B50)
      throw new Error('повреждено оглавление zip')
    const method = view.getUint16(at + 10, true)
    const packed = view.getUint32(at + 20, true)
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const local = view.getUint32(at + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
    if (!wanted(name))
      continue
    if (size > MAX_XML || (method !== 0 && method !== 8))
      throw new Error('слишком большой лист или незнакомое сжатие')
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = new Blob([bytes.slice(start, start + packed)])
    out.set(name, await (method === 8 ? new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))) : data).text())
  }
  return out
}

async function readXlsx(bytes: Uint8Array): Promise<Cell[][][]> {
  const files = await unzipText(bytes, name => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(name))
  const shared = tags(xml(files.get('xl/sharedStrings.xml') ?? '<sst/>'), 'si').map(richText)
  const sheets = [...files.keys()].filter(n => n.startsWith('xl/worksheets/')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
  return sheets.map(name => tags(xml(files.get(name)!), 'row').map((row) => {
    const out: Cell[] = []
    for (const c of tags(row, 'c')) {
      const type = c.getAttribute('t')
      const raw = tags(c, 'v')[0]?.textContent ?? null
      const index = c.getAttribute('r') ? columnOf(c.getAttribute('r')!) : out.length
      let value: Cell = raw
      if (type === 's')
        value = raw === null ? null : shared[Number(raw)] ?? null
      else if (type === 'inlineStr')
        value = richText(c)
      else if (type === 'e')
        value = null
      else if (raw !== null && type !== 'str' && type !== 'b' && type !== 'd')
        value = Number(raw)
      out[index] = value
    }
    return Array.from(out, v => v ?? null)
  }))
}

/** CSV нашей выгрузки и «Сохранить как CSV» из Excel: разделитель ; или , или табуляция, кавычки удвоены. */
function readCsv(bytes: Uint8Array): Cell[][] {
  // метку BOM в начале файла TextDecoder убирает сам
  let text = new TextDecoder('utf-8').decode(bytes)
  // Excel на Windows сохраняет CSV в windows-1251 — в utf-8 такая кириллица не читается
  if (text.includes('�'))
    text = new TextDecoder('windows-1251').decode(bytes)
  const head = text.slice(0, text.indexOf('\n') + 1 || undefined)
  const sep = [';', '\t', ','].sort((a, b) => head.split(b).length - head.split(a).length)[0]!
  const rows: Cell[][] = [[]]
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch !== '"')
        cell += ch
      else if (text[i + 1] === '"')
        cell += text[++i]
      else
        quoted = false
    }
    else if (ch === '"') {
      quoted = true
    }
    else if (ch === sep || ch === '\n') {
      rows.at(-1)!.push(cell.replace(/\r$/, ''))
      cell = ''
      if (ch === '\n')
        rows.push([])
    }
    else {
      cell += ch
    }
  }
  rows.at(-1)!.push(cell)
  return rows
}

/** Все листы файла: строки → ячейки. Ошибки — понятным текстом, их показываем как есть. */
export async function readSheets(file: File): Promise<Cell[][][]> {
  if (file.size > MAX_FILE)
    throw new Error('Файл больше 10 МБ — это точно таблица себестоимости?')
  const bytes = new Uint8Array(await file.arrayBuffer())
  // .xlsx — это zip, он начинается с «PK»; старый .xls — с D0 CF
  if (bytes[0] === 0x50 && bytes[1] === 0x4B) {
    if (typeof DecompressionStream === 'undefined')
      throw new Error('Браузер устарел и не читает .xlsx. Обновите его или сохраните таблицу как CSV')
    try {
      return await readXlsx(bytes)
    }
    catch {
      throw new Error('Не получилось прочитать файл. Откройте его в Excel и сохраните заново как .xlsx')
    }
  }
  if (bytes[0] === 0xD0 && bytes[1] === 0xCF)
    throw new Error('Это старый формат .xls (или файл с паролем). Сохраните как .xlsx без пароля')
  if (!/\.(?:csv|txt)$/i.test(file.name))
    throw new Error('Нужен файл Excel (.xlsx) или CSV')
  return [readCsv(bytes)]
}

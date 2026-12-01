/** Мелочи для почты: адреса, message-id, темы, текст ↔ HTML. */

/** Message-ID без угловых скобок, в нижнем регистре — для сравнения. */
export const normId = s => String(s ?? '').trim().replace(/^<|>$/g, '').toLowerCase()

/**
 * Все message-id из In-Reply-To и References — как есть, без скобок (регистр важен для заголовков ответа;
 * сравниваем через normId).
 */
export function relatedIds(inReplyTo, references) {
  const raw = [inReplyTo, ...(Array.isArray(references) ? references : [references])].filter(Boolean).join(' ')
  const found = raw.match(/<[^<>\s]+>/g) ?? raw.split(/\s+/)
  return [...new Set(found.map(s => s.trim().replace(/^<|>$/g, '')).filter(Boolean))]
}

export const lowerEmail = s => String(s ?? '').trim().toLowerCase()

/** Похоже на email: одна @, в домене есть точка, без пробелов и скобок. */
export function isEmail(s) {
  const at = s.indexOf('@')
  return at > 0 && !s.includes('@', at + 1) && /\.[^.]+$/.test(s.slice(at + 2)) && !/[\s<>(),;:"]/.test(s)
}

/** Адреса из mailparser ({ value: [{ name, address }] } или массив таких) → [{ name, address }]. */
export function addressList(obj) {
  const groups = Array.isArray(obj) ? obj : obj ? [obj] : []
  const out = []
  for (const g of groups) {
    for (const a of g.value ?? []) {
      if (a.address)
        out.push({ name: a.name || null, address: lowerEmail(a.address) })
      for (const m of a.group ?? []) {
        if (m.address)
          out.push({ name: m.name || null, address: lowerEmail(m.address) })
      }
    }
  }
  return out
}

/** «Re: Fwd: Отв: тема» → «тема». */
export function cleanSubject(s) {
  return String(s ?? '').replace(/^\s*(?:(?:re|fwd?|aw|wg|отв|ответ|пересл|переслано)(?:\[\d+\])?\s*:\s*)+/i, '').trim()
}

/** Превью письма: без цитаты прошлого письма и лишних пробелов. */
export function snippetOf(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const own = []
  for (const line of lines) {
    // дальше — цитата прошлого письма
    if (/^\s*>/.test(line) || /^-{2,}\s*(?:original|исходное|пересылаемое)/i.test(line) || /^\s*\S.*(?:пишет|wrote):\s*$/i.test(line))
      break
    own.push(line)
  }
  const s = (own.join(' ').trim() ? own.join(' ') : lines.join(' ')).replace(/\s+/g, ' ').trim()
  return s.slice(0, 200)
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Текст из поля ответа → простой HTML: абзацы, переносы, кликабельные ссылки. */
export function textToHtml(text) {
  return String(text ?? '')
    .trim()
    .split(/\n{2,}/)
    .map(p => `<p style="margin:0 0 12px">${escapeHtml(p)
      .replace(/https?:\/\/[^\s<]+/g, url => `<a href="${url}">${url}</a>`)
      .replace(/\n/g, '<br>')}</p>`)
    .join('')
}

const DATE = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' })
export const formatDate = d => DATE.format(new Date(d))

/** Части письма, которые не тело: вложения и картинки по cid. Номера частей — для скачивания с сервера. */
export function attachmentsOf(node, out = []) {
  if (!node)
    return out
  if (node.childNodes?.length) {
    for (const child of node.childNodes)
      attachmentsOf(child, out)
    return out
  }
  const type = String(node.type ?? '').toLowerCase()
  const filename = node.dispositionParameters?.filename ?? node.parameters?.name ?? null
  const disposition = String(node.disposition ?? '').toLowerCase()
  const isBody = (type === 'text/plain' || type === 'text/html') && disposition !== 'attachment' && !filename
  if (isBody || type.startsWith('multipart/'))
    return out
  out.push({
    part: node.part ?? '1',
    filename: filename ?? (type === 'message/rfc822' ? 'письмо.eml' : type.startsWith('image/') ? 'картинка' : 'файл'),
    type,
    size: node.size ?? 0,
    cid: node.id ? normId(node.id) : null,
    inline: disposition === 'inline' || (!disposition && Boolean(node.id)),
  })
  return out
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export function chunks(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size)
    out.push(list.slice(i, i + size))
  return out
}

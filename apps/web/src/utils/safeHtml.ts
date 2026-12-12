/**
 * Описания товаров выводятся через v-html, а партнёрские приходят из чужого фида. Чтобы подменённый фид
 * не смог запустить на сайте свой код, оставляем только простую разметку текста, а теги собираем заново
 * без атрибутов (никаких onclick, style, src). Ссылки — только http(s) и mailto.
 * Работает и при сборке страниц (vite-ssg, без DOM), и в браузере.
 */
const ALLOWED = new Set([
  'p',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'span',
  'div',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'a',
  'hr',
  'sup',
  'sub',
])
const VOID = new Set(['br', 'hr'])
/** Вырезаем вместе с содержимым. */
const DROP_WITH_CONTENT = /<(script|style|iframe|frame|frameset|object|embed|template|noscript|noembed|svg|math|textarea|select|form|title|xmp|plaintext)\b[\s\S]*?(?:<\/\1\s*>|$)/gi

const escapeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function decodeEntities(v: string) {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;|&newline;/gi, '')
    .replace(/&amp;/gi, '&')
}

function safeHref(attrs: string) {
  const m = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i)
  const raw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
  // без пробелов и управляющих символов: «java\tscript:» не должно пройти
  const url = [...decodeEntities(raw)].filter(ch => ch.charCodeAt(0) > 0x20 && (ch.charCodeAt(0) < 0x7F || ch.charCodeAt(0) > 0x9F)).join('')
  return /^(?:https?:\/\/|mailto:)/i.test(url) ? url : ''
}

export function sanitizeHtml(html: string | null | undefined): string {
  if (!html)
    return ''
  // собранные заново теги прячем за метками, пока экранируем остальные «<»
  const kept: string[] = []
  const keep = (t: string) => `\uE000${kept.push(t) - 1}\uE001`
  return html
    .replace(/[\uE000\uE001]/g, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(DROP_WITH_CONTENT, '')
    .replace(/<\/?([a-z][\w-]*)\b([^>]*)>/gi, (tag, name: string, attrs: string) => keep(rebuild(tag, name, attrs)))
    // остатки вроде «<img src=x onerror=…» без закрывающей «>» — показываем как текст
    .replace(/<(?=[a-z/!?])/gi, '&lt;')
    .replace(/\uE000(\d+)\uE001/g, (_, i: string) => kept[Number(i)] ?? '')
}

function rebuild(tag: string, name: string, attrs: string) {
  const t = name.toLowerCase()
  if (!ALLOWED.has(t))
    return ''
  if (tag.startsWith('</'))
    return VOID.has(t) ? '' : `</${t}>`
  if (t === 'a') {
    const href = safeHref(attrs)
    return href ? `<a href="${escapeAttr(href)}" target="_blank" rel="nofollow noopener noreferrer">` : '<a>'
  }
  return `<${t}>`
}

import type { Component } from 'vue'
import type { MailFolder, MailThread } from '~/types/crm'
import { Inbox, Send, ShieldAlert, Trash2 } from '@lucide/vue'
import { API_BASE } from '~/api/directus'

/** Почта CRM: папки, подписи, даты и безопасный показ HTML-писем. */

export const MAIL_FOLDERS: { id: MailFolder, name: string, icon: Component }[] = [
  { id: 'inbox', name: 'Входящие', icon: Inbox },
  { id: 'sent', name: 'Отправленные', icon: Send },
  { id: 'spam', name: 'Спам', icon: ShieldAlert },
  { id: 'trash', name: 'Корзина', icon: Trash2 },
]

export function inFolder(t: MailThread, folder: MailFolder) {
  if (folder === 'trash')
    return t.in_trash
  if (t.in_trash && !t.in_inbox && !t.in_sent && !t.in_spam)
    return false
  return folder === 'inbox' ? t.in_inbox : folder === 'sent' ? t.in_sent : t.in_spam
}

/** «Сегодня 14:05» → «14:05», в этом году — «5 дек», раньше — «05.12.25». */
export function mailDate(value: string | null | undefined) {
  if (!value)
    return ''
  const d = new Date(value)
  const now = new Date()
  if (d.toDateString() === now.toDateString())
    return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear())
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '')
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' })
}

export function mailDateFull(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : ''
}

export function fileSize(bytes: number) {
  if (bytes < 1024)
    return `${bytes} Б`
  if (bytes < 1024 * 1024)
    return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

/** Вложение письма: скачивается с почтового сервера через расширение crm-mail. */
export function attachmentUrl(messageId: number, part: string, token: string | null, inline = false) {
  const q = new URLSearchParams()
  if (token)
    q.set('access_token', token)
  if (inline)
    q.set('inline', '1')
  return `${API_BASE}/crm-mail/messages/${messageId}/attachments/${encodeURIComponent(part)}?${q}`
}

function escapeHtml(s: string) {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Текст письма → HTML с кликабельными ссылками (для писем без HTML-версии). */
export function linkify(text: string) {
  return escapeHtml(text).replace(/https?:\/\/[^\s<]+/g, url => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
}

/**
 * Делит текст ответа на «своё» и цитату прошлых писем (строки с «>» и «... пишет:»),
 * чтобы цитату можно было свернуть.
 */
export function splitQuote(text: string) {
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex((line, i) => i > 0 && (/^\s*>/.test(line) || /^\s*\S.*(?:пишет|wrote):\s*$/i.test(line) || /^-{2,}\s*(?:original|исходное|пересылаемое)/i.test(line)))
  if (at < 0)
    return { own: text.trimEnd(), quote: '' }
  return { own: lines.slice(0, at).join('\n').trimEnd(), quote: lines.slice(at).join('\n') }
}

/**
 * HTML письма для iframe без скриптов. Политика безопасности внутри документа запрещает всё,
 * кроме встроенных стилей и картинок; внешние картинки (это часто счётчики прочтения) — только по кнопке.
 * cid:-картинки подменяем ссылками на вложения.
 */
export function mailSrcdoc(html: string, opts: { images: boolean, cid: Map<string, string> }) {
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<base[^>]*>/gi, '')
    .replace(/\bcid:([^"'\s)>]+)/gi, (m, id: string) => opts.cid.get(id.toLowerCase()) ?? m)
  const img = opts.images ? 'img-src data: https: http:;' : `img-src data: ${API_BASE.startsWith('/') ? location.origin : API_BASE};`
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https:; font-src https: data:; ${img}">
<base target="_blank">
<style>
  html,body{margin:0;padding:0;background:transparent}
  body{font:14px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1f2328;word-wrap:break-word;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  table{max-width:100%}
  blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:3px solid #e5e7eb;color:#6b7280}
  a{color:#2563eb}
</style></head><body>${body}</body></html>`
}

/** Есть ли в HTML внешние картинки — показать кнопку «Показать картинки». */
export const hasRemoteImages = (html: string) => /<img[^>]+src=["']?https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html)

export function initialsOf(name: string | null | undefined) {
  const parts = String(name ?? '').replace(/[<>"]/g, ' ').trim().split(/[\s@._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}

/** Цвет кружка по имени — чтобы люди в списке различались. */
const TONES = ['bg-blue-100 text-blue-700', 'bg-violet-100 text-violet-700', 'bg-pink-100 text-pink-700', 'bg-amber-100 text-amber-800', 'bg-emerald-100 text-emerald-700', 'bg-cyan-100 text-cyan-700', 'bg-orange-100 text-orange-700']
export function toneOf(key: string | null | undefined) {
  let h = 0
  for (const ch of String(key ?? ''))
    h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TONES[h % TONES.length]
}

import type { MailFolder, MailMessage, MailStatus } from '~/types/crm'
import { api, CRM_FILES_FOLDER } from '~/api/directus'

/**
 * Почта CRM: запросы к расширению crm-mail (отправка, прочитано, корзина/спам, статус ящика)
 * и к таблицам писем Directus. Права те же, что у заявок: свои и ничьи переписки.
 */
export interface SendPayload {
  thread?: number | null
  to: string[]
  cc?: string[]
  subject?: string
  text: string
  files?: string[]
  client?: number | null
}

const status = ref<MailStatus | null>(null)

export function useMail() {
  const crm = useCrmStore()

  async function loadStatus() {
    status.value = await api<MailStatus>('/crm-mail/status').catch(() => null)
    return status.value
  }

  async function loadMessages(thread: number) {
    return await api<MailMessage[]>('/items/crm_mail_messages', {
      query: {
        fields: 'id,thread,folder,subject,from_name,from_email,to_list,cc_list,reply_to,date,snippet,text,html,attachments,seen,flagged,direction,sent_by',
        filter: JSON.stringify({ thread: { _eq: thread } }),
        sort: 'date,id',
        limit: 200,
      },
    })
  }

  /** Файл для письма: временно в файлах Directus, после отправки расширение его удаляет. */
  async function upload(file: File) {
    const form = new FormData()
    form.append('title', `Вложение письма: ${file.name}`)
    form.append('folder', CRM_FILES_FOLDER)
    form.append('file', file, file.name)
    return await api<{ id: string, filename_download: string, filesize: number }>('/files', { method: 'POST', raw: form })
  }

  async function send(payload: SendPayload) {
    const res = await api<{ thread: number }>('/crm-mail/send', { method: 'POST', body: payload })
    await crm.loadMailThreads().catch(() => {})
    return res.thread
  }

  async function setSeen(thread: number, seen: boolean) {
    const t = crm.mailThreadById.get(thread)
    if (t && seen)
      t.unread = 0
    await api(`/crm-mail/threads/${thread}/seen`, { method: 'POST', body: { seen } })
  }

  async function move(thread: number, to: Extract<MailFolder, 'trash' | 'spam' | 'inbox'>) {
    await api(`/crm-mail/threads/${thread}/move`, { method: 'POST', body: { to } })
    await crm.loadMailThreads().catch(() => {})
  }

  async function patchThread(thread: number, body: Record<string, unknown>) {
    await api(`/items/crm_mail_threads/${thread}`, { method: 'PATCH', body })
    await crm.loadMailThreads().catch(() => {})
  }

  async function syncNow() {
    status.value = await api<MailStatus>('/crm-mail/sync', { method: 'POST' }).catch(() => status.value)
    await crm.loadMailThreads().catch(() => {})
  }

  return { status, loadStatus, loadMessages, upload, send, setSeen, move, patchThread, syncNow }
}

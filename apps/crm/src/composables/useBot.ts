import { api } from '~/api/directus'

/** Бот WhatsApp (расширение crm-wazzup, /crm-wazzup/bot/…): ChatGPT или Claude отвечают клиентам как менеджер. */
export type BotMode = 'off' | 'suggest' | 'auto'
export type BotProvider = 'openai' | 'anthropic'

export interface BotSettings {
  mode: BotMode
  provider: BotProvider
  models: Record<BotProvider, string>
  knowledge?: string
  takeoverHours: number
  keys: Record<BotProvider, boolean>
  today: number
}

export interface BotReply {
  id: number
  chat_id: string
  client: number | null
  question: string | null
  answer: string | null
  handoff: boolean
  reason: string | null
  status: 'pending' | 'auto' | 'sent' | 'failed'
  error: string | null
  provider: BotProvider
  model: string
  created_at: string
  sent_at: string | null
  sent_by: string | null
  company_name: string | null
  contact_name: string | null
}

export interface BotAnswer { reply: string, handoff: boolean, reason: string }

export const PROVIDER_NAME: Record<BotProvider, string> = { openai: 'ChatGPT', anthropic: 'Claude' }
export const MODE_NAME: Record<BotMode, string> = { off: 'Выключен', suggest: 'Только подсказки', auto: 'Отвечает сам' }

const base = '/crm-wazzup/bot'

export const botApi = {
  settings: () => api<BotSettings>(`${base}/settings`),
  save: (patch: Partial<Pick<BotSettings, 'mode' | 'provider' | 'models' | 'knowledge' | 'takeoverHours'>>) =>
    api<BotSettings>(`${base}/settings`, { method: 'PATCH', body: patch }),
  models: (provider: BotProvider) => api<string[]>(`${base}/models`, { query: { provider } }),
  test: (messages: { role: 'user' | 'assistant', content: string }[], provider?: BotProvider, model?: string) =>
    api<BotAnswer & { provider: BotProvider, model: string }>(`${base}/test`, { method: 'POST', body: { messages, provider, model } }),
  replies: () => api<BotReply[]>(`${base}/replies`),
  send: (id: number, text: string) => api<{ ok: true }>(`${base}/replies/${id}/send`, { method: 'POST', body: { text } }),
  rewrite: (id: number, instruction: string, draft: string) =>
    api<{ answer: string, handoff: boolean, reason: string }>(`${base}/replies/${id}/rewrite`, { method: 'POST', body: { instruction, draft } }),
  dismiss: (id: number) => api<{ ok: true }>(`${base}/replies/${id}/dismiss`, { method: 'POST' }),
}

/**
 * Бот WhatsApp: запрос к нейросети — ChatGPT (OpenAI) или Claude (Anthropic), что выбрал руководитель.
 * Ключи только в окружении Directus: OPENAI_API_KEY, ANTHROPIC_API_KEY.
 *
 * Ответ — всегда JSON по схеме REPLY_SCHEMA: текст клиенту и нужно ли звать менеджера.
 */
import process from 'node:process'
import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

export const PROVIDERS = {
  openai: { name: 'ChatGPT', env: 'OPENAI_API_KEY' },
  anthropic: { name: 'Claude', env: 'ANTHROPIC_API_KEY' },
}

/** Модель по умолчанию, пока руководитель не выбрал свою. */
export const DEFAULT_MODEL = { openai: '', anthropic: 'claude-opus-5-5' }

const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: 'Текст ответа клиенту в WhatsApp' },
    handoff: { type: 'boolean', description: 'true — нужен живой менеджер' },
    reason: { type: 'string', description: 'Коротко для менеджера: почему нужен человек; пусто, если не нужен' },
  },
  required: ['reply', 'handoff', 'reason'],
  additionalProperties: false,
}

export class LlmError extends Error {
  constructor(message, status = 502) {
    super(message)
    this.status = status
    this.expose = true
  }
}

const key = provider => process.env[PROVIDERS[provider]?.env]?.trim() || ''
export const hasKey = provider => Boolean(key(provider))

const clients = new Map()
function client(provider) {
  const k = key(provider)
  if (!k)
    throw new LlmError(`${PROVIDERS[provider]?.name ?? provider}: нет ключа API на сервере (${PROVIDERS[provider]?.env})`, 503)
  const cacheKey = `${provider}:${k}`
  if (!clients.has(cacheKey)) {
    clients.clear()
    clients.set(cacheKey, provider === 'openai'
      ? new OpenAI({ apiKey: k, timeout: 60000, maxRetries: 2 })
      : new Anthropic({ apiKey: k, timeout: 60000, maxRetries: 2 }))
  }
  return clients.get(cacheKey)
}

function parseReply(text) {
  let data
  try {
    data = JSON.parse(String(text ?? '').trim())
  }
  catch {
    throw new LlmError('Нейросеть ответила не по формату — попробуйте ещё раз')
  }
  const reply = String(data?.reply ?? '').trim()
  if (!reply)
    throw new LlmError('Нейросеть вернула пустой ответ')
  return { reply: reply.slice(0, 3000), handoff: Boolean(data.handoff), reason: String(data.reason ?? '').trim().slice(0, 300) }
}

/** Понятная причина ошибки для CRM — без технических подробностей и без ключа. */
function explain(provider, error) {
  const name = PROVIDERS[provider].name
  const status = error?.status
  if (status === 401 || status === 403)
    return new LlmError(`${name} не принял ключ API — проверьте ${PROVIDERS[provider].env}`)
  if (status === 429)
    return new LlmError(`${name}: превышен лимит или кончился баланс — проверьте оплату в кабинете`)
  if (status === 404 || status === 400)
    return new LlmError(`${name}: ${String(error?.error?.error?.message ?? error?.error?.message ?? error?.message ?? 'запрос отклонён').slice(0, 200)}`)
  return new LlmError(`${name} не отвечает, попробуйте позже`)
}

/**
 * @param {object} p
 * @param {'openai'|'anthropic'} p.provider
 * @param {string} p.model
 * @param {string} p.system  неизменная часть: правила, знания, каталог (кешируется)
 * @param {string} p.context  меняется от чата к чату: кто клиент, сколько времени и т.п.
 * @param {{ role: 'user'|'assistant', content: string }[]} p.messages  переписка, последним — клиент
 * @returns {Promise<{ reply: string, handoff: boolean, reason: string }>}
 */
export async function ask({ provider, model, system, context, messages }) {
  if (!PROVIDERS[provider])
    throw new LlmError('Неизвестная нейросеть', 400)
  if (!model)
    throw new LlmError(`Не выбрана модель ${PROVIDERS[provider].name} — выберите в настройках бота`, 400)
  const api = client(provider)
  try {
    if (provider === 'openai') {
      const res = await api.chat.completions.create({
        model,
        messages: [{ role: 'system', content: system }, { role: 'system', content: context }, ...messages],
        response_format: { type: 'json_schema', json_schema: { name: 'whatsapp_reply', strict: true, schema: REPLY_SCHEMA } },
      })
      const choice = res.choices?.[0]
      if (choice?.message?.refusal)
        throw new LlmError('ChatGPT отказался отвечать на это сообщение')
      return parseReply(choice?.message?.content)
    }

    // Claude: каталог и правила кешируются (одинаковое начало запроса — дешевле и быстрее)
    const res = await api.messages.create({
      model,
      max_tokens: 4000,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }, { type: 'text', text: context }],
      messages,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: REPLY_SCHEMA } },
    })
    if (res.stop_reason === 'refusal')
      throw new LlmError('Claude отказался отвечать на это сообщение')
    if (res.stop_reason === 'max_tokens')
      throw new LlmError('Claude не уложился в ответ — попробуйте ещё раз')
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('')
    return parseReply(text)
  }
  catch (error) {
    throw error instanceof LlmError ? error : explain(provider, error)
  }
}

/** Модели, доступные по ключу, — для выбора в настройках. */
export async function listModels(provider) {
  const api = client(provider)
  try {
    const ids = []
    if (provider === 'openai') {
      for await (const m of api.models.list())
        ids.push(m.id)
      // только текстовые чат-модели: без картинок, голоса, эмбеддингов и модерации
      return ids
        .filter(id => /^(?:gpt|o\d|chatgpt)/i.test(id) && !/audio|realtime|image|tts|transcribe|search|embedding|moderation|dall|whisper|codex/i.test(id))
        .sort()
        .reverse()
    }
    for await (const m of api.models.list())
      ids.push(m.id)
    return ids
  }
  catch (error) {
    throw error instanceof LlmError ? error : explain(provider, error)
  }
}

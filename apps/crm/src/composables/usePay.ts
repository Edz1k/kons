import { accessToken, api, API_BASE } from '~/api/directus'

export type PayStatus = 'new' | 'approved' | 'rejected' | 'paid'
export interface PayRequest {
  id: number
  supplier: string
  amount: number
  category: string
  purpose: string | null
  status: PayStatus
  reason: string | null
  created_at: string
  deal: number | null
  deal_number: number | null
  /** тип приложенного счёта */
  file: string | null
  paid_on: string | null
  author: string | null
}
export interface PaySummary {
  income: number
  spent: number
  waiting: number
  categories: { category: string, amount: number }[]
  deals: { id: number, number: number, title: string, income: number, spent: number }[]
}

/** head — вносит и видит только руководитель (проверяет и сервер, crm-pay) */
export const PAY_CATEGORIES: { id: string, name: string, head?: boolean }[] = [
  { id: 'goods', name: 'Товар' },
  { id: 'print', name: 'Нанесение' },
  { id: 'delivery', name: 'Доставка' },
  { id: 'other', name: 'Прочее' },
  { id: 'rent', name: 'Аренда', head: true },
  { id: 'ads', name: 'Реклама', head: true },
  { id: 'salary', name: 'Зарплата', head: true },
  { id: 'tax', name: 'Налоги', head: true },
]
export const payCategory = (id: string) => PAY_CATEGORIES.find(c => c.id === id)?.name ?? id

/** Фото с телефона уменьшаем и переводим в JPEG: iPhone снимает в HEIC, и весит оно много. PDF не трогаем. */
async function prepare(file: File): Promise<Blob> {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name))
    return file
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('пусто'))), 'image/jpeg', 0.85))
  }
  catch {
    throw new Error('Не получилось прочитать файл. Нужен PDF или фото')
  }
}

async function fileRequest(id: number, body?: Blob) {
  const token = await accessToken()
  const response = await fetch(`${API_BASE}/crm-pay/${id}/file`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/octet-stream' } : {}) },
    body,
  }).catch(() => {
    throw new Error('Нет связи с сервером. Проверьте интернет')
  })
  if (!response.ok)
    throw new Error((await response.json().catch(() => null))?.errors?.[0]?.message ?? 'Не получилось')
  return response
}

export const payApi = {
  list: () => api<PayRequest[]>('/crm-pay'),
  summary: (month: string) => api<PaySummary>('/crm-pay/summary', { query: { month } }),
  save: (id: number | null, body: object) => api<{ id: number }>(id ? `/crm-pay/${id}` : '/crm-pay', { method: id ? 'PATCH' : 'POST', body }),
  remove: (id: number) => api(`/crm-pay/${id}`, { method: 'DELETE' }),
  status: (id: number, status: PayStatus, extra: object = {}) => api(`/crm-pay/${id}/status`, { method: 'POST', body: { status, ...extra } }),
  prepare,
  upload: (id: number, blob: Blob) => fileRequest(id, blob),
  file: async (id: number) => (await fileRequest(id)).blob(),
}

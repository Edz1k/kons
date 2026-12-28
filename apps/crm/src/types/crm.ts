export type Role = 'head' | 'mgr' | 'prod'
export type Stage = 'new' | 'calc' | 'mock' | 'pay' | 'prod' | 'ready' | 'done' | 'lost'
/** stock — продажа, проведённая в приложении склада: сделка приходит уже закрытой */
export type Source = 'wa' | 'ig' | 'tg' | 'wechat' | 'site' | 'call' | 'mail' | 'satu' | 'regular' | 'stock'
export type Mockup = 'none' | 'wait' | 'ok'
export type PrState = 'queue' | 'work' | 'done'

export interface Me {
  id: string
  first_name: string | null
  last_name: string | null
  role: Role
}

export interface UserRef {
  id: string
  first_name: string | null
  last_name: string | null
}

export interface Staff extends UserRef {
  role: string | null
  status: string
  email?: string
  last_access?: string | null
}

/** Клиент = customer_profiles (общий с сайтом). */
export interface Client {
  id: number
  user: string | null
  company_name: string | null
  contact_name: string | null
  phone: string | null
  instagram: string | null
  email: string | null
  manager: string | null
  discount_percent: number
  price_group: string
  crm_note: string | null
  date_created: string | null
}

export interface DealItem {
  id: number
  deal: number
  sort: number | null
  name: string
  quantity: number
  price: string | number
  technique: string | null
  technique_price: string | number
  variant: number | null
  /** фото позиции для КП (directus_files), если товар не со склада или нужно своё */
  photo?: string | null
  /** себестоимость за штуку (закупка + нанесение); поля нет, пока не поставлено расширение crm-stats */
  cost?: string | number | null
}

/** Настройки CRM (одна запись, расширение crm-stats): план выручки по месяцам «2026-12». */
export interface MonthPlan {
  total: number
  /** по менеджерам: id → сумма */
  managers: Record<string, number>
}
export interface LoyaltyLevel {
  amount: number
  reward: string
}

/** Программа вознаграждений постоянным клиентам (crm_settings.loyalty) */
export interface Loyalty {
  levels: LoyaltyLevel[]
  /** считать только клиентов с персональной скидкой */
  onlyDiscount: boolean
}

export interface LoyaltyReward {
  id: number
  client: number
  level: number | string
  reward: string | null
  note: string | null
  given_at: string | null
  given_by: string | null
  /** за какой календарный год покупок */
  year: number | null
}

export interface CrmSettings {
  month_plans: Record<string, MonthPlan> | null
  loyalty?: Loyalty | null
}

export interface Payment {
  id: number
  deal: number
  paid_on: string
  amount: string | number
  note: string | null
  user_created: UserRef | string | null
  date_created: string
}

export interface LogEntry {
  id: number
  text: string
  user_created: UserRef | null
  date_created: string
}

export interface Deal {
  id: number
  number: number
  title: string
  client: number | null
  manager: string | null
  stage: Stage
  source: Source
  deadline: string | null
  discount: number
  mockup: Mockup
  no_print: boolean
  lost_reason: string | null
  lost_note: string | null
  lost_from: Stage | null
  lost_at: string | null
  pr_state: PrState | null
  pr_started_at: string | null
  pr_finished_at: string | null
  pr_by: string | null
  pr_quantities: number[] | null
  pr_note: string | null
  pr_photo: string | null
  /** заявка складу на выдачу (создаётся сама, когда сделка уходит в производство) */
  warehouse_request: WarehouseRequestRef | null
  date_created: string
  date_updated: string | null
  /** когда сделку закрыли (ставит сервер) */
  done_at?: string | null
  /** у цеха и менеджера — с сервера; у цеха без цен */
  items: DealItem[]
  /** у цеха не приходят */
  payments?: Payment[]
}

export interface WarehouseRequestRef {
  id: number
  status: 'new' | 'done' | 'cancelled'
  completed_at: string | null
}

/** Журнал поставщиков — видят только руководители (directus-extension-crm-suppliers) */
export interface Supplier {
  id: number
  name: string
  contact: string | null
  phone: string | null
  wechat: string | null
  products: string | null
  place: string | null
  note: string | null
  /** карточка его номера в WhatsApp — чтобы открыть переписку в CRM */
  client: number | null
  date_created: string | null
}

export interface Lead {
  id: number
  source: Source
  sender: string | null
  text: string | null
  company: string | null
  client: number | null
  manager: string | null
  status: 'new' | 'done'
  deal: number | null
  date_created: string
  /** заявки с сайта: какая форма и на какой странице */
  form?: 'contact' | 'product' | 'whatsapp' | null
  page?: string | null
  /** источник визита — пишет сайт, в админке Directus скрыто */
  utm_source?: string | null
  utm_medium?: string | null
  utm_campaign?: string | null
  utm_content?: string | null
  utm_term?: string | null
  gclid?: string | null
  gbraid?: string | null
  wbraid?: string | null
  yclid?: string | null
  fbclid?: string | null
  landing_page?: string | null
  referrer?: string | null
}

export interface Notification {
  id: number
  deal: number | null
  lead: number | null
  /** «пришло письмо» — ведёт в переписку */
  mail_thread?: number | null
  kind: 'lead' | 'chat' | 'call' | 'mail' | 'ready' | 'task' | 'system'
  text: string
  warn: boolean
  read_at: string | null
  date_created: string
}

export interface VariantOption {
  id: number
  barcode: string
  sku: string | null
  stock: number | null
  reserved_qty: number | null
  product: { id: number, title: string, price: number | null, description?: string | null } | null
  color: { name: string } | null
  /** себестоимость 1 шт на складе (decimal строкой); приходит только руководителю */
  cost_price?: string | number | null
}

/** Почта CRM (ящик zakaz@): переписка = цепочка писем с одним человеком. */
export type MailFolder = 'inbox' | 'sent' | 'spam' | 'trash'

export interface MailAddress {
  name: string | null
  address: string
}

export interface MailAttachment {
  part: string
  filename: string
  type: string
  size: number
  cid: string | null
  inline: boolean
}

export interface MailThread {
  id: number
  subject: string | null
  last_date: string | null
  last_from: string | null
  last_direction: 'in' | 'out' | null
  snippet: string | null
  message_count: number
  unread: number
  in_inbox: boolean
  in_sent: boolean
  in_spam: boolean
  in_trash: boolean
  has_attachments: boolean
  contact_email: string | null
  contact_name: string | null
  client: number | null
  deal: number | null
  manager: string | null
  status: 'open' | 'done'
}

export interface MailMessage {
  id: number
  thread: number
  folder: MailFolder | 'other'
  subject: string | null
  from_name: string | null
  from_email: string | null
  to_list: MailAddress[] | null
  cc_list: MailAddress[] | null
  reply_to: string | null
  date: string | null
  snippet: string | null
  text: string | null
  html: string | null
  attachments: MailAttachment[] | null
  seen: boolean
  flagged: boolean
  direction: 'in' | 'out'
  sent_by: string | null
}

export interface MailStatus {
  configured: boolean
  user: string | null
  connected: boolean
  lastSyncAt: string | null
  error: string | null
}

/** Задача по сделке с напоминанием (расширение crm-tasks). */
export interface Task {
  id: number
  deal: number
  text: string
  due_at: string
  assignee: string | null
  done_at: string | null
}

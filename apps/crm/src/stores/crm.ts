import type { Client, Deal, Lead, MailThread, Notification, Staff, Supplier, Task } from '~/types/crm'
import { defineStore } from 'pinia'
import { toast } from 'vue-sonner'
import { api } from '~/api/directus'
import { balance, personName } from '~/utils/crm'

const CLIENT_FIELDS = 'id,user,company_name,contact_name,phone,instagram,email,manager,discount_percent,price_group,crm_note,date_created'
const STAFF_FIELDS = 'id,first_name,last_name,role,status'
/** заявка складу: выдал ли склад товар в цех */
const WAREHOUSE_FIELDS = 'warehouse_request.id,warehouse_request.status,warehouse_request.completed_at'
const MAIL_THREAD_FIELDS = 'id,subject,last_date,last_from,last_direction,snippet,message_count,unread,in_inbox,in_sent,in_spam,in_trash,has_attachments,contact_email,contact_name,client,deal,manager,status'

/**
 * Данные CRM на сессию. Источник правды — Directus: права там же решают, кто что видит
 * (менеджер — свои сделки, цех — заказы в работе без денег). Обновления приходят по WebSocket (useRealtime).
 */
export const useCrmStore = defineStore('crm', () => {
  const session = useSessionStore()

  const deals = ref<Deal[]>([])
  const clients = ref<Client[]>([])
  const leads = ref<Lead[]>([])
  const notifications = ref<Notification[]>([])
  /** открытые задачи по сделкам (crm-tasks) — для карточек на доске */
  const tasks = ref<Task[]>([])
  /** почта zakaz@: переписки (письма грузятся при открытии переписки) */
  const mailThreads = ref<MailThread[]>([])
  const staff = ref<Staff[]>([])
  /** журнал поставщиков — только у руководителя */
  const suppliers = ref<Supplier[]>([])
  /** роли с правами администратора Directus — это руководители CRM */
  const adminRoles = ref(new Set<string>())
  const loaded = ref(false)

  const dealById = computed(() => new Map(deals.value.map(d => [d.id, d])))
  /**
   * Сделки видны всем (общая доска), но открыть сделку может только её менеджер, руководитель и цех.
   * Чужая сделка для менеджера — плашка: сумма и чей клиент; без клиента, звонков и правок.
   */
  const canOpen = (d: Deal) => session.isHead || session.isProd || Boolean(d.manager && d.manager === session.me?.id)
  /** сделки, с которыми сотрудник работает: цех, долги, счётчики */
  const myDeals = computed(() => deals.value.filter(canOpen))
  const clientById = computed(() => new Map(clients.value.map(c => [c.id, c])))
  const staffById = computed(() => new Map(staff.value.map(u => [u.id, u])))
  const mailThreadById = computed(() => new Map(mailThreads.value.map(t => [t.id, t])))

  const clientName = (id: number | null | undefined) => (id ? clientById.value.get(id)?.company_name || `Клиент #${id}` : 'Без клиента')
  const staffName = (id: string | null | undefined) => (id ? personName(staffById.value.get(id) ?? null) : '—')
  /**
   * Кому можно назначать сделки и заявки: роль «CRM: менеджер» и руководители (администраторы).
   * Руководитель как администратор видит в /users всех — клиентов сайта, служебные аккаунты, — поэтому фильтр по ролям.
   */
  const managers = computed(() => staff.value.filter(u => u.status === 'active' && u.role && (u.role === ROLE_MANAGER || adminRoles.value.has(u.role))))

  async function loadDeals() {
    deals.value = await api<Deal[]>('/items/crm_deals', {
      // цеху поля денег запрещены правами: '*' вернёт только разрешённое, а payments он не просит
      query: { fields: `${session.isProd ? '*,items.*' : '*,items.*,payments.*'},${WAREHOUSE_FIELDS}`, sort: '-number', limit: -1, deep: JSON.stringify({ items: { _sort: ['sort', 'id'] } }) },
    })
  }

  async function loadClients() {
    clients.value = await api<Client[]>('/items/customer_profiles', {
      query: { fields: session.isProd ? 'id,company_name' : CLIENT_FIELDS, sort: 'company_name', limit: -1 },
    })
  }

  async function loadLeads() {
    if (session.isProd)
      return
    leads.value = await api<Lead[]>('/items/crm_leads', { query: { fields: '*', sort: '-date_created', limit: 300 } })
  }

  async function loadMailThreads() {
    if (session.isProd)
      return
    mailThreads.value = await api<MailThread[]>('/items/crm_mail_threads', {
      query: { fields: MAIL_THREAD_FIELDS, sort: '-last_date', limit: 1000 },
    })
  }

  async function loadTasks() {
    tasks.value = await api<Task[]>('/items/crm_tasks', {
      query: { fields: 'id,deal,text,due_at,assignee,done_at', filter: JSON.stringify({ done_at: { _null: true } }), sort: 'due_at', limit: -1 },
    })
  }
  /** ближайшая невыполненная задача сделки */
  const nextTask = computed(() => {
    const map = new Map<number, Task>()
    for (const t of tasks.value) {
      if (!map.has(t.deal))
        map.set(t.deal, t)
    }
    return map
  })

  async function loadNotifications() {
    if (session.isProd)
      return
    notifications.value = await api<Notification[]>('/items/crm_notifications', {
      query: { fields: '*', filter: JSON.stringify({ recipient: { _eq: session.me?.id } }), sort: '-date_created', limit: 100 },
    })
  }

  /** Менеджеру сервер журнал не отдаёт — и не спрашиваем. */
  async function loadSuppliers() {
    if (!session.isHead)
      return
    suppliers.value = await api<Supplier[]>('/items/crm_suppliers', { query: { fields: '*', sort: 'name', limit: -1 } })
  }

  async function loadStaff() {
    const [users, policies] = await Promise.all([
      api<Staff[]>('/users', { query: { fields: STAFF_FIELDS, sort: 'first_name', limit: -1 } }),
      // руководителю видны политики; менеджеру — нет, но и пользователей ему права отдают только из CRM и администраторов
      api<{ roles: { role: string | null }[] }[]>('/policies', { query: { fields: 'roles.role', filter: JSON.stringify({ admin_access: { _eq: true } }), limit: -1 } }).catch(() => null),
    ])
    staff.value = users
    adminRoles.value = new Set(policies
      ? policies.flatMap(p => p.roles.map(r => r.role)).filter((r): r is string => Boolean(r))
      : users.map(u => u.role).filter((r): r is string => Boolean(r) && r !== ROLE_MANAGER && r !== ROLE_PRODUCTION))
  }

  async function loadAll() {
    try {
      await Promise.all([loadStaff(), loadClients(), loadDeals(), loadLeads(), loadNotifications(), loadMailThreads().catch(() => {}), loadTasks().catch(() => {}), loadSuppliers().catch(() => {})])
      loaded.value = true
    }
    catch (error) {
      toast.error((error as Error).message)
    }
  }

  /** Перечитать одну сделку (после правки) и подменить в списке. */
  async function refreshDeal(id: number) {
    const fresh = await api<Deal[]>('/items/crm_deals', {
      query: { fields: `${session.isProd ? '*,items.*' : '*,items.*,payments.*'},${WAREHOUSE_FIELDS}`, filter: JSON.stringify({ id: { _eq: id } }), limit: 1, deep: JSON.stringify({ items: { _sort: ['sort', 'id'] } }) },
    }).then(r => r[0]).catch(() => null)
    const i = deals.value.findIndex(d => d.id === id)
    if (!fresh) {
      if (i >= 0)
        deals.value.splice(i, 1)
      return null
    }
    if (i >= 0)
      deals.value.splice(i, 1, fresh)
    else
      deals.value.unshift(fresh)
    return fresh
  }

  const unread = computed(() => notifications.value.filter(n => !n.read_at))
  const openLeads = computed(() => leads.value.filter(l => l.status === 'new'))
  // долги: менеджер отвечает за свои, руководитель видит все
  const debtors = computed(() => myDeals.value.filter(d => ['ready', 'done'].includes(d.stage) && balance(d) > 0))
  /** непрочитанные переписки во «Входящих» — свои и ничьи (чужие руководителю не считаем) */
  const mailUnread = computed(() => mailThreads.value.filter(t => t.in_inbox && t.unread > 0 && (!t.manager || t.manager === session.me?.id)).length)

  async function markRead(ids: number[]) {
    if (!ids.length)
      return
    const now = new Date().toISOString()
    for (const n of notifications.value) {
      if (ids.includes(n.id))
        n.read_at = now
    }
    await api('/items/crm_notifications', { method: 'PATCH', body: { keys: ids, data: { read_at: now } } }).catch(() => {})
  }

  function $reset() {
    deals.value = []
    clients.value = []
    leads.value = []
    notifications.value = []
    mailThreads.value = []
    staff.value = []
    suppliers.value = []
    tasks.value = []
    loaded.value = false
  }

  return {
    deals,
    canOpen,
    myDeals,
    clients,
    leads,
    notifications,
    tasks,
    nextTask,
    loadTasks,
    mailThreads,
    mailThreadById,
    mailUnread,
    staff,
    loaded,
    dealById,
    clientById,
    staffById,
    clientName,
    staffName,
    managers,
    unread,
    openLeads,
    debtors,
    loadDeals,
    loadClients,
    loadLeads,
    loadNotifications,
    loadMailThreads,
    suppliers,
    loadSuppliers,
    loadStaff,
    loadAll,
    refreshDeal,
    markRead,
    $reset,
  }
})

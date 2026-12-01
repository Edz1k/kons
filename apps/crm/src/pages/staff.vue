<script setup lang="ts">
import type { Staff } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { toast } from 'vue-sonner'
import { api, loginToEmail } from '~/api/directus'
import { personName, when } from '~/utils/crm'

/**
 * Сотрудники CRM. Руководитель (администратор Directus) заводит менеджеров и цех:
 * у сотрудника один аккаунт на его почту: им же он входит на сайт как покупатель (скидку ставит руководитель).
 * Роль — «CRM: менеджер» (ещё и каталог в админке Directus) или «CRM: производство».
 */
const session = useSessionStore()
const crm = useCrmStore()
const { confirm } = useConfirm()

const ROLES = [
  { id: ROLE_MANAGER, name: 'Менеджер', hint: 'Свои заявки, сделки и клиенты; товары и скидки клиентов в Directus' },
  { id: ROLE_PRODUCTION, name: 'Производство', hint: 'Только заказы в цеху, без денег. Directus недоступен' },
]
const roleName = (id: string | null) => ROLES.find(r => r.id === id)?.name ?? 'Руководитель'

const staff = ref<Staff[]>([])
const passFor = ref<string | null>(null)
const newPass = ref('')
const emptyForm = () => ({ first_name: '', last_name: '', login: '', password: '', role: ROLE_MANAGER })
const form = reactive(emptyForm())
const formError = ref('')

async function load() {
  staff.value = await api<Staff[]>('/users', {
    query: { fields: 'id,first_name,last_name,email,role,status,last_access', filter: JSON.stringify({ role: { _in: ROLES.map(r => r.id) } }), sort: 'first_name', limit: -1 },
  }).catch((error) => {
    toast.error((error as Error).message)
    return []
  })
}
onMounted(load)

// старые аккаунты заведены логином (login@crm.brillex.kz) — показываем короткий логин, новые — почтой
const loginOf = (u: Staff) => u.email?.replace(/@crm\.brillex\.kz$/, '') ?? ''

async function patch(u: Staff, body: Record<string, unknown>, done: string) {
  try {
    await api(`/users/${u.id}`, { method: 'PATCH', body })
    toast.success(done)
    await Promise.all([load(), crm.loadStaff()])
  }
  catch (error) {
    toast.error((error as Error).message)
  }
}

async function savePassword(u: Staff) {
  if (newPass.value.length < 8)
    return toast.error('Пароль — от 8 символов')
  await patch(u, { password: newPass.value }, 'Пароль изменён')
  passFor.value = null
  newPass.value = ''
}

async function toggle(u: Staff) {
  const active = u.status === 'active'
  if (active && !(await confirm({ title: `Отключить ${personName(u)}?`, description: 'Доступ пропадёт сразу. Сделки и история останутся — передайте их другому менеджеру в карточках.', action: 'Отключить', danger: true })))
    return
  patch(u, { status: active ? 'suspended' : 'active' }, active ? 'Доступ отключён' : 'Доступ включён')
}

async function create() {
  formError.value = ''
  const login = form.login.trim().toLowerCase()
  if (login.includes('@') ? !/^[^\s@]+@[^\s@][^\s.@]*\.[^\s@]+$/.test(login) : !/^[a-z0-9._-]{3,40}$/.test(login))
    return (formError.value = 'Укажите почту сотрудника (или логин латиницей от 3 символов)')
  const email = loginToEmail(login)
  const role = ROLES.find(r => r.id === form.role)!

  // уже есть аккаунт на эту почту (обычно — покупатель с сайта): переводим его в сотрудники, второй не создаём
  const existing = await api<{ id: string, first_name: string | null, last_name: string | null, role: string | null }[]>('/users', {
    query: { fields: 'id,first_name,last_name,role', filter: JSON.stringify({ email: { _eq: email } }), limit: 1 },
  }).then(r => r[0] ?? null).catch(() => null)

  if (existing) {
    if (existing.role === role.id)
      return (formError.value = 'Этот сотрудник уже есть в списке')
    if (existing.role !== ROLE_CUSTOMER)
      return (formError.value = 'На эту почту заведён аккаунт с другими правами — поменяйте его в Directus')
    const ok = await confirm({
      title: `${personName(existing)} уже покупатель на сайте`,
      description: `Сделать его «${role.name}»? Пароль и кабинет покупателя сохранятся, вход в CRM — под тем же паролем.`,
      action: 'Сделать сотрудником',
    })
    if (!ok)
      return
    try {
      await api(`/users/${existing.id}`, { method: 'PATCH', body: { role: role.id, status: 'active' } })
      toast.success(`${personName(existing)} теперь в CRM`)
      Object.assign(form, emptyForm())
      await Promise.all([load(), crm.loadStaff()])
    }
    catch (error) {
      formError.value = (error as Error).message
    }
    return
  }

  if (form.password.length < 8)
    return (formError.value = 'Пароль — от 8 символов')
  try {
    await api('/users', {
      method: 'POST',
      body: { first_name: form.first_name.trim(), last_name: form.last_name.trim() || null, email, password: form.password, role: role.id, status: 'active' },
    })
    toast.success(`Добавлен. Вход: ${login}`)
    Object.assign(form, emptyForm())
    await Promise.all([load(), crm.loadStaff()])
  }
  catch (error) {
    formError.value = (error as Error).message
  }
}
</script>

<template>
  <div class="mb-4 overflow-hidden rounded-2xl border bg-background">
    <ul class="divide-y">
      <li v-for="u in staff" :key="u.id" :class="cn('px-4 py-3', u.status !== 'active' && 'opacity-60')">
        <div class="flex flex-wrap items-center gap-3">
          <div class="min-w-0 flex-1">
            <b class="text-sm">{{ personName(u) }}</b>
            <Badge variant="secondary" class="ml-1.5">
              {{ roleName(u.role) }}
            </Badge>
            <Badge v-if="u.status !== 'active'" variant="secondary" class="ml-1.5 bg-destructive/10 text-destructive">
              отключён
            </Badge>
            <small class="block text-xs text-muted-foreground">
              вход <code class="font-mono">{{ loginOf(u) }}</code> · {{ u.last_access ? `вход ${when(u.last_access)}` : 'ещё не входил' }}
            </small>
          </div>
          <Button type="button" variant="outline" size="sm" @click="passFor = passFor === u.id ? null : u.id">
            Новый пароль
          </Button>
          <Button
            v-if="u.id !== session.me?.id" type="button" variant="outline" size="sm"
            :class="u.status === 'active' && 'text-destructive hover:text-destructive'" @click="toggle(u)"
          >
            {{ u.status === 'active' ? 'Отключить' : 'Включить' }}
          </Button>
        </div>
        <form v-if="passFor === u.id" class="mt-2 flex gap-2" autocomplete="off" @submit.prevent="savePassword(u)">
          <Input v-model="newPass" type="text" :placeholder="`Новый пароль для ${personName(u)}`" maxlength="200" />
          <Button type="submit">
            Сохранить
          </Button>
        </form>
      </li>
      <li v-if="!staff.length" class="p-6 text-center text-sm text-muted-foreground">
        Сотрудников CRM пока нет. Администраторы Directus входят как руководители под своей почтой.
      </li>
    </ul>
  </div>

  <form class="space-y-3 rounded-2xl border bg-background p-4" autocomplete="off" @submit.prevent="create">
    <h2 class="font-bold">
      Новый сотрудник
    </h2>
    <div class="grid gap-2 sm:grid-cols-2">
      <button
        v-for="r in ROLES" :key="r.id" type="button"
        :class="cn('rounded-2xl border p-3 text-left transition', form.role === r.id ? 'border-foreground ring-1 ring-foreground' : 'hover:border-foreground/30')"
        @click="form.role = r.id"
      >
        <b class="block text-sm">{{ r.name }}</b>
        <small class="text-xs text-muted-foreground">{{ r.hint }}</small>
      </button>
    </div>
    <div class="grid gap-3 sm:grid-cols-2">
      <div class="space-y-1.5">
        <Label for="cf-first">Имя</Label>
        <Input id="cf-first" v-model="form.first_name" maxlength="60" placeholder="Айгуль" required />
      </div>
      <div class="space-y-1.5">
        <Label for="cf-last">Фамилия</Label>
        <Input id="cf-last" v-model="form.last_name" maxlength="60" />
      </div>
      <div class="space-y-1.5">
        <Label for="cf-login">Почта</Label>
        <Input id="cf-login" v-model="form.login" type="email" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="120" placeholder="aigul@mail.ru" required />
      </div>
      <div class="space-y-1.5">
        <Label for="cf-pass">Пароль</Label>
        <Input id="cf-pass" v-model="form.password" type="text" maxlength="200" placeholder="от 8 символов; не нужен, если уже покупатель" />
      </div>
    </div>
    <p v-if="formError" class="text-sm font-medium text-destructive">
      {{ formError }}
    </p>
    <Button type="submit">
      Добавить
    </Button>
  </form>
</template>

<route lang="yaml">
meta:
  title: Сотрудники
  head: true
</route>

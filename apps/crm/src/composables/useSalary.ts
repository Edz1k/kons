import { api } from '~/api/directus'

export type SalaryDept = 'office' | 'shop'
export const SALARY_DEPTS: { id: SalaryDept, name: string }[] = [{ id: 'office', name: 'Офис' }, { id: 'shop', name: 'Цех' }]
export interface SalaryPerson { id: number, name: string, dept: SalaryDept, active: boolean, used: boolean }
export interface SalaryPayout {
  id: number
  person: number
  amount: number
  paid_on: string
  note: string | null
  /** кто из руководителей записал */
  author: string | null
}

/** Доступ проверяет сервер (crm-salary): не руководителю он отвечает отказом. */
export const salaryApi = {
  load: (from: string, to: string) => api<{ people: SalaryPerson[], payouts: SalaryPayout[] }>('/crm-salary', { query: { from, to } }),
  savePerson: (id: number | null, body: { name?: string, dept?: SalaryDept, active?: boolean }) => api(id ? `/crm-salary/people/${id}` : '/crm-salary/people', { method: id ? 'PATCH' : 'POST', body }),
  removePerson: (id: number) => api(`/crm-salary/people/${id}`, { method: 'DELETE' }),
  savePayout: (id: number | null, body: object) => api(id ? `/crm-salary/payouts/${id}` : '/crm-salary/payouts', { method: id ? 'PATCH' : 'POST', body }),
  removePayout: (id: number) => api(`/crm-salary/payouts/${id}`, { method: 'DELETE' }),
}

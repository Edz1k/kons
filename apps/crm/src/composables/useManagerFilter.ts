import type { Deal } from '~/types/crm'

/**
 * Фильтр по менеджеру у руководителя — один на «Сделки», «Производство» и «Долги»: выбрали себя в одном разделе,
 * в остальных тоже только ваши. Выбор помним в браузере, у каждого сотрудника свой.
 * Менеджеру и цеху фильтр не нужен: их разделы и так показывают только своё.
 */
export function useManagerFilter() {
  const crm = useCrmStore()
  const session = useSessionStore()

  /** сотрудники CRM и все, у кого есть сделки */
  const options = computed(() => [...new Set([...crm.managers.map(u => u.id), ...crm.deals.map(d => d.manager).filter((m): m is string => Boolean(m))])])
  const saved = useLocalStorage(`crm-deals-manager-${session.me?.id ?? ''}`, 'all')
  const manager = computed({
    get: () => {
      const id = saved.value
      // выбранного сотрудника могли убрать — тогда показываем всех, а не пустой список
      if (!session.isHead || (crm.loaded && id !== 'none' && !options.value.includes(id)))
        return 'all'
      return id
    },
    set: (id) => {
      saved.value = id
    },
  })
  const matches = (d: Deal) => manager.value === 'all' || (manager.value === 'none' ? !d.manager : d.manager === manager.value)

  return { manager, options, matches }
}

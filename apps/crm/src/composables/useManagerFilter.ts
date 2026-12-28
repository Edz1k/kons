import type { Deal } from '~/types/crm'

/**
 * Фильтр по менеджеру у руководителя — один на «Сделки», «Производство» и «Долги»: выбрали себя в одном разделе,
 * в остальных тоже только ваши. Выбор помним в браузере, у каждого сотрудника свой.
 * У менеджера вместо фильтра кнопка «Только мои» в «Сделках» (onlyMine): прячет плашки чужих сделок.
 * В «Производстве» и «Долгах» у него и так только своё.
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
      // не руководитель выбирает только между «все» и «мои»
      if (!session.isHead)
        return id === session.me?.id ? id : 'all'
      // выбранного сотрудника могли убрать — тогда показываем всех, а не пустой список
      if (crm.loaded && id !== 'none' && !options.value.includes(id))
        return 'all'
      return id
    },
    set: (id) => {
      saved.value = id
    },
  })
  const onlyMine = computed({
    get: () => Boolean(session.me) && manager.value === session.me?.id,
    set: (on) => {
      manager.value = on && session.me ? session.me.id : 'all'
    },
  })
  const matches = (d: Deal) => manager.value === 'all' || (manager.value === 'none' ? !d.manager : d.manager === manager.value)

  return { manager, options, onlyMine, matches }
}

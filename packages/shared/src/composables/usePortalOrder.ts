/**
 * Что открыли последним — то и сверху.
 * reka-ui занимает место окна в body, когда монтируется страница, а не когда окно открывают. Карточка сделки
 * живёт в общем каркасе, поэтому из списка «Сводки» она открывалась ПОД ним: сверху список, а он заблокирован.
 * Новый key при открытии ставит окно в конец body.
 */
import { injectDialogRootContext } from 'reka-ui'
import { ref, watch } from 'vue'

export function usePortalOrder() {
  const root = injectDialogRootContext()
  const key = ref(0)
  watch(() => root.open.value, open => open && key.value++, { flush: 'sync' })
  return key
}

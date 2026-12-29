/**
 * Списки (Select) на телефоне. Сам reka-ui там ошибается дважды:
 *  - открывает список, даже если палец листал страницу, а не нажимал;
 *  - закрывает по событию click, а iPhone не присылает его при касании пустого места: список висит,
 *    страница под ним заблокирована.
 */
import { injectSelectRootContext } from 'reka-ui'
import { onScopeDispose, watch } from 'vue'

/** дальше — это уже не нажатие, px */
const TAP_SLOP = 8
/** касание сразу после прокрутки останавливает её, а не нажимает, мс */
const SCROLL_PAUSE = 200

let lastScroll = -Infinity
if (typeof document !== 'undefined')
  document.addEventListener('scroll', () => (lastScroll = performance.now()), { capture: true, passive: true })

/** Кнопка списка: обработчики вешаются на фазу перехвата, чтобы сработать раньше reka-ui. */
export function useSelectTap() {
  let start: { x: number, y: number, scrolling: boolean } | null = null

  function onDown(event: PointerEvent) {
    start = event.pointerType === 'touch'
      ? { x: event.clientX, y: event.clientY, scrolling: performance.now() - lastScroll < SCROLL_PAUSE }
      : null
  }
  function onUp(event: PointerEvent) {
    if (event.pointerType !== 'touch' || !start)
      return
    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y)
    // reka-ui не открывает список, если событие отменено
    if (start.scrolling || moved > TAP_SLOP)
      event.preventDefault()
    start = null
  }
  return { onDown, onUp }
}

/** Открытый список закрываем по любому касанию мимо него. */
export function useSelectTouchOutside() {
  const root = injectSelectRootContext()
  let outside = false
  const isOutside = (event: TouchEvent) => !(event.target as Element | null)?.closest?.('[data-slot="select-content"]')

  function onStart(event: TouchEvent) {
    outside = isOutside(event)
  }
  function onEnd(event: TouchEvent) {
    // касание, которым список открыли, началось раньше него — оно не считается
    if (!outside)
      return
    outside = false
    // без этого то же касание нажмёт кнопку под списком
    if (event.cancelable)
      event.preventDefault()
    root.onOpenChange(false)
  }
  function stop() {
    outside = false
    document.removeEventListener('touchstart', onStart, true)
    document.removeEventListener('touchend', onEnd, true)
  }
  watch(() => root.open.value, (open) => {
    if (typeof document === 'undefined')
      return
    stop()
    if (open) {
      document.addEventListener('touchstart', onStart, { capture: true, passive: true })
      document.addEventListener('touchend', onEnd, { capture: true, passive: false })
    }
  }, { immediate: true })
  onScopeDispose(() => typeof document !== 'undefined' && stop())
}

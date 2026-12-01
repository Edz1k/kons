/**
 * Смена стадии сделки — одни правила для кнопок стадий в карточке и перетаскивания на доске.
 * Сервер (directus-extension-crm-rules) проверяет то же самое; здесь — чтобы подсказать заранее.
 */
import type { Deal, Stage } from '~/types/crm'
import { toast } from 'vue-sonner'
import { balance, money } from '~/utils/crm'

export function useStageChange() {
  const { patchDeal } = useDealActions()
  const { confirm } = useConfirm()

  /** Почему сделку нельзя перевести на стадию (null — можно). */
  function blocked(deal: Deal, stage: Stage): string | null {
    if (stage === deal.stage)
      return null
    if (stage === 'prod' && deal.no_print)
      return 'Заказ без нанесения в цех не идёт'
    if (['ready', 'done'].includes(stage) && !deal.no_print && deal.pr_state !== 'done')
      return 'Готовность заказа подтверждает производство'
    return null
  }

  /**
   * Перевести сделку. «Отказ» требует причину — его открывает вызывающий (onLost).
   * Возвращает true, если стадия поменялась.
   */
  async function changeStage(deal: Deal, stage: Stage, onLost: (deal: Deal) => void): Promise<boolean> {
    if (stage === deal.stage)
      return false
    if (stage === 'lost') {
      onLost(deal)
      return false
    }
    const reason = blocked(deal, stage)
    if (reason) {
      toast.info(reason)
      return false
    }
    if (stage === 'done' && balance(deal) > 0) {
      const ok = await confirm({
        title: 'Закрыть с долгом?',
        description: `Клиент не доплатил ${money(balance(deal))}. Сделка останется в «Долгах».`,
        action: 'Закрыть с долгом',
      })
      if (!ok)
        return false
    }
    return (await patchDeal(deal.id, { stage })) !== null
  }

  return { blocked, changeStage }
}

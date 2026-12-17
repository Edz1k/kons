import type { UserModule } from '~/types'
import { whatsappTag } from '~/utils/attribution'

/**
 * Любая ссылка на WhatsApp (wa.me) на сайте: в момент клика дописываем в готовый текст сообщения метку
 * «(с сайта, Google)». Так в одном месте покрыты все кнопки — плавающая, в шапке, в каталоге, калькуляторе.
 */
export const install: UserModule = ({ isClient }) => {
  if (!isClient)
    return

  document.addEventListener('click', (event) => {
    const link = (event.target as Element | null)?.closest?.('a[href^="https://wa.me/"]') as HTMLAnchorElement | null
    if (!link)
      return
    try {
      const url = new URL(link.href)
      const text = (url.searchParams.get('text') ?? '').replace(/\s*\(с сайта[^()]*\)\s*$/, '').trim() || 'Здравствуйте!'
      url.searchParams.set('text', `${text}\n\n${whatsappTag()}`)
      link.href = url.toString()
    }
    catch {
      // кривая ссылка — уходим по ней как есть
    }
  }, true)
}

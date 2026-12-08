<script setup lang="ts">
/**
 * Новая версия приложения: service worker скачал её в фоне — предлагаем обновить.
 * Без спроса не перезагружаем: сотрудник может быть посреди работы.
 */
import { useRegisterSW } from 'virtual:pwa-register/vue'
import { watch } from 'vue'
import { toast } from 'vue-sonner'

const { needRefresh, updateServiceWorker } = useRegisterSW({
  // проверяем обновление каждые 10 минут и каждый раз, когда приложение снова на экране:
  // на iPhone приложение с главного экрана не перезапускается, а только «просыпается»
  onRegisteredSW(_url, registration) {
    if (!registration)
      return
    const check = () => registration.update().catch(() => {})
    setInterval(check, 10 * 60 * 1000)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible')
        check()
    })
  },
})

watch(needRefresh, (value) => {
  if (!value)
    return
  toast('Вышла новая версия', {
    duration: Infinity,
    action: { label: 'Обновить', onClick: () => updateServiceWorker(true) },
  })
})
</script>

<template>
  <span class="hidden" />
</template>

<script setup lang="ts">
import type { MailMessage } from '~/types/crm'
import { Image, MoreHorizontal } from '@lucide/vue'
import { accessToken } from '~/api/directus'
import { attachmentUrl, hasRemoteImages, linkify, mailSrcdoc, splitQuote } from '~/utils/mail'

/**
 * Тело письма. HTML показываем в iframe без скриптов (sandbox без allow-scripts) с запретом внешних
 * загрузок — письмо не может ничего выполнить и не узнает, что его открыли. Картинки из интернета — по кнопке.
 * Текстовые письма — просто текст, цитата прошлых писем свёрнута.
 */
const props = defineProps<{ message: MailMessage }>()

const showImages = ref(false)
const showQuote = ref(false)
const token = ref<string | null>(null)
const frame = ref<HTMLIFrameElement | null>(null)
const height = ref(80)

onMounted(async () => {
  token.value = await accessToken()
})

const html = computed(() => props.message.html?.trim() || '')
const remote = computed(() => Boolean(html.value) && hasRemoteImages(html.value))
const cid = computed(() => new Map((props.message.attachments ?? [])
  .filter(a => a.cid)
  .map(a => [a.cid!, attachmentUrl(props.message.id, a.part, token.value, true)])))
const srcdoc = computed(() => html.value && token.value !== undefined ? mailSrcdoc(html.value, { images: showImages.value, cid: cid.value }) : '')
const parts = computed(() => splitQuote(props.message.text ?? ''))

/** Высота iframe — по содержимому письма (документ того же происхождения, скрипты в нём не работают). */
function fit() {
  const doc = frame.value?.contentDocument
  if (!doc?.body)
    return
  height.value = Math.min(Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight, 40) + 8, 20000)
  doc.querySelectorAll('img').forEach(img => img.addEventListener('load', fit, { once: true }))
}
</script>

<template>
  <div>
    <template v-if="html">
      <button v-if="remote && !showImages" type="button" class="mb-3 inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground" @click="showImages = true">
        <Image class="size-3.5" /> Показать картинки
      </button>
      <iframe
        ref="frame"
        :srcdoc="srcdoc"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerpolicy="no-referrer"
        class="block w-full rounded-lg bg-white"
        :style="{ height: `${height}px` }"
        title="Письмо"
        @load="fit"
      />
    </template>
    <template v-else>
      <!-- eslint-disable-next-line vue/no-v-html -- текст экранирован в linkify, добавлены только ссылки -->
      <div class="text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground/85" v-html="linkify(parts.own || message.text || '')" />
      <template v-if="parts.quote">
        <button type="button" class="mt-2 grid h-5 w-8 place-items-center rounded-full bg-muted text-muted-foreground hover:text-foreground" :aria-label="showQuote ? 'Скрыть цитату' : 'Показать цитату'" @click="showQuote = !showQuote">
          <MoreHorizontal class="size-4" />
        </button>
        <!-- eslint-disable-next-line vue/no-v-html -- текст экранирован в linkify -->
        <div v-if="showQuote" class="mt-2 border-l-2 pl-3 text-sm leading-relaxed break-words whitespace-pre-wrap text-muted-foreground" v-html="linkify(parts.quote)" />
      </template>
    </template>
  </div>
</template>

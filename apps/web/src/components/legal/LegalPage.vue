<script setup lang="ts">
import { LEGAL, LEGAL_READY } from '~/constants/legal'

/** Общая обёртка юридических страниц: заголовок, дата редакции, колонка текста. */
defineProps<{ title: string }>()
</script>

<template>
  <section class="w-full py-16 md:py-20 xl:py-24">
    <div class="mx-auto max-w-3xl px-4 sm:px-6">
      <p v-if="!LEGAL_READY" class="mb-8 rounded-2xl bg-yellow-100 px-5 py-4 text-sm text-black leading-6">
        Черновик. Жёлтым отмечено то, что нужно вписать.
      </p>
      <h1 class="text-3xl font-black leading-tight md:text-5xl">
        {{ title }}
      </h1>
      <p class="mt-4 text-sm text-slate-500">
        Действует с <LegalValue :value="LEGAL.date" label="дата" />
      </p>
      <div class="legal mt-10 text-base text-slate-700 leading-7">
        <slot />
      </div>
    </div>
  </section>
</template>

<style scoped>
.legal :deep(h2) {
  margin-top: 2.5rem;
  margin-bottom: 0.75rem;
  font-size: 1.375rem;
  line-height: 1.3;
  font-weight: 800;
  color: #000;
}
.legal :deep(p + p),
.legal :deep(ul + p) {
  margin-top: 0.75rem;
}
.legal :deep(ul) {
  margin-top: 0.5rem;
  padding-left: 1.25rem;
  list-style: disc;
}
.legal :deep(li) {
  margin-top: 0.375rem;
}
.legal :deep(a) {
  color: #000;
  text-decoration: underline;
  text-underline-offset: 4px;
}
</style>

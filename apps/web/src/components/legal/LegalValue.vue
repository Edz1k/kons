<script setup lang="ts">
/** Реквизит компании; не заполнен — заметная пометка вместо пустого места. */
defineProps<{ value: string, label: string }>()
</script>

<template>
  <span v-if="value">{{ value }}</span>
  <mark v-else class="rounded bg-yellow-200 px-1.5 text-black">[вписать: {{ label }}]</mark>
</template>

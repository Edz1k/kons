<script setup lang="ts">
import type { PayRequest } from '~/composables/usePay'
import { money } from '~/utils/crm'

/** Приложенный счёт: фото показываем сразу, PDF открываем отдельно. */
const props = defineProps<{ request: PayRequest | null }>()
const open = defineModel<boolean>('open', { required: true })
const url = ref('')
const error = ref('')

function clear() {
  if (url.value)
    URL.revokeObjectURL(url.value)
  url.value = ''
  error.value = ''
}
watch(open, async (v) => {
  clear()
  const id = props.request?.id
  if (!v || !id)
    return
  try {
    const blob = await payApi.file(id)
    if (open.value && props.request?.id === id)
      url.value = URL.createObjectURL(blob)
  }
  catch (e) {
    error.value = (e as Error).message
  }
})
onBeforeUnmount(clear)
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Счёт: {{ request?.supplier }}</DialogTitle>
        <DialogDescription>{{ request ? money(request.amount) : '' }}</DialogDescription>
      </DialogHeader>
      <p v-if="error" class="text-sm text-destructive">
        {{ error }}
      </p>
      <p v-else-if="!url" class="text-sm text-muted-foreground">
        Загружаем…
      </p>
      <img v-else-if="request?.file !== 'application/pdf'" :src="url" alt="Счёт" class="w-full rounded-lg">
      <Button v-if="url" as="a" :href="url" target="_blank" :download="request?.file === 'application/pdf' ? `schet-${request.id}.pdf` : `schet-${request?.id}.jpg`" variant="outline">
        {{ request?.file === 'application/pdf' ? 'Открыть PDF' : 'Скачать' }}
      </Button>
    </DialogContent>
  </Dialog>
</template>

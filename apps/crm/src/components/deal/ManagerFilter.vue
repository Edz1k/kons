<script setup lang="ts">
/** Выбор менеджера для руководителя; у остальных ничего не показывает. Сам выбор — в useManagerFilter. */
defineProps<{ options: string[] }>()
const manager = defineModel<string>({ required: true })
const crm = useCrmStore()
const session = useSessionStore()
</script>

<template>
  <Select v-if="session.isHead" v-model="manager">
    <SelectTrigger class="h-10 min-w-0 flex-1 rounded-full bg-background sm:w-44 sm:flex-none" aria-label="Менеджер">
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="all">
        Все менеджеры
      </SelectItem>
      <SelectItem value="none">
        Без менеджера
      </SelectItem>
      <SelectItem v-for="id in options" :key="id" :value="id">
        {{ crm.staffName(id) }}
      </SelectItem>
    </SelectContent>
  </Select>
</template>

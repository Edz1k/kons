<script setup lang="ts">
import { cn } from '@brillex/shared/lib/utils'
import { initialsOf, toneOf } from '~/utils/mail'

/** Кружок с инициалами отправителя; цвет — от адреса, чтобы люди различались в списке. */
const props = defineProps<{ name?: string | null, email?: string | null, class?: string }>()
</script>

<template>
  <span :class="cn('grid size-10 shrink-0 place-items-center rounded-full text-xs font-bold select-none', toneOf(props.email || props.name), props.class)">
    {{ initialsOf(props.name || props.email) }}
  </span>
</template>

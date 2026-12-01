<script setup lang="ts">
import type { Deal, Stage } from '~/types/crm'
import { cn } from '@brillex/shared/lib/utils'
import { Check } from '@lucide/vue'
import { STAGES } from '~/utils/crm'

/** Стадии сделки. Подсказывает, почему стадия недоступна; «Отказ» — отдельной кнопкой с причиной. */
const props = defineProps<{ deal: Deal }>()
const emit = defineEmits<{ lost: [] }>()

const { blocked: blockedFor, changeStage } = useStageChange()

const current = computed(() => STAGES.findIndex(s => s.id === props.deal.stage))
const blocked = (id: Stage) => blockedFor(props.deal, id)
const choose = (id: Stage) => changeStage(props.deal, id, () => emit('lost'))
</script>

<template>
  <div class="scrollbar-none -mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1">
    <button
      v-for="(s, i) in STAGES" :key="s.id" type="button"
      :class="cn('flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold transition active:scale-[0.97]',
                 deal.stage === s.id ? `${s.tone} border-transparent text-white`
                 : i < current && deal.stage !== 'lost' ? 'border-transparent bg-muted text-foreground/70'
                   : blocked(s.id) ? 'border-dashed text-muted-foreground' : 'bg-background hover:border-foreground/30')"
      :title="blocked(s.id) ?? ''"
      @click="choose(s.id)"
    >
      <Check v-if="i < current && deal.stage !== 'lost'" class="size-3.5" />
      {{ s.name }}
    </button>
    <button
      type="button"
      :class="cn('flex h-9 shrink-0 items-center rounded-full border px-3 text-[13px] font-semibold transition',
                 deal.stage === 'lost' ? 'border-transparent bg-slate-500 text-white' : 'text-muted-foreground hover:border-destructive/40 hover:text-destructive')"
      @click="deal.stage !== 'lost' && emit('lost')"
    >
      Отказ
    </button>
  </div>
</template>
